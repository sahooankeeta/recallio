# Quiz before embedding finishes

Extends `2026-12-15-pdf-quiz-rag-design.md`. Items marked *(call)* are Claude's proposals,
not something the user asked for.

## Why

A whole-document quiz only reads chunk text, but today the user waits on "Reading your PDF…"
until every chunk is embedded. They should be able to start the quiz once the text is
extracted, and see embedding progress in a tiny circular ring.

## Goals

- Once the text is extracted, the user can click "Start quiz", while embedding continues in
  the background. The quiz never starts by itself (user's decision).
- A small ring shows how much embedding is done.
- An embedding failure never breaks a quiz.
- Questions load one batch ahead of the user, no further (user's decision): while they answer
  batch A, B is generated; C is generated only once they start B.

## Not included

- The topic quiz input and Ask screens (later). The backend still guards topic quizzes.
- Resuming jobs after a server restart. As today, a job cut off by a restart stays unfinished.
- Changes to the quiz prompt, validation or the duplicate rule. The duplicate check
  still embeds the new questions; it doesn't use the PDF's embeddings.

## Approaches

| Approach | Trade-off |
|---|---|
| A. One status, count embedded chunks | No migration, but an embedding failure fails the whole document |
| **B. Separate embedding status (user's pick)** | Small migration; the quiz and embedding succeed or fail independently |
| C. Embed on first topic/Ask use | Fewest API calls, but moves the wait and has no ring after upload |

## Backend

**Data.** `documents` gains:

- `embed_status`: `none | running | ready | failed`, default `none`
- `chunks_total`, `chunks_embedded`: integers, default 0
- `quiz_batches_done`: how many planned batches have run, default 0
- `quiz_batch_start`: position of the newest batch's first question, default 0

The migration sets existing `ready` documents to `embed_status = ready`, with both counts
equal to their number of chunks. `chunks.embedding` is already nullable.

**Meaning of `status`.** `ready` now means the text is extracted and saved. `failed` means the
PDF couldn't be read (blank, corrupt, download error).

**Processing job:**

1. Extract, chunk, and save all chunks without embeddings.
2. Set `status = ready`, `embed_status = running` and `chunks_total` in one update.
3. Embed in batches, saving each batch's vectors and then `chunks_embedded`.
4. Set `embed_status = ready`, or `failed` if a batch fails. Finished batches are kept.

**Batch size** *(call)*: a quarter of the chunks, at least 10 and at most 100. The ring gets
about four steps for PDFs up to 400 chunks; PDFs of 10 chunks or fewer jump straight to full.
The quiz and embedding share the `GEMINI_RPM` limiter. It serves requests in order and embedding
queues one batch at a time, so quiz calls take turns with it. On a very large PDF the quiz can
still wait for the per-minute window.

**Quiz batches, one ahead.** Today the job runs every batch without stopping. Instead:

1. "Start quiz" generates A, saves it, then generates B straight away.
2. If more batches remain, the job stops with the new `quiz_status = paused`.
3. When the user opens the first question of the newest batch, the frontend asks for the next
   one. The job generates that batch, then pauses again.
4. The last batch's job also does the single top-up if questions are missing, then sets `ready`.

A batch that fails or yields no usable questions doesn't count as "ahead": the job moves on to the
next one, as it does today. Batch sizes stay 3, then up to 5. A 5-question quiz has only two batches,
so it never pauses; 10 questions (3 + 5 + 2) pause once. Each later job re-embeds the kept
questions along with the new ones for the duplicate check, in the same request *(call)*, so no
question vectors are stored.

**API:**

- `DocumentOut` gains `embed_status`, `chunks_total`, `chunks_embedded`.
- `POST /documents/:id/quiz` without a topic needs only `status = ready`. With a topic it also
  needs `embed_status = ready`, otherwise 409 "Still indexing this document. Try again shortly."
- `POST /documents/:id/quiz/next` with `{have: <questions loaded>}` starts the next batch. It claims
  `paused → generating` atomically and returns 202. If a batch is already running, the quiz is
  finished, or `have` is out of date, it changes nothing and returns the current quiz.
- `GET /documents/:id/quiz` gains `batch_start`, so the frontend knows when to ask, and
  `loading`, the number of questions being generated now (0 unless `generating`), so it knows
  which bars blink. `loading` is worked out from `quiz_batches_done` and the batch sizes.
- `POST /documents/:id/embed` *(call)* retries a failed embedding. It claims `failed → running`
  atomically, embeds only chunks that have no vector, and returns 202 (409 in any other state).

## Frontend

This connects the real backend in place of the dummy data: most of Task 11 and the unfinished
part of Task 10 in the original plan.

- **Documents:** load the list after login; delete and preview use the API. `RECENT_DOCS` and
  `quizzes.ts` are removed.
- **After upload:** "Reading your PDF…" now covers only text extraction. Once `status = ready`,
  the upload card says "Ready when you are" and its submit button becomes "Start quiz" *(call)*.
  Nothing is generated until the user clicks; the click requests a default-length quiz and
  opens the quiz screen.
- **Quiz screen:** shows "Writing your first questions…" until one exists, then polls every 2 s
  while `generating` and adds new ones. Opening question `batch_start` while `paused` requests the
  next batch. Going past the last loaded question shows "Loading more questions…" and continues by
  itself; if the quiz is still `paused` there (the request failed), it asks again. If fewer arrive than requested, the result says "Generated 4 of 5".
  If generation fails, it shows the error and "Try again".
- **Question bars (user's request):** one horizontal bar per expected question across the top of
  the quiz, from the start. This extends the existing `.dots` row.
  - Being generated: blinks. Only the running batch's bars blink; later batches stay plain grey
    until their turn *(call)*. With reduced motion turned on, they are tinted without blinking.
  - Loaded, unanswered: plain, with the current question highlighted as today.
  - Answered: green if correct, red if wrong.
  - Once the quiz is `ready`, bars for questions that never arrived are removed *(call)*.
- **Explanations:** the backend no longer returns them, so the feedback box shows only
  correct/wrong. The correct option is already highlighted.
- **From the preview:** "Start quiz" opens the existing quiz, or generates one if there is none.
  Retake reuses the same questions; "New quiz" generates a new set.

**The ring** *(placement and wording are calls)*: about 18 px, beside the document name on the
upload card, in the quiz header and on the document's sidebar tile.

```
Quiz · Biology notes.pdf  (◔)               [x Quit quiz]
Question 1 of 5 · 2 more loading…
```

- Running: fills by `chunks_embedded / chunks_total`. Tooltip and screen-reader label:
  "Indexing your PDF: 50%. Your quiz doesn't need to wait."
- Ready: disappears.
- Failed: a small warning mark that retries when clicked. The quiz carries on.

The app polls documents every 2 s while any is processing or embedding, then stops.

## Who writes what

The user is learning pgvector, so they write `saveEmbeddings` in `vectors.ts`: raw SQL that
fills in the vectors for one batch of saved chunks. They get a toy example and a test first.
Claude writes the rest. Until then a simple one-row-at-a-time placeholder keeps the app working.

## Testing

- Chunks are saved and `status` is `ready` before the first embed call returns.
- A quiz can be generated while embedding is still running.
- A topic quiz gets 409 until embedding is ready.
- A failure in a later batch keeps earlier vectors, leaves `status = ready`, and a retry embeds
  only the missing chunks.
- `chunks_embedded` grows batch by batch.
- A 10-question quiz makes two batches and pauses; the third starts only after `/quiz/next`.
- Two simultaneous `/quiz/next` calls start one job; an out-of-date `have` starts none.
- An empty or failed batch doesn't leave the user without a batch ahead.
- A later batch still drops duplicates of questions from earlier batches.
- Frontend: quiz step logic (next, waiting, finished), when to request a batch, bar states, ring percentage.
- By hand: upload a long PDF, check no quiz is requested until "Start quiz" is clicked, then answer the first question while the ring is still filling.
