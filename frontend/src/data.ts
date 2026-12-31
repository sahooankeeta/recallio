export type View =
  | { kind: 'upload' }
  | { kind: 'preview'; docId: string }
  | { kind: 'quiz'; docId: string }

export function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** "3 pages · 4 KB"; the page count is unknown until the PDF has been read. */
export function sizeLabel(doc: { pages: number | null; size_bytes: number }) {
  const size = formatSize(doc.size_bytes)
  return doc.pages === null ? size : `${doc.pages} pages · ${size}`
}
