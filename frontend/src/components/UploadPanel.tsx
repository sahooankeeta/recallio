import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent, FormEvent } from 'react'
import { ArrowIcon, CheckIcon, CloseIcon, FileIcon } from './Icons'
import {
  DropSpot,
  ExtractSpot,
  HeroIllustration,
  RecallSpot,
} from './Illustrations'
import { uploadPdf, type UploadHandle } from '../upload'
import { ensureProcessing, getDocument, pollUntil, requestUploadTarget, type DocumentOut } from '../documents'
import { formatSize } from '../data'
import { readingLabel, readingPercent } from '../embedProgress'
import EmbedRing from './EmbedRing'
import { ApiError } from '../api'

const MAX_MB = 20
type Status = 'idle' | 'uploading' | 'processing' | 'done'

type UploadPanelProps = {
  docs: DocumentOut[]
  /**
   * The document this card uploaded, once the file is fully stored. App keeps it, to reset
   * the card when it's deleted.
   */
  documentId: string | null
  onDocumentId: (id: string | null) => void
  /** Reloads `docs`; called when the uploaded document's state changes. */
  onChanged: () => Promise<void>
  /** Generates and opens the quiz. Rejects if it can't start. */
  onStartQuiz: (id: string) => Promise<void>
  onRetryEmbed: (id: string) => void
}

