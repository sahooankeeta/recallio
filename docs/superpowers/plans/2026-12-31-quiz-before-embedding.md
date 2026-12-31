# Quiz Before Embedding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user start a real quiz as soon as a PDF's text is extracted, with embedding finishing in the background behind a tiny progress ring, and questions loading one batch ahead.

**Architecture:** Chunks are saved without vectors, the document becomes `ready`, and a separate embedding job fills in vectors under its own `embed_status`. The quiz job stops at `paused` once it is one batch ahead; `POST /quiz/next` resumes it. The frontend replaces its dummy data with polling hooks, and puts all quiz-step decisions in pure, tested functions.

**Tech Stack:** Fastify 5, Prisma 7, Supabase Postgres + pgvector, Gemini, React 19, Vite, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-31-quiz-before-embedding-design.md`

## Global Constraints

- The quiz never starts by itself; nothing is generated until "Start quiz" is clicked.
- Topic input and Ask screens are out of scope. No new dependencies.
- Embedding batch size: a quarter of the chunks, at least 10 and at most 100.
- `embed_status`: `none | running | ready | failed`. `quiz_status` gains `paused`.
- Jobs never throw. Status claims are atomic (`updateMany` with the old status in `where`).
- Only `vectors.ts`, `retrieval.ts` and migrations touch `chunks.embedding`.
- API JSON is snake_case; errors are `{detail}` via `HttpError`.
- Polling interval: 2000 ms. Animations respect `prefers-reduced-motion`.
- Backend tests use the real Supabase database from `backend/.env`. Run backend commands in `backend/`, frontend ones in `frontend/`.
- `saveEmbeddings` stays a placeholder until Task 8, which the user writes. Don't write its solution.

## Review Focus

1. **Deleting a PDF while it is embedding:** the job ends quietly and the server keeps running. (Task 2)
2. **A later batch's job failing outright:** the user keeps the questions they have and the quiz can finish. (Task 4)
3. **Retrying a PDF whose processing failed:** no duplicate chunks, no leftover progress counts. (Task 2)
4. **Leaving a paused quiz and reopening it:** it restarts at question 1 and doesn't request another batch until the newest one is reached. (Task 5)
5. **A document with no chunk count yet:** the ring shows 0%, never `NaN`. (Task 5)

---

### Task 1: Columns and document output

**Files:**
- Create: `backend/prisma/migrations/20261231000000_embed_progress/migration.sql`
- Modify: `backend/prisma/schema.prisma`, `backend/src/routes/documents.ts` (`DocumentOut`, `toDocumentOut`)
- Test: `backend/test/documents.test.ts`

**Interfaces:**
- Produces: Prisma `Document` fields `embedStatus: string`, `chunksTotal`, `chunksEmbedded`, `quizBatchesDone`, `quizBatchStart` (all `number`). `DocumentOut` gains `embed_status: string`, `chunks_total: number`, `chunks_embedded: number`.

- [ ] **Step 1:** Create branch `feat/quiz-before-embedding`. Commit the user's existing uncommitted `backend/` work on its own as `feat(backend): quiz endpoints, prompt, validation and dedup`, then the spec and this plan as `docs: quiz before embedding`.
- [ ] **Step 2: Failing test.** In `upload-url creates pending document…`, add to the expected GET body: `embed_status: "none", chunks_total: 0, chunks_embedded: 0`.
- [ ] **Step 3:** Run `npx vitest run test/documents.test.ts`. Expected: FAIL on the missing keys.
- [ ] **Step 4:** Add the schema fields with `@map` names matching this migration, and the three output fields:

```sql
ALTER TABLE "documents"
  ADD COLUMN "embed_status" TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN "chunks_total" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "chunks_embedded" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "quiz_batches_done" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "quiz_batch_start" INTEGER NOT NULL DEFAULT 0;

