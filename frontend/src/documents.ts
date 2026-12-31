// Calls to the backend's /documents routes, plus the polling helper.
// Write these in order: TODO 1 to 4 here, 5 in upload.ts, 6 to 8 in UploadPanel.tsx.
// Check TODOs 1 to 4 with: npx vitest run src/documents.test.ts

import { ApiError, apiJson } from "./api"

export type DocStatus = 'pending_upload' | 'processing' | 'ready' | 'failed'

export type EmbedStatus = 'none' | 'running' | 'ready' | 'failed'
/** `paused`: a batch is waiting to be answered and more can be requested. */
export type QuizStatus = 'none' | 'generating' | 'paused' | 'ready' | 'failed'

/** A document as the backend returns it (toDocumentOut in backend/src/routes/documents.ts). */
export type DocumentOut = {
  id: string
  name: string
  size_bytes: number
  pages: number | null
  /** Pages read so far while processing; `pages` is the total. */
  pages_read: number
  status: DocStatus
  error: string | null
  created_at: string
  quiz_status: QuizStatus
  question_count: number
  embed_status: EmbedStatus
  chunks_total: number
  chunks_embedded: number
}

export type QuizQuestion = {
  prompt: string
  options: [string, string, string, string]
  answer: 0 | 1 | 2 | 3
}

/** A quiz as the backend returns it (toQuizOut in backend/src/routes/documents.ts). */
export type QuizOut = {
  status: QuizStatus
  topic: string | null
  /** How many questions were asked for; `questions` may still be growing towards it. */
  expected: number
  error: string | null
  questions: QuizQuestion[]
  /** Position of the newest batch's first question. */
  batch_start: number
  /** How many questions are being generated right now. */
  loading: number
}

/** Where the backend wants the browser to upload the PDF. */
export type UploadTarget = { document_id: string; path: string; bucket: string }

/** Creates the document row (or finds the unfinished one) and returns its upload path. */
export async function requestUploadTarget(file: File): Promise<UploadTarget> {
  const fingerprint = `${file.lastModified}-${file.size}-${file.name}`
  return apiJson<UploadTarget>('/documents/upload-url', {body:JSON.stringify({ name: file.name, size: file.size, fingerprint }),headers:{ 'Content-Type': 'application/json' }, method: 'POST'})
}

/** Tells the backend the file is uploaded; it starts extract, chunk, embed, store. */
export async function startProcessing(id: string): Promise<DocumentOut> {
  return apiJson<DocumentOut>(`/documents/${id}/process`, { method: 'POST' })
}

/** Like startProcessing, but fine with it having started already (the reply may have been lost). */
export async function ensureProcessing(id: string): Promise<void> {
  try {
    await startProcessing(id)
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 409)) throw err
  }
}

/** Errors about the PDF itself (processJob.ts in the backend); trying again can't help. */
const UNREADABLE = ['Could not read this PDF', "No text found — scanned PDFs aren't supported yet"]

/** Whether processing failed for a reason that may have passed. */
export function canRetryProcessing(doc: Pick<DocumentOut, 'status' | 'error'>): boolean {
  return doc.status === 'failed' && !UNREADABLE.includes(doc.error ?? '')
}

/** The document's current state. */
export async function getDocument(id: string): Promise<DocumentOut> {
 return apiJson<DocumentOut>(`/documents/${id}`,{method:'GET'})
}

/** The user's documents, newest first. */
export async function listDocuments(): Promise<DocumentOut[]> {
  return apiJson<DocumentOut[]>('/documents')
}

export async function deleteDocument(id: string): Promise<void> {
  return apiJson<void>(`/documents/${id}`, { method: 'DELETE' })
}

/** A temporary link to the PDF itself. */
export async function getFileUrl(id: string): Promise<string> {
  return (await apiJson<{ url: string }>(`/documents/${id}/file-url`)).url
}

/** Restarts an embedding that failed; finished chunks are kept. */
export async function retryEmbedding(id: string): Promise<DocumentOut> {
  return apiJson<DocumentOut>(`/documents/${id}/embed`, { method: 'POST' })
}

/** Generates a new quiz, replacing the document's current one. */
export async function startQuiz(id: string): Promise<QuizOut> {
  return apiJson<QuizOut>(`/documents/${id}/quiz`, { method: 'POST' })
}

export async function getQuiz(id: string): Promise<QuizOut> {
  return apiJson<QuizOut>(`/documents/${id}/quiz`)
}

/**
 * Makes sure the document has a quiz to open. Asks the backend first, so a quiz made in
 * another tab or on another device is opened rather than replaced.
 */
export async function ensureQuiz(id: string): Promise<void> {
  const { status } = await getQuiz(id)
  if (status !== 'none' && status !== 'failed') return
  try {
    await startQuiz(id)
  } catch (err) {
    // Another tab got there first: that quiz is the one to open.
    if (!(err instanceof ApiError && err.message === 'A quiz is already being generated')) throw err
  }
}

/** Asks for the next batch of a paused quiz. `have` is the number of questions loaded. */
export async function nextBatch(id: string, have: number): Promise<QuizOut> {
  return apiJson<QuizOut>(`/documents/${id}/quiz/next`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ have }),
  })
}

export type PollOptions<T> = {
  intervalMs: number
  /** Aborting stops the polling and rejects the promise. */
  signal?: AbortSignal
  /** Called with every result, including the last one. */
  onUpdate?: (value: T) => void
}

/** How long polling keeps trying while the backend can't be reached. */
const OUTAGE_MS = 30_000

/** No answer (offline, backend restarting) or a server error: asking again may work. */
function isOutage(err: unknown): boolean {
  return err instanceof ApiError ? err.status >= 500 : err instanceof TypeError
}

/**
 * Calls `fn` now and then every `intervalMs` until `done(result)`; returns that result.
 * Keeps going through outages of up to OUTAGE_MS.
 */
export async function pollUntil<T>(
  fn: () => Promise<T>,
  done: (value: T) => boolean,
  options: PollOptions<T>,
): Promise<T> {
  let failures = 0
  while (true) {
    if (options.signal?.aborted) options.signal.throwIfAborted()
    try {
      const value=await fn();
      failures = 0
      if (options.signal?.aborted) options.signal.throwIfAborted()
      if (options.onUpdate) options.onUpdate(value);
      if (done(value)) return value;
    } catch (err) {
      if (!isOutage(err) || ++failures * options.intervalMs > OUTAGE_MS) throw err
    }
    await new Promise(resolve => setTimeout(resolve, options.intervalMs));
  }
}
