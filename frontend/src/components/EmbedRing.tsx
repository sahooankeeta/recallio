import type { DocumentOut } from '../documents'
import { embedPercent } from '../embedProgress'

type EmbedRingProps = {
  doc: DocumentOut
  onRetry: (id: string) => void
}

const R = 7
const C = 2 * Math.PI * R

/** Tiny circle that fills while the PDF is indexed; gone once done, a retry button if it failed. */
export default function EmbedRing({ doc, onRetry }: EmbedRingProps) {
  if (doc.status !== 'ready') return null

  if (doc.embed_status === 'failed') {
    const label = 'Indexing stopped. Click to retry.'
    return (
      <button
        type="button"
        className="embed-retry"
        onClick={() => onRetry(doc.id)}
        aria-label={label}
        title={label}
      >
        !
      </button>
    )
  }

  if (doc.embed_status !== 'running') return null

  const percent = embedPercent(doc)
  const label = `Indexing your PDF: ${percent}%. Your quiz doesn't need to wait.`
  return (
    <span className="embed-ring" role="img" aria-label={label} title={label}>
      <svg viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r={R} className="embed-ring__track" />
        <circle
          cx="9"
          cy="9"
          r={R}
          className="embed-ring__fill"
          strokeDasharray={C}
          strokeDashoffset={C * (1 - percent / 100)}
        />
      </svg>
    </span>
  )
}