-- Documents processed before this change were only marked ready once fully embedded.
UPDATE "documents" d
SET "embed_status" = 'ready', "chunks_total" = c.n, "chunks_embedded" = c.n
FROM (SELECT "document_id", count(*)::int AS n FROM "chunks" GROUP BY "document_id") c
WHERE c."document_id" = d."id" AND d."status" = 'ready';
```

- [ ] **Step 5:** Run `npm run db:migrate`, `npm run db:generate`, `npx vitest run test/documents.test.ts`, `npm run typecheck`. Expected: migration applied, PASS.
- [ ] **Step 6:** Commit `feat(backend): embedding progress and quiz batch columns`.

---

### Task 2: Save text first, embed afterwards

**Files:**
- Create: `backend/src/rag/embedJob.ts`, `backend/test/embedJob.test.ts`
- Modify: `backend/src/rag/vectors.ts`, `backend/src/rag/processJob.ts`, `backend/test/quizSetup.ts`, `backend/test/processing.test.ts`

**Interfaces:**
- Produces:
  - `vectors.ts`: `insertChunks(prisma, documentId, drafts): Promise<void>` (no embeddings); `type ChunkEmbedding = { id: number; embedding: number[] }`; `saveEmbeddings(prisma, rows: ChunkEmbedding[]): Promise<void>`; `findUnembedded(prisma, documentId): Promise<{ id: number; text: string }[]>`, ordered by `index`.
  - `embedJob.ts`: `embedBatchSize(total: number): number`; `runEmbedding(documentId: string, deps: AppDeps): Promise<void>`.
- `insertChunks` and `saveEmbeddings` accept `PrismaClient | Prisma.TransactionClient`.

- [ ] **Step 1: Failing tests** in `embedJob.test.ts`. `seedUnembedded(n)` is a local helper: a `ready`/`running` document with `chunksTotal: n` and `n` chunks without vectors.

```ts
it("embedBatchSize is a quarter of the chunks, between 10 and 100", () => {
  expect([1, 40, 80, 400, 1000].map(embedBatchSize)).toEqual([10, 10, 20, 100, 100]);
});
it("reports progress batch by batch", async () => {
  // n = 25, so batches of 10, 10, 5. FakeLLM's embedFn is synchronous, so wrap llm.embed
  // to read chunksEmbedded before each call.
  expect(seen).toEqual([0, 10, 20]);
  expect(doc).toMatchObject({ embedStatus: "ready", chunksEmbedded: 25 });
  expect(await findUnembedded(prisma, id)).toHaveLength(0);
});
it("keeps finished batches on failure and a rerun embeds only the rest", async () => {
  // embedFn throws LLMError on the 2nd call only
  expect(afterFirst).toMatchObject({ status: "ready", embedStatus: "failed", chunksEmbedded: 10 });
  expect(rerunTexts).toHaveLength(15); // all texts embedded by the second runEmbedding
  expect(afterSecond).toMatchObject({ embedStatus: "ready", chunksEmbedded: 25 });
});
it("ends quietly when the document is deleted mid-job", async () => {
  // the wrapped llm.embed deletes the document before returning vectors
  await expect(runEmbedding(id, deps)).resolves.toBeUndefined();
});
```

- [ ] **Step 2: Update `processing.test.ts`:**
  - `process success` also expects `embedStatus: "ready"` and `chunksTotal === chunksEmbedded === count`.
  - Replace `LLMError marks failed` with `embedding failure keeps the document ready`: `status` `ready`, `error` null, `embedStatus` `failed`, chunk count > 0.
  - Add `is ready with chunks saved before embedding starts`: inside the first `embed` call the row is `status: "ready"`, `embedStatus: "running"`, and has chunks.
  - Add `reprocessing a failed document starts clean`: seed a `failed` document that has 3 old chunks, `chunksTotal: 3` and `chunksEmbedded: 2`; POST `/process`; afterwards the chunk count equals `chunksTotal` and `chunksEmbedded`, and no old chunk text remains.
- [ ] **Step 3:** Run `npx vitest run test/embedJob.test.ts test/processing.test.ts`. Expected: FAIL (no `embedJob.js`).
- [ ] **Step 4: Implement.**
  - `insertChunks` uses `chunk.createMany`. `findUnembedded` uses raw SQL with `embedding IS NULL`.
  - `saveEmbeddings` placeholder, marked `// YOUR TURN`: loop over `rows`, one `UPDATE chunks SET embedding = …::vector WHERE id = …` each.
  - `runProcessing`: extract and chunk, then one transaction that deletes old chunks, inserts new ones and sets `status: "ready"`, `pages`, `error: null`, `embedStatus: "running"`, `chunksTotal`, `chunksEmbedded: 0`. Then `await runEmbedding(...)` outside its `try`. Remove the `LLMError` branch of `userMessage`.
  - `runEmbedding`: batch size comes from `chunksTotal`; the starting count is `chunksTotal` minus unembedded chunks. Update `chunksEmbedded` after each saved batch. Any error sets `embedStatus: "failed"`, and an error in that update is only logged.
  - `seedDoc`: insert, then `saveEmbeddings`; set `embedStatus: "ready"` and both counts to `n`.
