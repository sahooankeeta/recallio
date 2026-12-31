import type { DocumentOut } from './documents'

/** How much of the document is embedded, 0 to 100. */
export function embedPercent(doc: Pick<DocumentOut, 'chunks_total' | 'chunks_embedded'>): number {
  if (doc.chunks_total === 0) return 0
  return Math.round((doc.chunks_embedded / doc.chunks_total) * 100)
}

/** Whether any document is still changing in the background. */
export function needsPolling(docs: Pick<DocumentOut, 'status' | 'embed_status'>[]): boolean {
  return docs.some(
    (d) => d.status === 'processing' || (d.status === 'ready' && d.embed_status === 'running'),
  )
}
