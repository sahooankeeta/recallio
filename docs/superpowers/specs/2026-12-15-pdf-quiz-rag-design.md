# Recallio: PDF quizzes with RAG — design

Date: 2026-12-15

## Intent

Recallio lets a signed-in user upload a PDF and practise active recall: the app generates
multiple-choice questions from the PDF, and the user can also ask questions about it.

The real reason for building it is **to learn RAG** (chunking, embeddings, vector search,
grounded generation, evaluation) by writing every step by hand on real, messy data.

### How the work is split (pair mode)

- **Claude writes the plumbing:** models, routes, Supabase Storage, auth wiring, background
  processing, frontend wiring.
- **The user writes the RAG parts:** text chunking, the vector-search query, the prompts
  (quiz, topic quiz, ask), the quiz validation rules, and question de-duplication
  (`is_duplicate`).
- **Reference examples (user's request):** before each user-written part, Claude gives a
  short explanation, a small worked example of the same technique on different toy data,
  1–2 doc links, the exact function and test command, and hints on request — never the
  full solution unless asked.
- **Claude's call:** so the app works end to end from the start, Claude writes deliberately
  naive placeholder versions of those functions (e.g. split every 1000 characters, a
  one-line prompt), each with a docstring, signature, a `# YOUR TURN` marker and an example
  or test. The user replaces them one at a time and sees quality change; Claude explains the
  concept before each and reviews the user's code after.

## Goals

1. Upload a PDF, store it in Supabase Storage, extract text, chunk it.
2. Generate a multiple-choice quiz from the whole PDF.
3. Embed chunks into pgvector; "quiz me on a topic" retrieves matching chunks and generates
   questions only from them.
4. "Ask your PDF": answer a question from retrieved chunks with page citations, plus a small
   evaluation set that measures retrieval quality.

## Non-goals

- MCP server (may be added later; keep RAG logic in plain functions so it can be reused).
- Spaced repetition / scheduling, free-text answers, LLM grading.
- Scanned (image-only) PDFs / OCR. A PDF with no extractable text is marked `failed`
  with a clear message.
- RAG frameworks (LangChain, LlamaIndex) or managed vector services.

## Anti-goals (failure even if it "works")

- A framework or helper hides the pipeline so the user can't see or change chunking,
  retrieval or prompts.
- Questions or answers that aren't supported by the PDF text.
- One user seeing or querying another user's documents, chunks or questions.

## Constraints

- **Backend language: TypeScript (user's decision, replacing Python).** Node + Fastify 5 +
  zod + Prisma, tests with vitest, dev with `tsx watch`, npm — the same patterns as the
  user's lomi-labs API. The earlier Python FastAPI auth is kept on the `python-backend`
  branch; `main` gets the TypeScript backend in `backend/`.
- **Auth: Supabase Auth (user's decision, replacing the JWT port).** The browser signs
  up/in/out with `supabase-js` (email + password); the backend only verifies the access token
  (`Authorization: Bearer`) with `@supabase/server/core` and uses the JWT `sub` (a UUID) as the
  user id. No `users` table: `documents.user_id` references `auth.users(id) on delete cascade`.
  Backend keys are the new `sb_secret_`/`sb_publishable_` keys, not legacy `service_role`/`anon`.
- **Prisma and pgvector:** Prisma has no vector type. `Chunk.embedding` is
  `Unsupported("vector(768)")?` (optional, so normal creates still work); writing
  embeddings, reading them and similarity search use `$executeRaw` / `$queryRaw`. Prisma
  migrations (`prisma migrate`) manage the schema; Supabase needs `DATABASE_URL` (session
  pooler) and `DIRECT_URL` (for migrations).
- Frontend: React + Vite + TS (unchanged).
- **Frontend auth** (`frontend/src/auth.ts`) is implemented with `supabase-js`, starting from the
  earlier version on the `feature/supabase-auth` branch.
- **Database: Supabase Postgres** (user's decision), replacing the local
  `localhost:5432/recallio` database. Connection strings live only in `backend/.env`
  (`DATABASE_URL`, `DIRECT_URL`). Existing local users are not migrated (the
  user signs up again in Supabase Auth). Development needs internet access. pgvector is Supabase's built-in
  extension, enabled in the `extensions` schema.
- **LLM: Google Gemini free tier** via the `@google/genai` SDK, key in
  `backend/.env` as `GEMINI_API_KEY` (same key as the user's lomi-labs project).
  - Low requests-per-minute: batch work into few calls; on 429/503 retry with backoff, then
    try a fallback model. Model names come from `.env` (`GEMINI_MODEL`,
    `GEMINI_FALLBACK_MODELS`, `GEMINI_EMBED_MODEL`), never hardcoded.
  - Free-tier data may be used by Google: the UI upload page says not to upload private files.
- **Dev machine is Windows.**
- **Supabase Storage** for PDFs (user expects to deploy, where local disk isn't durable).
  Supabase Auth is *not* used, so the browser can't upload with its own token: the backend
  issues signed URLs using the secret key, which never leaves the backend.

## Approaches considered

**Building the pipeline**

| Approach | Trade-off | Decision |
|---|---|---|
| A. Hand-written: `unpdf`, own chunker, Gemini embeddings, pgvector, direct Gemini calls | More code (~300–400 lines), every step visible | **Chosen**: the point is learning |
| B. LangChain / LlamaIndex | Fast demo, but hides exactly the parts to learn | Rejected (maybe later, for comparison) |
| C. Managed file search / hosted vector DB | Almost no RAG code, more services | Rejected: defeats the goal |

**Backend language / ORM**

| Approach | Trade-off | Decision |
|---|---|---|
| Python + SQLAlchemy (+ Alembic) | Auth already written; pgvector has native SQLAlchemy support | Rejected by user |
| TypeScript + Prisma | One language across the project, familiar from lomi-labs; vector columns need raw SQL; auth rewritten | **Chosen** (user's decision) |
| Prisma only for migrations + Python app | Two schema definitions drift apart | Rejected |

**Embeddings:** Gemini embeddings (free, one key) chosen over local `sentence-transformers`
(PyTorch is ~2 GB on Windows).

**PDF storage**

| Approach | Trade-off | Decision |
|---|---|---|
| Local folder on the backend | Simplest; files lost on most free hosts | Rejected |
| Supabase Storage, resumable tus upload authorised by the user's Supabase JWT + own-folder storage policy | Durable, uploads bypass the API, survive dropped connections; ~3 extra steps | **Chosen** (user plans to deploy, wants resumable) |
| PDF bytes in Postgres | Bloats DB | Rejected |

## Design

### Upload and processing flow

1. Frontend `POST /documents/upload-url {name, size, fingerprint}` (fingerprint =
   `lastModified-size-name`) → backend checks JWT, validates `.pdf` name and size ≤ 20 MB,
   creates a `Document` (`status=pending_upload`, stores the fingerprint) and returns
   `{document_id, path: "{user_id}/{document_id}.pdf", bucket}`. If a `pending_upload` document
   with the same fingerprint already exists for this user, it returns that document and path
   (this is what makes resume work across refreshes).
2. **Resumable upload (user's request)**: the frontend uploads directly to Supabase's tus
   endpoint with the existing `tus-js-client` setup in `frontend/src/upload.ts` (6 MB chunks,
   retries, resume from localStorage fingerprint), changed to: `objectName` = the `path`
   from step 1, headers `apikey` = publishable key and `Authorization: Bearer <user's
   Supabase access token>`. A storage policy lets an authenticated user insert only under
   `recallio/<their uid>/`. The secret key never reaches the browser.
   - *Changed after the Task 0 spike:* Supabase's tus endpoint ignores presigned
     `x-signature` tokens (403 under RLS), so the user's own JWT authorises the upload.
   - Supabase keeps partial tus uploads up to 24 hours. `pending_upload` documents older
     than 24 hours are treated as abandoned and deleted (on the next `GET /documents`).
   - **Verify first with a short spike** (not confirmed by the docs): (a) a resumed upload
     accepts a *new* token for the same path; (b) whether `Authorization` can be omitted.
     If (a) fails, a resume after the token expires restarts that upload from 0%.
3. Frontend `POST /documents/{id}/process` → backend sets `status=processing` and starts a
   background job (started without awaiting it after the reply; no Redis/worker for now):
   download PDF from Supabase → extract text per page with `unpdf` → **chunk** (user-written)
   → batch-embed chunks with Gemini → store chunks + vectors → `status=ready`
   (or `failed` + `error` message). Page count and size are stored.
4. Frontend polls `GET /documents/{id}` until `ready` or `failed`.

Preview: `GET /documents/{id}/file-url` returns a short-lived signed download URL.
Delete: `DELETE /documents/{id}` removes the storage object and all rows (cascade).
All `/documents/*` routes only ever touch rows where `user_id` = the logged-in user;
another user's id returns 404.

### Data model

- `Document`: `id` (UUID), `user_id` → `auth.users.id` (UUID), `name`, `fingerprint`, `storage_path`, `size_bytes`,
  `pages`, `status` (`pending_upload | processing | ready | failed`), `error`, `created_at`,
  plus the latest quiz: `quiz_status` (`none | generating | ready | failed`), `quiz_topic`,
  `quiz_questions` (JSON list), `quiz_error`.
- `Chunk`: `id`, `document_id` (cascade delete), `index`, `page_start`, `page_end`, `text`,
  `embedding vector(N)` where N is the embedding model's dimension (set from config).

No `Quiz` or `Question` table (user's decision: keep it simple). Each document keeps only
its **latest** quiz; generating a new one replaces it. A future quiz history would add
those tables with a Prisma migration.

### Quiz generation (goal 2)

Generation runs in the background (Claude's call: free-tier rate limits can make it take a
minute, too long for one request once deployed):

- `POST /documents/{id}/quiz {count?, topic = null}` → `count` defaults to
  `QUIZ_DEFAULT_COUNT` from `backend/.env` (default **10**, user's decision; read in
  `env.ts`, listed in `.env.example`); sets `quiz_status=generating`,
  starts a background job, returns 202. Refused with 409 if one is already generating
  or the document isn't `ready`.
- `GET /documents/{id}/quiz` → `{status, topic, error, questions}`; the frontend polls it.
- Each question has the shape the existing `QuizPanel` uses:
  `{prompt, options[4], answer, explanation}` plus `page`. **Retake** reuses these questions
  in the browser (no API call); **New quiz** calls `POST` again and replaces them.

**Answer while it loads (user's request):** the user doesn't wait for the whole quiz.

- The job saves each batch's validated questions as soon as that batch finishes (appending
  to `quiz_questions`), while `quiz_status` stays `generating`. The first batch is small
  (~3 questions) so the quiz starts within seconds.
- `GET /documents/{id}/quiz` returns the questions so far plus `expected` (the requested
  count). The frontend polls about every 2 s while `generating`, starts the quiz as soon as
  there's one question, and appends new ones as they arrive ("Question 3 of 10 · 7 more
  loading…").
- Reaching the last available question while still generating shows a "Loading more
  questions…" state that continues automatically.
- The result screen appears once status is `ready` and all questions are answered; the
  score is out of the questions actually generated. If a later batch fails, the quiz keeps
  what it has and ends with "Generated 6 of 10" instead of an error.
- Polling, not streaming (SSE): simpler, and nearly the same experience.

- **Batching rule:** first batch `QUIZ_FIRST_BATCH` questions (default 3), later batches
  up to `QUIZ_BATCH_SIZE` (default 5), one Gemini generate call per batch with a JSON
  response schema. Default 5 questions → 2 calls (3 + 2); 10 → 3 calls (3 + 5 + 2).
  Plus at most one top-up call.
- **Which text each call gets:** whole document → chunks split into consecutive sections,
  one per batch, sized by that batch's share of questions (5 questions: first ~60% of the
  document, then the rest), so questions cover the whole PDF. A section over the per-call
  text limit (~20 pages' worth) is sampled evenly — every n-th chunk — **from a random
  starting offset** (0 to n−1) chosen per quiz, so each New quiz draws different chunks
  while staying spread across the section; nothing extra is stored. Topic quiz → the top-k retrieved chunks are split the same
  way.
- **Request budget for a 5-question quiz:** 2–3 generate + 2–3 embed (de-dup, one per
  batch) + 1 embed for a topic = 4–7 requests, plus retries. All Gemini calls go through
  one rate limiter in `llm.ts` that spaces them under the free-tier per-minute limit.
- Each question must include `quote`: an exact sentence from its source chunk.
- **Validation (user-written):** drop a question if the quote isn't found in its chunk
  (whitespace/case-normalised), options aren't 4 distinct strings, or `answer` isn't 0–3.
- **De-duplication**, in two layers:
  1. *Prevent:* each batch gets different chunks, and the prompt for later batches lists
     the questions already kept ("do not repeat or rephrase these").
  2. *Catch* with `is_duplicate(new_q, kept)` (**user-written**, `# YOUR TURN`): exact match
     after normalising text, then cosine similarity of embeddings of **prompt + correct
     answer** (one batched embed call per batch) against kept questions; drop at or above
     `QUIZ_DEDUP_THRESHOLD` from `.env` (default 0.90). Embeddings stay in memory for the
     job and are not stored. Claude's placeholder does only the exact-text check.
  Dropped duplicates count toward the single top-up call.
- **Too few left** after validation/de-duplication (Claude's call): make at most one extra
  Gemini call to top up, then save whatever there is (e.g. 8 of 10). Zero questions →
  `quiz_status=failed` with a message.

### Topic quiz (goal 3)

Same endpoint with `topic`: embed the topic, retrieve the top-k chunks of that document by
cosine distance (pgvector, **user-written query**), generate questions only from those.
If nothing relevant is found (best distance above a threshold), return a clear
"this document doesn't seem to cover <topic>" error instead of a quiz.

### Ask your PDF (goal 4)

`POST /documents/{id}/ask {question}` → embed the question, retrieve top-k chunks, prompt
Gemini with numbered sources (user-written prompt): answer only from them, cite pages like
`[p. 3]`, say it isn't in the document when it isn't. Returns `{answer, sources: [{page,
text}]}`. Not streamed in the first version. One question at a time (no chat memory).

Frontend: an "Ask" view next to Preview and Quiz for a document; a topic input on the quiz
start screen.

### Evaluation

`backend/eval/` holds a sample PDF's question set (`questions.jsonl`: question + the page
that answers it, 10–20 entries the user writes) and a script that reports **hit@k**: how
often a chunk from the expected page is in the top k. Used to compare chunk sizes and
top-k values.

### Code layout

- `backend/prisma/schema.prisma` — `User`, `Document`, `Chunk`.
- `backend/src/env.ts` (zod-validated config), `db.ts` (Prisma client), `app.ts`
  (`buildApp(deps)` for tests), `index.ts` (listen).
- `backend/src/auth/` — routes, password and token helpers, `requireUser` hook.
- `backend/src/storage.ts` — Supabase signed URLs, download, delete (secret key).
- `backend/src/llm.ts` — Gemini client: generate JSON, embed batch, rate limit, retries,
  fallback models.
- `backend/src/rag/` — `extract.ts`, `chunking.ts`*, `retrieval.ts`*, `quiz.ts`* (prompt,
  validation, `isDuplicate`), `ask.ts`* (prompt), plus the jobs. (* = user-written core,
  Claude provides naive placeholders.)
- `backend/src/routes/documents.ts` — `/documents/*`.
- Frontend: implement `auth.ts`; adapt `upload.ts` (user JWT, path from backend); an `api.ts` fetch helper that adds the
  access token; replace dummy `RECENT_DOCS` / `QUIZZES` with API data; Ask view.

## Left to the builder

Default chunk size/overlap, top-k, similarity thresholds, batch sizes, exact Gemini model
names in `.env.example`, retry timings, UI details of the topic input and Ask view, test
setup.