- [ ] **Step 5:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 6:** Commit `feat(backend): save chunks before embedding, track embedding separately`.

---

### Task 3: Retry embedding, guard topic quizzes

**Files:**
- Modify: `backend/src/routes/documents.ts`
- Test: `backend/test/quizApi.test.ts`, `backend/test/processing.test.ts`

**Interfaces:**
- Consumes: `runEmbedding` (Task 2).
- Produces: `POST /documents/:id/embed` → 202 `DocumentOut` with `embed_status: "running"`.

- [ ] **Step 1: Failing tests.**
  - `quizApi`: `starts a whole-document quiz while embedding is running` (`embedStatus: "running"`, no topic → 202).
  - `quizApi`: `refuses a topic quiz until embedding is ready`: for `running` and `failed`, POST `{topic: "bees"}` → 409 `{detail: "Still indexing this document. Try again shortly."}` and no job.
  - `processing`: `embed retry`: from `failed` → 202 and, once settled, `embedStatus` is `ready`; from `ready` and from `running` → 409 `{detail: "This document doesn't need indexing"}`; another user → 404.
- [ ] **Step 2:** Run both files. Expected: FAIL.
- [ ] **Step 3: Implement.** The topic check goes after the `status` check and before the claim. The embed route follows the `/process` pattern: claim `status: "ready", embedStatus: "failed"` → `running`, then `deps.runJob?.(runEmbedding(...))`.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(backend): retry embedding and guard topic quizzes`.

---

### Task 4: One batch ahead

**Files:**
- Modify: `backend/src/rag/quiz.ts`, `backend/src/rag/quizJob.ts`, `backend/src/routes/documents.ts`
- Test: `backend/test/quiz.test.ts`, `backend/test/quizApi.test.ts`

**Interfaces:**
- Produces:
  - `quiz.ts`: `loadingCount(status: string, sizes: number[], batchesDone: number, expected: number, loaded: number): number`.
  - `quizJob.ts`: `runQuizJob` keeps its signature; new `continueQuizJob(documentId: string, deps: AppDeps, rand?: () => number): Promise<void>`.
  - `QuizOut` gains `batch_start: number` and `loading: number`.
  - `POST /documents/:id/quiz/next` with body `{have: number}` → 202 when it starts a batch, otherwise 200; both return `QuizOut`.

- [ ] **Step 1: Failing job tests** in `quiz.test.ts`. Use one-hot embeddings so questions never look alike: move `distinctEmbeddings` from `quizApi.test.ts` to `quizSetup.ts`. Question sets are A = Q1–3, B = Q4–8, C = Q9–10.

```ts
it("loadingCount", () => {
  expect(loadingCount("generating", [3, 5, 2], 0, 10, 0)).toBe(3);
  expect(loadingCount("generating", [3, 5, 2], 1, 10, 3)).toBe(5);
  expect(loadingCount("generating", [3, 2], 2, 5, 4)).toBe(1); // top-up
  expect(loadingCount("paused", [3, 5, 2], 2, 10, 8)).toBe(0);
});
it("pauses one batch ahead, then continues", async () => {
  await runQuizJob(id, 10, null, deps);
  expect(llm.prompts).toHaveLength(2);
  expect(await state(id)).toMatchObject({ quizStatus: "paused", quizBatchesDone: 2, quizBatchStart: 3 });
  await continueQuizJob(id, deps);
  expect(llm.prompts).toHaveLength(3);
  const d = await state(id);
  expect(d).toMatchObject({ quizStatus: "ready", quizBatchStart: 8 });
  expect(d.quizQuestions).toHaveLength(10);
});
```

  Also:
  - `an empty batch is skipped to stay one ahead`: count 10, A empty, B and C full → all three batches run in the first job.
  - `a later batch drops duplicates of earlier questions`: C returns a rewording of Q1 whose embedding equals Q1's, plus Q10 → the rewording is absent.
  - `a failed later job keeps the questions so far`: `continueQuizJob` with an LLM whose `generateJson` always throws, and separately with a Prisma `chunk.findMany` that throws → `ready`, 8 questions, `quizError` null.

- [ ] **Step 2: Failing route tests** in `quizApi.test.ts`.
  - Add `batch_start` and `loading` to existing full-body assertions: `0, 0` for none and ready; a started quiz has `loading: 3`.
  - `next starts one job for two simultaneous requests`: seed `paused` with 8 questions, `quizExpected: 10`, `quizBatchesDone: 2`; two `{have: 8}` calls → codes `[200, 202]`, one job.
  - `next ignores an out-of-date count, a running batch and a finished quiz` → 200, no job.
  - `next hides another user's document` → 404. `next needs a whole number` (`{have: -1}`, `{}`) → 422.
  - `a new quiz can replace a paused one` → 202.
