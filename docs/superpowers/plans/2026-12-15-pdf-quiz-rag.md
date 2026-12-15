# PDF Quizzes with RAG — Implementation Plan (TypeScript)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A signed-in user uploads a PDF (resumable, to Supabase Storage). The TypeScript backend extracts, chunks and embeds it into Supabase pgvector. The user can take a progressively-loading multiple-choice quiz (whole document or by topic) and ask questions that are answered with page citations.

**Architecture:** A Fastify 5 backend in `backend/`, built by `buildApp(deps)` so tests inject fakes for the two external services (`Storage`, `LLM`). Prisma handles the schema and normal queries; the vector column is `Unsupported` and touched only through raw SQL in `rag/vectors.ts` and `rag/retrieval.ts`. The two background jobs (`process`, `quiz`) start without being awaited after the reply. The RAG steps the user writes live in `backend/src/rag/` as naive `// YOUR TURN` placeholders. Auth is **Supabase Auth**: the browser signs in with `supabase-js`, sends the access token as `Authorization: Bearer`, and the backend only verifies it. The React frontend gets Supabase auth, an API client, the adapted tus upload, polling and the Ask/quiz UI.

**Tech Stack:** Node 26, TypeScript 6, Fastify 5, zod 4, Prisma (`prisma`, `@prisma/client`), `@supabase/server` (token verification, `/core` entry), `@supabase/supabase-js` (backend tests only: admin user creation), `@fastify/cors`, `@google/genai`, `unpdf`, vitest, tsx; React 19 + Vite + `tus-js-client` + `@supabase/supabase-js` (auth).

**Spec:** `docs/superpowers/specs/2026-12-15-pdf-quiz-rag-design.md`

## Global Constraints