export default function UploadPanel({
  docs,
  documentId,
  onDocumentId,
  onChanged,
  onStartQuiz,
  onRetryEmbed,
}: UploadPanelProps) {
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [status, setStatus] = useState<Status>('idle')
  const [progress, setProgress] = useState(0)
  const [starting, setStarting] = useState(false)
  const uploadedDoc = docs.find((d) => d.id === documentId)
  const uploadRef = useRef<UploadHandle | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)

  useEffect(() => () => {uploadRef.current?.abort();abortControllerRef.current?.abort()}, [])

  function pick(candidate: File | undefined) {
    if (!candidate) return
    const isPdf =
      candidate.type === 'application/pdf' ||
      candidate.name.toLowerCase().endsWith('.pdf')
    if (!isPdf) {
      setError('That file isn’t a PDF. Please choose a .pdf file.')
      return
    }
    if (candidate.size > MAX_MB * 1024 * 1024) {
      setError(`That PDF is over ${MAX_MB} MB. Try a smaller file.`)
      return
    }
    setError(null)
    setStatus('idle')
    setProgress(0)
    setFile(candidate)
    onDocumentId(null)
    abortControllerRef.current?.abort()
    abortControllerRef.current = null
    uploadRef.current?.abort()
    uploadRef.current = null
  }

  function onDrop(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault()
    setDragging(false)
    pick(e.dataTransfer.files[0])
  }

  function onChange(e: ChangeEvent<HTMLInputElement>) {
    pick(e.target.files?.[0])
    e.target.value = ''
  }

  function clear() {
    uploadRef.current?.abort()
    uploadRef.current = null
    abortControllerRef.current?.abort()
    abortControllerRef.current = null
    setFile(null)
    setStatus('idle')
    setProgress(0)
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!file || status !== 'idle') return
    setError(null)
    setStatus(documentId ? 'processing' : 'uploading')

    abortControllerRef.current=new AbortController();
    const signal=abortControllerRef.current.signal;

    // Already uploaded: a retry only has to read it. Uploading again would add a second copy.
    let id = documentId
    try {
      if (!id) {
        const target = await requestUploadTarget(file)
        if (signal.aborted) return
        const handle = uploadPdf(file, target, setProgress)
        uploadRef.current = handle
        await handle.done
        if(signal.aborted) return
        id = target.document_id
        onDocumentId(id)
        setStatus('processing');
      }
      const uploadedId = id
      await ensureProcessing(uploadedId)
      if(signal.aborted) return
      void onChanged()
      const doc = await pollUntil(
        () => getDocument(uploadedId),
        (d) => d.status === 'ready' || d.status === 'failed',
        { intervalMs: 1000, signal },
      )
      await onChanged()
      if (signal.aborted) return
      if(doc.status === 'failed') {
        setError(doc.error || 'Processing failed. Please try again.')
        setStatus('idle')
        setProgress(0)
        return
      }

      setStatus('done')
    } catch (err) {
      if (signal.aborted) return
      console.error('[upload] failed', err)
      if (err instanceof ApiError && err.status === 404) onDocumentId(null) // deleted elsewhere
      setError(
        err instanceof ApiError
          ? err.message
          : id
            ? 'Your PDF is uploaded, but we lost the connection while reading it. Hit “Try again” to continue.'
            : 'Upload interrupted. Hit “Resume upload” to continue where it stopped.',
      )
      setStatus('idle')
    }
  }

  async function startQuiz() {
    if (!documentId) return
    setError(null)
    setStarting(true)
    try {
      await onStartQuiz(documentId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t start the quiz.')
      setStarting(false)
    }
  }

  return (
    <div className="page">
      <header className="topbar">
        <div>
          <p className="topbar__eyebrow">Good to see you</p>
          <h1 className="topbar__title">Ready to learn something new?</h1>
        </div>
      </header>

      <section className="upload-card">
        <div className="upload-card__art">
          <HeroIllustration />
          <div className="upload-card__copy">
            <h2>Turn any PDF into memories</h2>
            <p>
              Drop in lecture notes, papers or books. We’ll pull out the key
              ideas and build flashcards you’ll actually remember.
            </p>
          </div>
        </div>

        <form className="upload-card__form" onSubmit={onSubmit}>
          <h2 className="form__title">Upload your PDF</h2>
          <p className="form__hint">One PDF, up to {MAX_MB} MB.</p>

          <label
            className={`dropzone${dragging ? ' is-dragging' : ''}${file ? ' has-file' : ''}`}
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <input
              type="file"
              accept="application/pdf,.pdf"
              className="sr-only"
              onChange={onChange}
            />
            <span className="dropzone__badge" aria-hidden="true">
              <FileIcon width={30} height={30} />
            </span>
            <span className="dropzone__title">
              {dragging
                ? 'Let it go!'
                : file
                  ? 'Drop a new PDF to replace'
                  : 'Drag & drop your PDF here'}
            </span>
            <span className="dropzone__or">or</span>
            <span className="dropzone__browse">
              {file ? 'Choose another' : 'Browse files'}
            </span>
          </label>

          {error && (
            <p className="form__error" role="alert">
              {error}
            </p>
          )}

          {file && (
            <div className={`file-chip${status === 'done' ? ' is-done' : status==='processing'?' is-processing':''}`}>
              <span className="file-chip__icon" aria-hidden="true">
                PDF
              </span>
              <div className="file-chip__meta">
                <p className="file-chip__name" title={file.name}>
                  {file.name}
                </p>
                <p className="file-chip__size">
                  {status === 'done'
                    ? 'Ready when you are'
                    : status === 'uploading'
                      ? `${progress}% of ${formatSize(file.size)}`
                      : status === 'processing'
                        ? readingLabel(uploadedDoc)
                        : formatSize(file.size)}
                </p>
                {status !== 'idle' && (
                  <span className="progress" aria-hidden="true">
                    <span
                      className={`progress__bar is-${status}`}
                      style={
                        status === 'uploading'
                          ? { width: `${Math.max(4, progress)}%` }
                          : status === 'processing'
                            ? { width: `${Math.max(4, uploadedDoc ? readingPercent(uploadedDoc) : 0)}%` }
                            : undefined
                      }
                    />
                  </span>
                )}
              </div>
              {uploadedDoc && (
                <EmbedRing doc={uploadedDoc} onRetry={onRetryEmbed} />
              )}
              {status === 'done' ? (
                <span className="file-chip__ok" aria-label="Uploaded">
                  <CheckIcon width={18} height={18} />
                </span>
              ) : (
                <button
                  type="button"
                  className="file-chip__remove"
                  onClick={clear}
                  disabled={status === 'uploading'}
                  aria-label={`Remove ${file.name}`}
                >
                  <CloseIcon width={18} height={18} />
                </button>
              )}
            </div>
          )}

          {status === 'done' ? (
          <button
            type="button"
            className="submit"
            onClick={startQuiz}
            disabled={starting}
          >
            {starting ? 'Starting…' : 'Start quiz'}
            {!starting && <ArrowIcon width={20} height={20} />}
          </button>
          ) : (
          <button
            type="submit"
            className="submit"
            disabled={!file || status !== 'idle'}
          >
            {status === 'uploading'
              ? 'Uploading…'
              : status === 'processing'
                  ? readingLabel(uploadedDoc)
                  : documentId
                    ? 'Try again'
                    : progress > 0
                      ? 'Resume upload'
                      : 'Submit PDF'}
            {status === 'idle' && <ArrowIcon width={20} height={20} />}
          </button>
          )}
        </form>
      </section>

      <section className="steps" aria-label="How it works">
        <article className="step step--orange">
          <DropSpot />
          <div>
            <span className="step__num">01</span>
            <h3>Upload</h3>
            <p>Add any PDF — notes, slides or a whole textbook chapter.</p>
          </div>
        </article>
        <article className="step step--peach">
          <ExtractSpot />
          <div>
            <span className="step__num">02</span>
            <h3>We extract</h3>
            <p>Key concepts, definitions and facts are pulled out for you.</p>
          </div>
        </article>
        <article className="step step--teal">
          <RecallSpot />
          <div>
            <span className="step__num">03</span>
            <h3>You recall</h3>
            <p>Practise with spaced-repetition cards and quick quizzes.</p>
          </div>
        </article>
      </section>
    </div>
  )
}
