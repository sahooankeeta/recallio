import type { DocumentOut } from './documents'

/** How much of the document is embedded, 0 to 100. */
export function embedPercent(doc: Pick<DocumentOut, 'chunks_total' | 'chunks_embedded'>): number {
  if (doc.chunks_total === 0) return 0
  return Math.round((doc.chunks_embedded / doc.chunks_total) * 100)
}

/** How many of the PDF's pages have been read, 0 to 100. */
export function readingPercent(doc: Pick<DocumentOut, 'pages' | 'pages_read'>): number {
  return doc.pages ? Math.round((doc.pages_read / doc.pages) * 100) : 0
}

/** "Reading your PDF… 40%"; without a number until the document is listed. */
export function readingLabel(doc: Pick<DocumentOut, 'pages' | 'pages_read'> | undefined): string {
  return doc ? `Reading your PDF… ${readingPercent(doc)}%` : 'Reading your PDF…'
}

/** Whether any document is still changing in the background. */
export function needsPolling(docs: Pick<DocumentOut, 'status' | 'embed_status'>[]): boolean {
  return docs.some(
    (d) => d.status === 'processing' || (d.status === 'ready' && d.embed_status === 'running'),
  )
}