- Backend is TypeScript in `backend/` (ESM, `"type": "module"`), using npm. Scripts: `dev` (`node --watch --env-file=.env --import tsx src/index.ts`; `tsx watch` hangs under concurrently), `build`, `typecheck`, `test` (`vitest run`), `db:migrate` (`prisma migrate dev`). The Python backend lives only on the `python-backend` branch (already removed from `main`).
- Database is **Supabase Postgres with Supabase's pgvector** (dashboard → Database → Extensions → `vector`, schema `extensions`). In Prisma: `previewFeatures = ["postgresqlExtensions"]`, `extensions = [vector(schema: "extensions")]`, `Chunk.embedding Unsupported("vector(768)")?`. Tables and columns are snake_case via `@@map`/`@map` (`documents`, `chunks`, `page_start`, …) so raw SQL stays readable.
- **No secrets in code.** All config comes from `backend/.env`, parsed by zod in `src/env.ts`; every variable is in `backend/.env.example`. The Supabase **secret key (`SUPABASE_SECRET_KEY`, `sb_secret_…`) never reaches the browser**; legacy `anon`/`service_role` keys are not used. The backend also has `SUPABASE_PUBLISHABLE_KEY` (tests sign in with it). The frontend keeps `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`, and adds `VITE_API_URL` (default `http://localhost:8000`). `VITE_PDF_BUCKET` is removed in Task 10.
- Gemini model names come from env (`GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS` comma-separated, `GEMINI_EMBED_MODEL`). Every Gemini call goes through the one rate limiter in `src/llm.ts`.
- Config defaults: `PORT=8000`, `QUIZ_DEFAULT_COUNT=5`, `QUIZ_FIRST_BATCH=3`, `QUIZ_BATCH_SIZE=5`, `QUIZ_DEDUP_THRESHOLD=0.90`, `MAX_UPLOAD_BYTES=20971520`, `QUIZ_MAX_CHARS_PER_CALL=60000`, `EMBED_DIM=768`, `RETRIEVAL_TOP_K=8`, `GEMINI_RPM=10`, `SUPABASE_BUCKET=recallio`, `CORS_ORIGINS=http://localhost:5173`, `GEMINI_EMBED_MODEL=gemini-embedding-001`, `GEMINI_FALLBACK_MODELS=` (empty list).
- **Auth is Supabase Auth** (user's decision; replaces the Python JWT port). No `users` table, no passwords, cookies or refresh logic in the backend. The user id is the Supabase user's UUID (`auth.users.id`, JWT `sub`). The backend verifies `Authorization: Bearer <access token>` with `verifyCredentials` from `@supabase/server/core` (read `node_modules/@supabase/server/docs/core-primitives.md` and `security.md` first; pin `issuer` to the project via `fromSupabaseUrl(SUPABASE_URL)`). Never authorize from `user_metadata`. The frontend owns sign-up/sign-in/sign-out/refresh through `supabase-js`.
- **Row Level Security is enabled with no policies on every table** (`documents`, `chunks`), and on any table added later, so Supabase's public Data API can't read them; only the backend's direct Postgres connection can.
- Storage path for a document is exactly `${userId}/${documentId}.pdf`.
- Every `/documents/*` route filters by the logged-in user; another user's document (or a non-UUID id) gives **404**.
- Quiz question shape returned to the frontend: `{prompt, options: [4 strings], answer: 0-3, explanation, page}`.
- User-written functions (`chunkPages`, `searchChunks`, `buildQuizPrompt`, `validateQuestion`, `isDuplicate`, `buildAskPrompt`) ship as deliberately naive placeholders with a doc comment and a `// YOUR TURN` marker. The implementer must **not** write the "good" version.
- No LangChain/LlamaIndex or other RAG frameworks.
- Upload page copy includes: "Free AI tier: don't upload private documents."

## Review Focus

1. **Answering faster than batches arrive:** the user reaches the last loaded question while `quizStatus=generating`. Expected: a "Loading more questions…" state, auto-advancing when the next question arrives, and no question appearing pre-answered. Tested in Task 11.
2. **Re-picking the same file after a refresh or failure:** the same fingerprint gives the same document and path (tus resumes it), not a duplicate row. A finished upload (status ≠ `pending_upload`) gives a new document. Tested in Task 4.
3. **Scanned or empty PDF:** `status=failed` with "No text found — scanned PDFs aren't supported yet", and no Gemini calls. Tested in Task 6.
4. **Clicking "New quiz" twice or on an unprocessed document:** 409, and the existing questions are untouched. Tested in Task 8.
5. **Gemini returns junk or fails mid-quiz:** earlier questions survive; the quiz is `ready` with what it has, or `failed` only with zero questions. Tested in Task 7.

---

## Prerequisites (user)

- In Supabase: enable the `vector` extension (schema `extensions`); use the existing bucket `recallio` (must be **private**); fill `backend/.env` (`DATABASE_URL`, `DIRECT_URL` (Session pooler URI), `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `GEMINI_*`). **Done.** For tests: Authentication → Sign In / Providers → Email enabled (admin-created test users are pre-confirmed, so "Confirm email" can stay on).
- No separate test database (user's decision). DB tests run against the real Supabase tables, but every test creates its own Supabase Auth users (admin API, emails `test-<uuid>@recallio.test`, pre-confirmed) and deletes them in `afterEach`. Deleting an auth user cascades to documents and chunks via the FK, and the tests never read or write anyone else's rows. (A separate Postgres schema was dropped: with Prisma, the `vector` type living in the `extensions` schema doesn't resolve under a custom schema search path.)

---

### Task 0: Spike — presigned resumable upload (throwaway)

Not committed. Throwaway Node script in the scratchpad: `C:\Users\ANKEETA\AppData\Local\Temp\claude\s\210550206017\scratchpad\tus-spike\`.

- [ ] **Step 1:** The script:
  1. calls `POST {SUPABASE_URL}/storage/v1/object/upload/sign/recallio/spike/test.pdf` with the secret key (headers `apikey` and `Authorization: Bearer`, both the secret key) and records the response JSON (the token field);
  2. tus-uploads a ~15 MB file to `/storage/v1/upload/resumable` with headers `apikey: <publishable>`, `x-signature: <token>`, **no `Authorization`**, metadata `bucketName`, `objectName`, `contentType`, 6 MB chunks;
  3. aborts after the first chunk, signs again for the same path, and resumes the same upload URL with the new `x-signature`.
- [ ] **Step 2:** Record the answers here:
  - (a) Did the resume with a new token succeed?
  - (b) Was `Authorization` needed?
  - (c) What's the token field name?
  - (d) Is `x-upsert` needed?
- [ ] **Step 3:** If (a) fails: in Task 10, `uploadPdf` clears the stored tus fingerprint and restarts on a 401/403 at resume. Tell the user.

> **Spike results (2026-12-15):** presigned tus does **not** work: `/storage/v1/upload/resumable` ignores `x-signature`; with the publishable key every create is 403 "new row violates row-level security policy" (anon has no INSERT policy on `storage.objects`). (c) the sign response is `{url, token}`; the token only works for the non-resumable `PUT /object/upload/sign/...`. The bucket rejects `application/octet-stream`.
>
> **Ruling (controller):** keep resumable uploads, authorised by the **user's Supabase Auth JWT** instead of a signed token: tus requests send `apikey: <publishable>` + `Authorization: Bearer <user access token>`, and a storage policy lets an authenticated user INSERT only into `recallio/<their uid>/…`. The backend still creates the document row and chooses the path `${userId}/${documentId}.pdf` (so the folder is the uid). No `x-upsert`, no signed upload token. Task 3 drops `createSignedUpload`; Task 4 returns `{document_id, path, bucket}` and adds the policy migration; Task 10 uses the JWT headers.

---

### Task 1: TypeScript backend skeleton, env, Prisma schema, test harness

**Files:**
- Create: `backend/package.json`, `backend/tsconfig.json`, `backend/vitest.config.ts`, `backend/.env.example`, `backend/prisma/schema.prisma`, `backend/src/env.ts`, `backend/src/db.ts`, `backend/src/app.ts`, `backend/src/index.ts`, `backend/test/helpers.ts`, `backend/test/fakes.ts`, `backend/test/env.test.ts`, `backend/test/health.test.ts`

**Interfaces:**
- Produces (`src/env.ts`): `export const env` is a zod-parsed object with every variable in Global Constraints (numbers coerced, `GEMINI_FALLBACK_MODELS: string[]`, `CORS_ORIGINS: string[]`). It's parsed from `process.env` on import, and a missing required variable throws a message that names it. Required: `DATABASE_URL`, `DIRECT_URL`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`. Also `export function parseEnv(source: Record<string,string|undefined>)` for tests.
- Produces (`prisma/schema.prisma`):
  - No `User` model: users live in Supabase's `auth.users`, which Prisma does not manage.
  - `Document` (`documents`): `id String @id @default(uuid()) @db.Uuid`, `userId String @db.Uuid` (indexed; **no Prisma relation** — the FK `documents.user_id REFERENCES auth.users(id) ON DELETE CASCADE` is added by hand in the migration SQL), `name`, `fingerprint` (indexed), `storagePath`, `sizeBytes Int`, `pages Int?`, `status String @default("pending_upload")`, `error String?`, `createdAt DateTime @default(now())`, `quizStatus String @default("none")`, `quizTopic String?`, `quizExpected Int?`, `quizQuestions Json @default("[]")`, `quizError String?`, `chunks Chunk[]`.
  - `Chunk` (`chunks`): `id Int @id @default(autoincrement())`, `documentId String @db.Uuid` (FK, `onDelete: Cascade`, indexed), `index Int`, `pageStart Int`, `pageEnd Int`, `text String`, `embedding Unsupported("vector(768)")?`.
  - All fields `@map` to snake_case.
- Produces (`src/db.ts`): `export const prisma = new PrismaClient()`.
- Produces (`src/app.ts`): `export type AppDeps = { prisma: PrismaClient; auth: AuthVerifier; storage: Storage; llm: LLM }` and `export async function buildApp(deps: AppDeps): Promise<FastifyInstance>`, which registers cors (`env.CORS_ORIGINS`, allowing the `Authorization` header), the routes, and `GET /` returning `"Hello World"`. `AuthVerifier`/`Storage`/`LLM` are declared in Tasks 2, 3 and 5; until then this task declares them as empty placeholder types in `src/types.ts`. `src/index.ts` builds the app with the real deps and listens on `env.PORT`.
- Produces (`test/helpers.ts`): `testApp(overrides?: Partial<AppDeps>)` returns `{app, auth: FakeAuth, storage: FakeStorage, llm: FakeLLM}` using the real `prisma` and fakes; `createTestUser()` creates a real, pre-confirmed Supabase Auth user `test-<uuid>@recallio.test` with a random password via `supabase.auth.admin.createUser` (secret key) — needed because `documents.user_id` references `auth.users` — and returns `{id, email, password, token}`, where `token` is a fake bearer token `FakeAuth` accepts for that id; `cleanupTestUsers()` deletes every auth user whose email ends `@recallio.test` (admin `listUsers` + `deleteUser`). A global `afterEach` calls `cleanupTestUsers()`. vitest runs with `--env-file=.env`, and test files run sequentially (`fileParallelism: false`). (Task 1 only needs `testApp`; the user helpers land with Task 2.)

- [ ] **Step 1: Write the failing tests**
  - `env.test.ts`: `parseEnv({...required, })` gives `QUIZ_DEFAULT_COUNT === 5`, `QUIZ_FIRST_BATCH === 3`, `QUIZ_BATCH_SIZE === 5`, `QUIZ_DEDUP_THRESHOLD === 0.9`, `MAX_UPLOAD_BYTES === 20971520`; `GEMINI_FALLBACK_MODELS: "a, b"` gives `["a","b"]`; a missing `DATABASE_URL` throws an error mentioning `DATABASE_URL`.
  - `health.test.ts`: `app.inject GET /` returns 200 `"Hello World"`.
- [ ] **Step 2:** Run `cd backend && npm test`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement. Install the dependencies listed in Tech Stack. Write `.env.example` with every variable and a comment each (copy the comments from the current `backend/.env`, without values). Run `npx prisma migrate dev --name init` against Supabase. Edit the generated migration so it starts with `CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;` (before the tables) and adds `ALTER TABLE documents ADD CONSTRAINT documents_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;`, and ends with `ALTER TABLE documents ENABLE ROW LEVEL SECURITY;` and the same for `chunks`. (Prisma's `schemas` is not used; check that a later `prisma migrate dev` doesn't try to drop the hand-written FK — if it does, report it.) Add **no policies**: Supabase exposes `public` tables through its Data API to anyone with the publishable key, so RLS with zero policies blocks that API completely, while the backend's `postgres` connection bypasses RLS and keeps full access. Then reapply.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck` (PASS). Check in Supabase that `documents` and `chunks` exist, `documents.user_id` references `auth.users`, and `chunks.embedding` is `vector(768)`. **Security check:** `curl "$SUPABASE_URL/rest/v1/documents?select=*" -H "apikey: <publishable key>"` returns `[]` (RLS blocks it), not rows; the dashboard's Security Advisor shows no "RLS disabled" warning for these tables.
- [ ] **Step 5: Commit** `feat(backend): TypeScript Fastify skeleton with Prisma schema on Supabase pgvector`

---

### Task 2: Auth with Supabase (backend verification + frontend)

**Files:**
- Create: `backend/src/auth.ts`, `backend/test/auth.test.ts`; fill `FakeAuth` in `backend/test/fakes.ts`; add `createTestUser`/`cleanupTestUsers` to `backend/test/helpers.ts`
- Modify: `backend/src/app.ts`, `backend/src/index.ts`
- Create: `frontend/src/supabase.ts`, `frontend/src/api.ts`, `frontend/src/api.test.ts`
- Modify: `frontend/src/auth.ts` (replace the backend-JWT TODOs), `frontend/package.json` (add `@supabase/supabase-js`, `vitest`, `"test": "vitest run"`)

**Interfaces:**
- Produces (backend `src/auth.ts`):
  - `type AuthUser = { id: string; email: string }`; `interface AuthVerifier { verify(token: string): Promise<AuthUser | null> }` (null for any invalid/expired/foreign token — never throws for a bad token).
  - `class SupabaseAuthVerifier implements AuthVerifier`, built from `env.SUPABASE_URL` + keys, using `verifyCredentials` from `@supabase/server/core` with `issuer: fromSupabaseUrl(SUPABASE_URL)`; `id` = claim `sub`, `email` = claim `email`.
  - `requireUser`: a Fastify `preHandler` that reads `Authorization: Bearer`, calls `deps.auth.verify`, sets `request.user: AuthUser`, and otherwise replies 401 `{"detail":"Not authenticated"}` with `WWW-Authenticate: Bearer`. Errors use the shape `{detail: string}` everywhere, so the frontend has one error format.
  - `GET /auth/me` (requireUser) returns `{id, email}`. There are no register/login/logout routes.
- Produces (`test/fakes.ts`): `FakeAuth implements AuthVerifier` with `tokenFor(user: AuthUser): string`.
- Produces (frontend `supabase.ts`): the client from `VITE_SUPABASE_URL` + `VITE_SUPABASE_PUBLISHABLE_KEY` (see `git show feature/supabase-auth:frontend/src/supabase.ts`).
- Produces (frontend `auth.ts`): keep the exported signatures (`currentUser`, `onAuthChange`, `register` — returns `User | null`, null when email confirmation is pending —, `login`, `logout`, `getAccessToken`, `isValidEmail`, `MIN_PASSWORD_LENGTH`). Implement with `supabase.auth`, starting from `git show feature/supabase-auth:frontend/src/auth.ts` **without its `console.log` lines** (they print sessions/tokens). `getAccessToken()` returns `(await supabase.auth.getSession()).data.session.access_token` (supabase-js auto-refreshes), throwing `ApiError(401)` when signed out. Update callers (`AuthPage`) for `register` possibly returning null ("Check your email to confirm your account").
- Produces (frontend `api.ts`): `API_URL`; `apiFetch(path, init?)`, which adds `Authorization: Bearer <getAccessToken()>` and on a 401 calls `supabase.auth.refreshSession()` once and retries once; `class ApiError extends Error { status }`; `apiJson<T>(path, init?)`, which throws `ApiError(detail)` on non-2xx.

- [ ] **Step 1: Write the failing tests**
  - Backend `auth.test.ts`:
    - `/auth/me with a FakeAuth token returns the user`
    - `/auth/me without token is 401 with WWW-Authenticate`; `malformed header ("Token x", "Bearer ") is 401`
    - `SupabaseAuthVerifier accepts a real access token`: `createTestUser()`, sign in with `signInWithPassword` using a publishable-key client, `verify(access_token)` returns `{id, email}` matching the created user
    - `SupabaseAuthVerifier rejects garbage and a tampered token` (flip a char in the signature) → null
    - `deleting the auth user cascades its documents`: insert a document row for a test user, delete the user via admin API, the row is gone
  - Frontend `api.test.ts` (mock `./supabase`):
    - `adds bearer token`
    - `refreshes once on 401 and retries with new token`; `second 401 is returned as ApiError(401)`
    - `apiJson throws ApiError with detail and status`
- [ ] **Step 2:** Run `npm test` in both folders. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` in both folders (PASS) and `npm run build` in the frontend. Manually: sign up in the browser, reload (still signed in), `/auth/me` via the app returns the user, log out.
- [ ] **Step 5: Commit** `feat: Supabase Auth — backend token verification and frontend sign-in`

---

### Task 3: Supabase storage client

**Files:**
- Create: `backend/src/storage.ts`, `backend/test/storage.test.ts`; fill `FakeStorage` in `backend/test/fakes.ts`

**Interfaces:**
- Produces:
  - `interface Storage { signedDownloadUrl(path: string, expiresIn?: number): Promise<string>; download(path: string): Promise<Uint8Array>; delete(path: string): Promise<void> }`.
  - `class SupabaseStorage implements Storage`, with `constructor(opts: {url, secretKey, bucket, fetch?: typeof fetch})`, sending `apikey: <secretKey>` and `Authorization: Bearer <secretKey>`,, using the Storage REST API:
    - sign download: `POST /storage/v1/object/sign/{bucket}/{path}` with `{expiresIn}`, returning an absolute URL
    - download: `GET /storage/v1/object/{bucket}/{path}`
    - delete: `DELETE /storage/v1/object/{bucket}` with `{prefixes:[path]}`
    - Non-2xx throws `StorageError`.
  - `FakeStorage`: an in-memory `files: Map`, `deleted: string[]`, and `put(path, bytes)`.

- [ ] **Step 1: Write the failing tests** with an injected fake `fetch`:
  - `signs download with secret key`: checks the URL and method and the `apikey` and `Authorization: Bearer <key>` headers
  - `download url is absolute`
  - `non-2xx throws StorageError`
- [ ] **Step 2:** Run `npm test -- storage`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests (PASS).
- [ ] **Step 5: Commit** `feat(backend): Supabase storage client`

---

### Task 4: Documents routes (upload target, list, get, file URL, delete)

**Files:**
- Create: `backend/src/routes/documents.ts`, `backend/test/documents.test.ts`, `backend/prisma/migrations/<ts>_storage_upload_policy/migration.sql` (hand-written, applied with `prisma migrate deploy`)
- Modify: `backend/src/app.ts`

**Interfaces:**
- Consumes: `requireUser`, `Storage`, `env.MAX_UPLOAD_BYTES`.
- Produces:
  - `POST /documents/upload-url` with zod body `{name, size: int, fingerprint}`. Returns `{document_id, path, bucket}`. 422 if the name doesn't end `.pdf` (case-insensitive) or the size is ≤ 0 or > max. It reuses this user's `pending_upload` document with the same fingerprint (same path, so tus can resume).
  - `GET /documents` returns `DocumentOut[]`, newest first. It first deletes this user's `pending_upload` documents older than 24 h, along with their storage objects; storage errors are ignored.
  - `GET /documents/:id` returns `DocumentOut`. `GET /documents/:id/file-url` returns `{url}` (409 unless `processing` or `ready`). `DELETE /documents/:id` returns 204 (storage object, then row).
  - `DocumentOut` (snake_case JSON): `{id, name, size_bytes, pages, status, error, created_at, quiz_status, question_count}`.
  - `getOwnedDocument(prisma, userId, id): Promise<Document>`, which throws a 404 error for a missing document, another user's document, or a non-UUID id. Reused by later tasks.

- [ ] **Step 1: Write the failing tests**:
  - `upload-url creates pending document with path userId/docId.pdf`
  - `rejects non-pdf and >20MB with 422`
  - `same fingerprint reuses pending document and path`
  - `same fingerprint after upload finished creates a new document`
  - `another user's document is 404 for get, file-url and delete; non-UUID id is 404`
  - `list removes pending documents older than 24h and their files`: a 25 h old one is gone with its path in `storage.deleted`; a 1 h old one remains
  - `delete removes storage object and chunks`
- [ ] **Step 2:** Run `npm test -- documents`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests (PASS).
- [ ] **Step 4b: Storage policy + real resumable check.** Migration SQL: `create policy "recallio: users upload own pdfs" on storage.objects for insert to authenticated with check (bucket_id = 'recallio' and (storage.foldername(name))[1] = (select auth.uid())::text);` — no UPDATE/DELETE policy (deletes go through the backend's secret key). Then verify with a throwaway scratchpad script (not committed): create a test user, sign in, tus-upload ~15 MB to `<uid>/<uuid>.pdf` with `apikey: <publishable>` + `Authorization: Bearer <access token>`, abort after the first chunk, resume the same upload URL (expected success); uploading into another uid's folder → 403. If resume needs SELECT on the user's own folder, add a matching `for select` policy and say so. Delete the test objects and user afterwards. Never print keys or tokens.
- [ ] **Step 5: Commit** `feat(backend): documents routes and per-user storage upload policy`

---

### Task 5: Gemini client with rate limit, retry and fallback

**Files:**
- Create: `backend/src/llm.ts`, `backend/test/llm.test.ts`; fill `FakeLLM` in `backend/test/fakes.ts`

**Interfaces:**
- Produces:
  - `interface LLM { generateJson<T = unknown>(prompt: string, schema: object): Promise<T>; embed(texts: string[], task: "document" | "query"): Promise<number[][]> }`. `embed` returns one `EMBED_DIM`-length vector per text, in order.
  - `class LLMError extends Error`.
  - `class RateLimiter`, with `constructor(rpm: number, now = Date.now, sleep = (ms) => Promise)`; `acquire(): Promise<void>` allows at most `rpm` acquisitions per rolling 60 s, served in order.
  - `class GeminiLLM implements LLM`, with `constructor(opts: {apiKey, model, fallbackModels, embedModel, embedDim, limiter, client?, retryDelayMs = 2000})`:
    - generate: `responseMimeType: "application/json"` and `responseSchema`.
    - embed: `outputDimensionality`, `taskType` `RETRIEVAL_DOCUMENT` or `RETRIEVAL_QUERY`, requests of at most 100 texts.
    - Retry policy (both methods): 429/503/timeout means one retry on the same model after `retryDelayMs`, then the next model. 404 means the next model immediately. Anything else (empty, blocked or invalid JSON) throws `LLMError` immediately. All models exhausted throws `LLMError("Gemini: no model answered (...)")`. Every attempt calls `limiter.acquire()`.
  - `FakeLLM`, with `constructor(responses: Array<unknown | Error> | ((prompt: string, call: number) => unknown), embedFn?)`, recording `prompts` and `embedCalls`. The default embed is a deterministic hash-based vector of length `EMBED_DIM`. An `Error` response is thrown.

- [ ] **Step 1: Write the failing tests** with a fake `@google/genai` client:
  - `rate limiter delays the (rpm+1)th call until 60s after the first`
  - `429 twice then fallback succeeds`: calls are [primary, primary, fallback]
  - `404 skips to fallback immediately`
  - `invalid JSON throws LLMError`
  - `all models busy throws LLMError`
  - `embed splits 150 texts into 2 requests and keeps order`
- [ ] **Step 2:** Run `npm test -- llm`. Expected: FAIL.
- [ ] **Step 3:** Implement. Check the installed `@google/genai` README for the exact method and option names.
- [ ] **Step 4:** Run the tests (PASS). Run a smoke test, `npx tsx --env-file=.env -e "import('./src/llm.ts').then(async m=>console.log((await m.createLLM().embed(['hi'],'query'))[0].length))"`, which should print `768`. (`createLLM()` builds a `GeminiLLM` from `env`.)
- [ ] **Step 5: Commit** `feat(backend): Gemini client with rate limiting, retries and model fallback`

---

### Task 6: Processing pipeline (extract → chunk → embed)

**Files:**
- Create: `backend/src/rag/extract.ts`, `backend/src/rag/chunking.ts`, `backend/src/rag/vectors.ts`, `backend/src/rag/processJob.ts`, `backend/test/pdfs.ts`, `backend/test/processing.test.ts`
- Modify: `backend/src/routes/documents.ts`

**Interfaces:**
- Produces:
  - `extractPages(pdf: Uint8Array): Promise<string[]>` (`unpdf`, one string per page). Throws `ExtractError` for unreadable or encrypted PDFs.
  - `type ChunkDraft = {index: number; pageStart: number; pageEnd: number; text: string}` and `chunkPages(pages: string[]): ChunkDraft[]`. **Placeholder (`// YOUR TURN`):** each page is cut into consecutive 1000-character pieces with no overlap, blank pieces are dropped, and pages are 1-based. The doc comment lists what good chunking considers: sentence boundaries, overlap, spanning pages, headers and footers.
  - `rag/vectors.ts` (the only module, along with `retrieval.ts`, that touches the vector column):
    - `toVectorLiteral(v: number[]): string` returns `"[0.1,0.2,...]"`.
    - `insertChunks(prisma, documentId, drafts: ChunkDraft[], embeddings: number[][]): Promise<void>` does one `$executeRaw` multi-row `INSERT INTO chunks (document_id, index, page_start, page_end, text, embedding) VALUES ... (${literal}::vector)`, built with `Prisma.join`. Batches hold at most 200 rows.
  - `runProcessing(documentId: string, deps: AppDeps): Promise<void>` downloads, extracts and chunks. If all pages are blank, it sets `failed` with `error = "No text found — scanned PDFs aren't supported yet"` and makes no LLM call. Otherwise it embeds (`"document"`), deletes old chunks and runs `insertChunks`, then sets `pages` and `status=ready`. Any error sets `failed` with a short message and is logged; it never throws.
  - `POST /documents/:id/process` returns 202 and `DocumentOut`. It's allowed from `pending_upload` or `failed`, and gives 409 otherwise. It sets `processing`, then `void runProcessing(...)`. In tests, `buildApp` accepts `deps.runJob?: (p: Promise<void>) => void` so tests can await the job; by default the promise is not awaited.
  - `test/pdfs.ts`: `makePdf(pages: string[]): Uint8Array`, a minimal text PDF. `makePdf([""])` gives a blank PDF.

- [ ] **Step 1: Write the failing tests**:
  - `extractPages returns text per page`
  - `chunkPages placeholder`: 2500 chars gives 3 chunks on page 1 with indexes 0, 1, 2; blank pages give none
  - `toVectorLiteral formats numbers`
  - `process success`: status `ready`, `pages === 2`, the chunk count matches, and `SELECT count(*) FROM chunks WHERE embedding IS NOT NULL` equals the chunk count; 1 embed call
  - `blank PDF fails without LLM calls`
  - `LLMError marks failed`
  - `processing twice is 409`
- [ ] **Step 2:** Run `npm test -- processing`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests (PASS).
- [ ] **Step 5: Commit** `feat(backend): PDF processing job with placeholder chunker and raw-SQL vector insert`

---

### Task 7: Quiz generation core

**Files:**
- Create: `backend/src/rag/quiz.ts`, `backend/src/rag/quizJob.ts`, `backend/src/rag/retrieval.ts`, `backend/test/quiz.test.ts`

**Interfaces:**
- Produces (`rag/retrieval.ts`, created here and used again in Task 8):
  - `type RetrievedChunk = {id: number; index: number; pageStart: number; pageEnd: number; text: string; distance: number}`.
  - `searchChunks(prisma, documentId: string, queryEmbedding: number[], k: number): Promise<RetrievedChunk[]>`, best first. **Placeholder (`// YOUR TURN`):** the first `k` chunks by `index` via normal Prisma, with `distance: 0`, ignoring the embedding. The doc comment shows the raw pgvector form (`ORDER BY embedding <=> ${literal}::vector LIMIT ${k}`) and asks the user to add a max-distance cut-off so off-topic queries return `[]`.
- Produces (`rag/quiz.ts`):
  - `type QuizQuestion = {prompt: string; options: [string,string,string,string]; answer: 0|1|2|3; explanation: string; quote: string; page: number}`.
  - `toPublic(q)` returns `{prompt, options, answer, explanation, page}`.
  - `type ChunkLike = {pageStart: number; text: string}`.
  - `planBatches(count, first, size): number[]`: `(5,3,5)` gives `[3,2]`, `(10,3,5)` gives `[3,5,2]`, `(2,3,5)` gives `[2]`, `(3,3,5)` gives `[3]`.
  - `splitSections<T>(chunks: T[], sizes: number[]): T[][]`: consecutive and proportional to `sizes`; every section is non-empty (reusing chunks if there are fewer chunks than batches).
  - `sampleEvenly<T extends ChunkLike>(chunks: T[], maxChars: number, rand: () => number): T[]`: returns all chunks if they fit. Otherwise `n = ceil(total/maxChars)` and it takes every n-th chunk starting at `floor(rand()*n)`, keeping order.
  - `QUIZ_SCHEMA`: `{questions: [{prompt, options (4 strings), answer (int), explanation, quote, source (int, 1-based chunk number)}]}`.
  - `buildQuizPrompt(chunks: ChunkLike[], n: number, avoid: string[], topic: string | null): string`. **Placeholder (`// YOUR TURN`):** "Write {n} multiple-choice questions about this text as JSON." followed by the numbered chunks `[1]`, `[2]`, … and the avoid list. The doc comment lists what to improve.
  - `parseQuestions(raw: unknown, chunks: ChunkLike[]): Array<{q: QuizQuestion; source: string}>`: `page` is the source chunk's `pageStart`; malformed items or an out-of-range `source` are skipped.
  - `validateQuestion(q, sourceText): boolean`. **Placeholder (`// YOUR TURN`):** 4 options and `0 <= answer <= 3`.
  - `isDuplicate(newQ, newEmb: number[], kept: QuizQuestion[], keptEmbs: number[][], threshold: number): boolean`. **Placeholder (`// YOUR TURN`):** exact match on lowercase, whitespace-collapsed prompts.
  - `dedupText(q)` returns `` `${q.prompt}\nAnswer: ${q.options[q.answer]}` ``.
- Produces (`rag/quizJob.ts`): `runQuizJob(documentId: string, count: number, topic: string | null, deps: AppDeps, rand = Math.random): Promise<void>`. It never throws. Algorithm:
  1. Load chunks ordered by index (no embeddings needed). If `topic` is set, call `searchChunks(prisma, id, (await llm.embed([topic],"query"))[0], env.RETRIEVAL_TOP_K)`. If that returns `[]`, set `quizStatus=failed` with `quizError = 'This document doesn\'t seem to cover "<topic>"'`.
  2. `sizes = planBatches(...)`, `sections = splitSections(...)`.
  3. Per batch: `sampleEvenly`, then `generateJson(buildQuizPrompt(..., avoid = kept prompts), QUIZ_SCHEMA)`, then `parseQuestions`, then `validateQuestion`, then one `embed(dedupTexts, "document")`, then `isDuplicate`. Keep at most the batch size. **Update `quizQuestions` in the DB after each batch** with the full array so far. A batch error is logged and the job moves to the next batch.
  4. If there are fewer than `count`: make **one** top-up call over the whole sampled document (or the topic chunks) for the remainder.
  5. Finish with `ready` if there is at least 1 question, otherwise `failed` with `"Couldn't generate questions from this document. Try again."`.

- [ ] **Step 1: Write the failing tests**:
  - `planBatches`: the four cases above
  - `splitSections proportional`: 10 chunks with `[3,2]` give 6 and 4; 1 chunk with `[3,2]` gives two non-empty sections
  - `sampleEvenly returns all when they fit`
  - `sampleEvenly uses random offset`: 12×1000 chars with max 4000 gives n=3, and `rand` returning 0, 0.4 or 0.9 gives offsets 0, 1 and 2
  - `parseQuestions maps page and skips bad source`
  - `job saves first batch before second`: `FakeLLM` uses a function that, on the 2nd generate call, reads the document via `prisma` and asserts 3 questions with `quizStatus === "generating"`
  - `job drops duplicate and tops up once`: at most 3 generate calls
  - `batch error keeps earlier questions`: `ready` with 3
  - `all invalid gives failed with message`
  - `topic not covered fails with topic in message`: `searchChunks` is stubbed to `[]` via `vi.mock`
  - `toPublic has exactly the public keys`
- [ ] **Step 2:** Run `npm test -- quiz`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests (PASS).
- [ ] **Step 5: Commit** `feat(backend): progressive quiz generation job with placeholder prompt, validation and dedup`

---

### Task 8: Quiz endpoints

**Files:**
- Modify: `backend/src/routes/documents.ts`
- Create: `backend/test/quizApi.test.ts`

**Interfaces:**
- Produces:
  - `POST /documents/:id/quiz` with body `{count?: int 1–20, topic?: string ≤ 100 (trimmed, empty → null)}`. Returns 202 and `QuizOut`. 409 `"Document isn't ready yet"` unless the document is `ready`; 409 `"A quiz is already being generated"` while generating. Otherwise it resets the quiz fields (`generating`, topic, `quizExpected = count ?? env.QUIZ_DEFAULT_COUNT`, `[]`, null error) and starts `runQuizJob`.
  - `GET /documents/:id/quiz` returns `QuizOut {status, topic, expected, error, questions: PublicQuestion[]}`.

- [ ] **Step 1: Write the failing tests**:
  - `default count is 5`
  - `409 when not ready`
  - `409 when generating leaves questions unchanged`
  - `end to end with FakeLLM gives ready with public-shaped questions`
  - `other user is 404`
  - `searchChunks placeholder returns first k by index`
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` (all PASS).
- [ ] **Step 5: Commit** `feat(backend): quiz endpoints`

---

### Task 9: Ask your PDF

**Files:**
- Create: `backend/src/rag/ask.ts`, `backend/test/ask.test.ts`
- Modify: `backend/src/routes/documents.ts`

**Interfaces:**
- Produces:
  - `ASK_SCHEMA = {answer: string}`.
  - `buildAskPrompt(question, chunks: RetrievedChunk[]): string`. **Placeholder (`// YOUR TURN`):** "Answer the question using this text." followed by the chunks as `[p. {pageStart}] {text}`.
  - `answerQuestion(deps, documentId, question): Promise<{answer: string; sources: {page: number; text: string}[]}>`: embeds the question (`"query"`), runs `searchChunks(k = RETRIEVAL_TOP_K)`, then `generateJson`. With no chunks it returns "I couldn't find that in this document." with empty sources and makes no generate call.
  - `POST /documents/:id/ask` with body `{question: 1–500 chars}`. 409 unless `ready`; `LLMError` gives 503 `"The AI service is busy — try again in a minute"`. Synchronous.

- [ ] **Step 1: Write the failing tests**: `returns answer and sources with pages`, `no chunks skips generation`, `LLMError is 503`, `409 not ready`, `other user 404`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` (PASS).
- [ ] **Step 5: Commit** `feat(backend): ask-your-PDF endpoint with placeholder prompt`

---

### Task 10: Frontend documents, resumable upload, processing status

**Files:**
- Create: `frontend/src/documents.ts`, `frontend/src/documents.test.ts`
- Modify: `frontend/src/upload.ts`, `frontend/src/components/UploadPanel.tsx`, `frontend/src/App.tsx`, `frontend/src/data.ts`, `frontend/src/components/Sidebar.tsx`, `frontend/src/components/PreviewPanel.tsx`, `frontend/.env.example` (drop `VITE_PDF_BUCKET`)

**Interfaces:**
- Consumes: `apiJson`/`apiFetch` (Task 2); backend routes (Tasks 4, 6, 8, 9).
- Produces (`documents.ts`):
  - Types: `DocStatus`, `QuizStatus`, `DocumentOut`, `UploadTarget {document_id, path, bucket}`, `QuizQuestion {prompt, options: [string,string,string,string], answer: 0|1|2|3, explanation, page}`, `QuizOut`, `AskResult`.
  - Functions: `listDocuments`, `getDocument`, `requestUploadTarget(file)` (fingerprint `${file.lastModified}-${file.size}-${file.name}`), `startProcessing`, `deleteDocument`, `getFileUrl`, `startQuiz(id, opts?)`, `getQuiz`, `askDocument`.
  - `pollUntil<T>(fn, done, {intervalMs, signal?, onUpdate?}): Promise<T>`.
- `upload.ts`: `uploadPdf(file, target: UploadTarget, onProgress): UploadHandle`. It keeps the current tus settings (6 MB, retries, `findPreviousUploads` resume, `removeFingerprintOnSuccess`) and sets `objectName = target.path`, `bucketName = target.bucket`, headers `{apikey: <publishable>, Authorization: 'Bearer ' + await getAccessToken()}` (per the spike ruling; refresh the header in tus `onBeforeRequest` so a long upload survives token refresh), no `x-upsert`, no `userId` parameter.
- `data.ts`: `UploadedDoc` is replaced by `DocumentOut`, and `RECENT_DOCS` is deleted.
- UploadPanel flow: `requestUploadTarget`, then `uploadPdf`, then `startProcessing`, then `pollUntil(getDocument, ready|failed, 2000)`. It shows "Uploading n%", then "Reading your PDF…", then ready or the error, plus the privacy note. App loads `listDocuments()` after login; delete calls `deleteDocument`; Preview uses `getFileUrl` and `question_count`.

- [ ] **Step 1: Write the failing tests**: `requestUploadTarget sends fingerprint "<lastModified>-<size>-<name>"`, `pollUntil stops when done and calls onUpdate each time` (fake timers), `pollUntil stops on abort`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run build` (PASS). Manually: upload a ~15 MB PDF and cut the network partway, then confirm it resumes. Reload mid-upload and re-pick the same file, then confirm it continues. The document reaches `ready`.
- [ ] **Step 5: Commit** `feat(frontend): documents list, resumable upload, processing status`

---

### Task 11: Frontend progressive quiz

**Files:**
- Create: `frontend/src/useQuiz.ts`, `frontend/src/quizProgress.ts`, `frontend/src/quizProgress.test.ts`
- Modify: `frontend/src/components/QuizPanel.tsx` (props at lines 11–16, state and navigation at 26–49, title at 89, dots at 101), `frontend/src/App.tsx`
- Delete: `frontend/src/quizzes.ts` (its `Question` type becomes `QuizQuestion` in `documents.ts`)

**Interfaces:**
- Produces:
  - `quizProgress.ts` (pure):
    - `nextStep(index, available, generating)` returns `{step: 'question'|'waiting'|'finished', index}`.
    - `resolveWaiting(index, available, generating)` returns a `Step`.
    - `progressLabel(index, available, expected, generating)` returns `"Question 3 of 5 · 2 more loading…"` while generating, and `"Question 3 of 4"` when done (out of the available questions).
  - `useQuiz(docId)` returns `{status, questions, expected, error, start(opts?)}`. It polls every 2000 ms while `generating`.
  - `QuizPanel` props are `{doc, questions, expected, generating, onRetake, onNewQuiz, onExit}`. `answers` starts as `[]` and is read as `answers[i] ?? null`. The waiting copy is "Loading more questions…". The result appears when `finished`, with "Generated {n} of {expected}" if short.
  - Quiz start: an optional topic input plus "Start quiz", which calls `start({topic})` and shows `error`. "New quiz" calls `start` again; "Retake" remounts with the same questions and makes no API call.

- [ ] **Step 1: Write the failing tests**:
  - `nextStep(1,3,true)` gives `question` at 2; `nextStep(2,3,true)` gives `waiting` at 3; `nextStep(2,3,false)` gives `finished`.
  - `resolveWaiting(3,4,true)` gives `question`; `resolveWaiting(3,3,false)` gives `finished`; `resolveWaiting(3,3,true)` gives `waiting`.
  - `progressLabel(2,3,5,true) === "Question 3 of 5 · 2 more loading…"`; `progressLabel(2,4,5,false) === "Question 3 of 4"`.
  - `new question is unanswered`: `answers=[1,2,0]` with a 4th question gives `(answers[3] ?? null) === null`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement and wire into `App.tsx` (replacing `QUIZZES[activeDoc.id]`).
- [ ] **Step 4:** Run `npm test` and `npm run build` (PASS). Manually: the first question appears before all 5 exist; answering fast shows "Loading more questions…" and continues; Retake makes no network request.
- [ ] **Step 5: Commit** `feat(frontend): progressive quiz loading, topic quizzes, new quiz and retake`

---

### Task 12: Frontend Ask view

**Files:**
- Create: `frontend/src/components/AskPanel.tsx`
- Modify: `frontend/src/data.ts` (`View` gets `{kind: 'ask'; docId}`), `frontend/src/App.tsx`, `frontend/src/components/PreviewPanel.tsx` (an "Ask" button), `frontend/src/App.css`

**Interfaces:**
- Produces: `AskPanel {doc, onExit}`: a question input (max 500 characters), a submit button disabled while loading, the answer, and a collapsible sources list (`p. {page}` with the first ~300 characters). Errors are shown inline. Earlier Q&A pairs live in component state only.

- [ ] **Step 1:** Implement and wire navigation.
- [ ] **Step 2:** Run `npm run build` and `npm run lint` (PASS).
- [ ] **Step 3:** Manually ask a question on a real PDF; sources appear, and an empty question can't be submitted.
- [ ] **Step 4: Commit** `feat(frontend): ask-your-PDF view with sources`

---

### Task 13: Retrieval evaluation script

**Files:**
- Create: `backend/eval/questions.example.jsonl`, `backend/src/eval/hitAtK.ts`, `backend/src/eval/runEval.ts`, `backend/test/eval.test.ts`
- Modify: `backend/package.json` (script `"eval": "tsx --env-file=.env src/eval/runEval.ts"`)

**Interfaces:**
- Produces:
  - `hitAtK(results: Array<Array<[pageStart: number, pageEnd: number]>>, expectedPages: number[]): number`.
  - CLI: `npm run eval -- --document <uuid> --file eval/questions.jsonl --k 5`. It reads `{"question", "page"}` lines, embeds each question (`"query"`), runs `searchChunks`, and prints ✓/✗ per question with the pages found, then `hit@5: 0.70 (14/20)`.
  - `questions.example.jsonl` has 3 example lines; the user writes the real 10–20.

- [ ] **Step 1: Write the failing test**: `hitAtK([[[1,1],[3,4]], [[2,2]]], [4,5]) === 0.5`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` (PASS). Run the CLI on a real document; the placeholder retrieval should score low, which is the baseline.
- [ ] **Step 5: Commit** `feat(backend): retrieval hit@k evaluation script`

---

## After the build: the user's turn (learning track)

Not implementer tasks. Done by the user, one at a time. After each one, re-run the app and the eval to see the difference.

**For every item, before the user starts, Claude gives (user's request):**
- a short explanation of the concept and why the placeholder is weak, shown on the user's own PDF output;
- **reference examples to learn from**: a small, standalone worked example of the same technique on *different* toy data (e.g. a sentence-splitter with overlap on a short paragraph; a pgvector `ORDER BY embedding <=> $1 LIMIT k` query on a 3-row table; a before/after prompt for a different subject; a cosine-similarity function with two hand-computed vectors), plus 1–2 links to good docs or articles. Each example is close enough to copy the pattern but not a drop-in answer for Recallio;
- the exact function to edit, its signature, and how to test it (vitest name or `npm run eval` command);
- hints on request if the user gets stuck, from a small nudge up to near-complete, never the full solution unless asked.

After the user's attempt, Claude reviews it: what works, any bugs, one or two improvements, and the eval and app difference.

1. `rag/chunking.ts` → `chunkPages`: sentence-aware chunks with overlap, allowed to span pages.
2. `rag/retrieval.ts` → `searchChunks`: a real pgvector cosine-distance query (`$queryRaw`) with a max-distance cut-off.
3. `rag/quiz.ts` → `buildQuizPrompt`: grounding, the quote requirement, variety, distractors, topic focus.
4. `rag/quiz.ts` → `validateQuestion`: distinct options, the quote found in the normalised source.
5. `rag/quiz.ts` → `isDuplicate`: cosine similarity on prompt + answer embeddings against `QUIZ_DEDUP_THRESHOLD`.
6. `rag/ask.ts` → `buildAskPrompt`: answer only from sources, `[p. N]` citations, a "couldn't find" fallback.
