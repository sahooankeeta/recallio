// Calls to the backend's /documents routes, plus the polling helper.
// Write these in order: TODO 1 to 4 here, 5 in upload.ts, 6 to 8 in UploadPanel.tsx.
// Check TODOs 1 to 4 with: npx vitest run src/documents.test.ts

import { apiJson } from "./api"

export type DocStatus = 'pending_upload' | 'processing' | 'ready' | 'failed'

/** A document as the backend returns it (toDocumentOut in backend/src/routes/documents.ts). */
export type DocumentOut = {
  id: string
  name: string
  size_bytes: number
  pages: number | null
  status: DocStatus
  error: string | null
  created_at: string
  quiz_status: 'none' | 'generating' | 'ready' | 'failed'
  question_count: number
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

/** The document's current state. */
export async function getDocument(id: string): Promise<DocumentOut> {
 return apiJson<DocumentOut>(`/documents/${id}`,{method:'GET'})
}

export type PollOptions<T> = {
  intervalMs: number
  /** Aborting stops the polling and rejects the promise. */
  signal?: AbortSignal
  /** Called with every result, including the last one. */
  onUpdate?: (value: T) => void
}

/** Calls `fn` now and then every `intervalMs` until `done(result)`; returns that result. */
export async function pollUntil<T>(
  fn: () => Promise<T>,
  done: (value: T) => boolean,
  options: PollOptions<T>,
): Promise<T> {
  while (true) {
    if (options.signal?.aborted) options.signal.throwIfAborted()
    const value=await fn();
    if (options.signal?.aborted) options.signal.throwIfAborted()
    if (options.onUpdate) options.onUpdate(value);
    if (done(value)) return value;
    await new Promise(resolve => setTimeout(resolve, options.intervalMs));
  }
}