- [ ] **Step 3:** Run both files. Expected: FAIL.
- [ ] **Step 4: Implement.** Both jobs share one loop:

```text
need = 2 for a new quiz, 1 when continuing
for b from quizBatchesDone to last batch:
  run batch b; save questions + quizBatchesDone = b + 1 together
  if it added questions: quizBatchStart = loaded count before it; need -= 1
  if need == 0 and b is not the last batch: set "paused" and return
top up once if short; then "ready", or "failed" if there are no questions
```

  - A batch that throws still advances `quizBatchesDone`.
  - `continueQuizJob` reads count, topic, questions and progress from the row, and repeats the topic search if there is one. An unexpected error sets `ready` when questions exist, otherwise `failed`.
  - Before the duplicate check, embed kept questions that have no vector yet in the same `embed` call as the new ones.
  - `/next` compares `have` with the stored question count, then claims on `quizStatus: "paused"` plus the `quizBatchesDone` it read. Starting a new quiz resets both batch columns.
- [ ] **Step 5:** Run `npm test` and `npm run typecheck`. Expected: PASS, including the existing 5-question tests.
- [ ] **Step 6:** Commit `feat(backend): generate quiz questions one batch ahead`.

---

### Task 5: Frontend API and quiz logic

**Files:**
- Create: `frontend/src/quizProgress.ts`, `frontend/src/quizProgress.test.ts`, `frontend/src/embedProgress.ts`, `frontend/src/embedProgress.test.ts`
- Modify: `frontend/src/documents.ts`, `frontend/src/documents.test.ts`

**Interfaces:**
- Produces:
  - `documents.ts` types: `EmbedStatus`; `QuizStatus = 'none' | 'generating' | 'paused' | 'ready' | 'failed'`; `QuizQuestion {prompt, options: [string, string, string, string], answer: 0 | 1 | 2 | 3}`; `QuizOut {status, topic, expected, error, questions, batch_start, loading}`; `DocumentOut` gains the three embed fields.
  - `documents.ts` calls: `listDocuments()`, `deleteDocument(id)`, `getFileUrl(id): Promise<string>`, `retryEmbedding(id)`, `startQuiz(id)`, `getQuiz(id)`, `nextBatch(id, have)`.
  - `quizProgress.ts`: `Answers = (number | null)[]`; `quizStep(index, loaded, status): 'question' | 'waiting' | 'finished'`; `shouldRequestNext(index, batchStart, status): boolean`; `barStates(quiz: QuizOut, index: number, answers: Answers): BarState[]` where `BarState = 'correct' | 'wrong' | 'current' | 'loading' | 'plain'`; `progressLabel(quiz, index): string`.
  - `embedProgress.ts`: `embedPercent(doc): number`; `needsPolling(docs): boolean`.

- [ ] **Step 1: Failing tests.** API calls: assert method, URL and body in the existing `documents.test.ts` style. Logic:

```ts
expect(quizStep(2, 3, 'generating')).toBe('question')
expect(quizStep(3, 3, 'generating')).toBe('waiting')
expect(quizStep(8, 8, 'paused')).toBe('waiting')
expect(quizStep(4, 4, 'ready')).toBe('finished')

expect(shouldRequestNext(0, 3, 'paused')).toBe(false) // reopened quiz
expect(shouldRequestNext(3, 3, 'paused')).toBe(true)
expect(shouldRequestNext(8, 3, 'paused')).toBe(true)  // waiting after a failed request
expect(shouldRequestNext(3, 3, 'generating')).toBe(false)

// expected 10, 3 loaded (all answer: 1), loading 5, index 2, answers [1, 0]
expect(barStates(quiz, 2, [1, 0])).toEqual(
  ['correct', 'wrong', 'current', ...Array(5).fill('loading'), 'plain', 'plain'])
// expected 10, 9 loaded, ready: missing bar removed
expect(barStates(short, 0, [])).toHaveLength(9)

expect(progressLabel(q5, 0)).toBe('Question 1 of 5 · 2 more loading…') // 3 loaded, loading 2
expect(progressLabel(short, 2)).toBe('Question 3 of 9')

expect(embedPercent({ chunks_total: 0, chunks_embedded: 0 })).toBe(0)
expect(embedPercent({ chunks_total: 40, chunks_embedded: 20 })).toBe(50)
// needsPolling: true if any doc is 'processing', or 'ready' with embed_status 'running'
```

- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. An answered question shows correct/wrong even when it is the current one.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(frontend): quiz and embedding API calls and progress logic`.

---

### Task 6: Real documents and the ring

**Files:**
- Create: `frontend/src/useDocuments.ts`, `frontend/src/components/EmbedRing.tsx`
- Modify: `frontend/src/App.tsx`, `frontend/src/data.ts`, `frontend/src/components/Sidebar.tsx`, `PreviewPanel.tsx`, `UploadPanel.tsx`, `QuizPanel.tsx` (doc type only), `frontend/src/App.css`

**Interfaces:**
- Consumes: Task 5.
- Produces:
  - `useDocuments(userId: string | undefined): { docs: DocumentOut[]; error: string | null; refresh(): Promise<void>; remove(id): Promise<void>; removeAll(): Promise<void>; retryEmbed(id): Promise<void> }`.
  - `EmbedRing({ doc, onRetry }: { doc: DocumentOut; onRetry: (id: string) => void })`.
  - `UploadPanel` props: `{ docs, onChanged, onStartQuiz(id): Promise<void>, onRetryEmbed }`.
  - `data.ts` exports `View` and `formatSize(bytes)` (moved from `UploadPanel`); `UploadedDoc` and `RECENT_DOCS` are deleted.

- [ ] **Step 1: `useDocuments`.** Load on login, clear when `userId` changes, and poll `listDocuments` every 2000 ms while `needsPolling(docs)`. Leave out `pending_upload` rows. Ignore replies that arrive after unmount or a user change.
- [ ] **Step 2: `EmbedRing`.** An 18 px SVG circle, only when `status` is `ready`:
  - `running`: `role="img"`, filled to `embedPercent`, `title` and `aria-label` "Indexing your PDF: 50%. Your quiz doesn't need to wait."
  - `failed`: a small warning button labelled "Indexing stopped. Click to retry."
  - `ready` / `none`: renders nothing.
- [ ] **Step 3: Sidebar and Preview.** Show size and pages from `DocumentOut` (omit pages while null) and the ring on each tile, outside the tile's own button because buttons can't nest. Preview loads its iframe from `getFileUrl`; for `failed` it shows `doc.error` in place of the viewer and quiz button; for `processing` the button is disabled and says "Reading your PDF…". Its card shows the question count only when it is above 0, and its copy becomes "Turn this PDF into a quick quiz. Answer from memory — that's what makes it stick."
- [ ] **Step 4: UploadPanel.** Keep the user's upload flow. Call `onChanged` after `startProcessing` and when polling ends. In `done`, the chip says "Ready when you are", shows the ring, and the main button is an enabled "Start quiz" that calls `onStartQuiz(documentId)`. It is disabled during the call, and failures show in the existing error line.
- [ ] **Step 5: App.** Use the hook. Delete and "Clear all" call the API, and errors appear above the main panel. `onStartQuiz` only opens the quiz view until Task 7.
- [ ] **Step 6:** Run `npm test`, `npm run lint`, `npm run build`. Expected: PASS.
- [ ] **Step 7:** Commit `feat(frontend): real documents and embedding progress ring`.

---

### Task 7: Real quiz screen

**Files:**
- Create: `frontend/src/useQuiz.ts`
- Modify: `frontend/src/components/QuizPanel.tsx`, `frontend/src/components/PreviewPanel.tsx`, `frontend/src/App.tsx`, `frontend/src/App.css`
- Delete: `frontend/src/quizzes.ts`

**Interfaces:**
- Consumes: Tasks 5 and 6.
- Produces: `useQuiz(docId: string, index: number): { quiz: QuizOut | null; error: string | null; restart(): Promise<void> }`; `QuizPanel` props `{ doc, onExit, onRetryEmbed, onChanged }`.

- [ ] **Step 1: Start handler in App.** On click: if `quiz_status` is `none` or `failed`, call `startQuiz`, refresh documents, then open the quiz view; otherwise just open it. A 409 "A quiz is already being generated" also opens it; other errors stay on the current screen. The POST belongs in the click handler, never in an effect, so nothing starts by itself or twice in StrictMode.
- [ ] **Step 2: `useQuiz`.** GET on mount. While `generating`, GET every 2000 ms. When `shouldRequestNext` is true, call `nextBatch(docId, questions.length)` at once, and again every 2000 ms if it fails. `restart` calls `startQuiz`. Failed polls keep the loaded questions and try again.
- [ ] **Step 3: QuizPanel.** `answers` starts as `[]`, read as `answers[i] ?? null`. Render by `quizStep`:
  - no questions yet: "Writing your first questions…"
  - `waiting`: "Loading more questions…", continuing by itself
  - `failed`: the error and "Try again" (`restart`)
  - `finished`: results, with "Generated {n} of {expected}" if short
  - The last button says "See results" only when `status` is `ready` and it is the last question.
  - The heading uses `progressLabel`, and the ring sits beside the document name. Remove explanation text.
  - Retake clears `index` and `answers` with no request. "New quiz" does the same and calls `restart`.
- [ ] **Step 4: Bars.** Render `barStates` in the existing `.dots` row. Add `.dots__dot.is-loading`: `var(--peach)`, with a 1.2 s opacity blink; under `prefers-reduced-motion: reduce` no animation. Screen-reader text adds ", loading".
- [ ] **Step 5:** Run `npm test`, `npm run lint`, `npm run build`. Expected: PASS.
- [ ] **Step 6: Check in the browser** with `npm run dev` from the repo root and a signed-in account:
  - Upload a long PDF. No `/quiz` POST is sent until "Start quiz" is clicked.
  - Answer question 1 while the ring is still filling; the ring then disappears.
  - Bars blink while loading, then turn green or red.
  - Start a 10-question quiz from the browser console (`POST /quiz {count: 10}`): `/quiz/next` is sent on opening question 4, and not before.
  - Retake sends no request. Reload keeps documents. Delete removes one.
- [ ] **Step 7:** Commit `feat(frontend): progressive quiz with loading bars`.

---

### Task 8: The user's turn, `saveEmbeddings`

**Files:**
- Create: `backend/test/saveEmbeddings.test.ts`
- Modify: `backend/src/rag/vectors.ts` (by the user)

- [ ] **Step 1:** Write the tests for the user:
  - `gives each chunk its own vector`: save 3 different one-hot vectors in shuffled id order; read back `embedding::text` and match each id to its vector.
  - `leaves other chunks alone`: a chunk not in `rows` keeps a null embedding.
  - `does nothing for an empty list`.
  - `saves a whole batch with one statement`: spy on `prisma.$executeRaw`, save 3 rows, expect 1 call.
- [ ] **Step 2:** Run `npx vitest run test/saveEmbeddings.test.ts`. Expected: only the one-statement test fails.
- [ ] **Step 3:** Explain why one round trip per chunk is slow. Give a toy example of `UPDATE … FROM (VALUES …)` on a different table (plant names and heights, no vectors), links to the Postgres `UPDATE` and pgvector docs, and the test command. Then wait for the user's code.
- [ ] **Step 4:** Review their attempt; give hints, not the solution, unless they ask for it. All four tests and `npm test` pass.
- [ ] **Step 5:** Commit `feat(backend): save embeddings in one statement`.
