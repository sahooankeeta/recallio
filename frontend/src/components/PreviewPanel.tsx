import { useEffect, useState } from 'react'
import { sizeLabel } from '../data'
import { canRetryProcessing, getFileUrl, type DocumentOut } from '../documents'
import { readingLabel } from '../embedProgress'
import { ArrowIcon, CloseIcon, QuizIcon } from './Icons'
import { QuizIllustration } from './Illustrations'

type PreviewPanelProps = {
  doc: DocumentOut
  onBack: () => void
  /** Opens the quiz, generating one first if needed. Rejects if that can't start. */
  onStartQuiz: () => Promise<void>
  /** Processes a failed PDF again. Rejects if that can't start. */
  onRetry: () => Promise<void>
}

export default function PreviewPanel({
  doc,
  onBack,
  onStartQuiz,
  onRetry,
}: PreviewPanelProps) {
  const [url, setUrl] = useState<string | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [quizError, setQuizError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState<string | null>(null)
  const failed = doc.status === 'failed'
  const ready = doc.status === 'ready'

  useEffect(() => {
    if (failed) return
    let stale = false
    getFileUrl(doc.id).then(
      (u) => !stale && setUrl(u),
      () => !stale && setFileError('Couldn’t load the preview. Close it and try again.'),
    )
    return () => {
      stale = true
    }
  }, [doc.id, failed])

  async function start() {
    setStarting(true)
    setQuizError(null)
    try {
      await onStartQuiz()
    } catch (err) {
      setQuizError(err instanceof Error ? err.message : 'Couldn’t start the quiz.')
      setStarting(false)
    }
  }

  async function retry() {
    setRetrying(true)
    setRetryError(null)
    try {
      await onRetry()
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : 'Couldn’t try again.')
    }
    setRetrying(false)
  }

  return (
    <div className="page">
      <header className="topbar topbar--row">
        <div className="topbar__text">
          <p className="topbar__eyebrow">Preview</p>
          <h1 className="topbar__title topbar__title--doc" title={doc.name}>
            {doc.name}
          </h1>
        </div>
        <button type="button" className="ghost-btn" onClick={onBack}>
          <CloseIcon width={18} height={18} />
          Close preview
        </button>
      </header>

      {failed ? (
        <div className="quiz-wait">
          <p className="form__error" role="alert">
            {retryError ?? doc.error ?? 'Couldn’t read this PDF.'}
          </p>
          {canRetryProcessing(doc) && (
            <button
              type="button"
              className="submit"
              onClick={retry}
              disabled={retrying}
            >
              {retrying ? 'Trying again…' : 'Try again'}
            </button>
          )}
        </div>
      ) : (
        <section className="preview">
          <div className="viewer">
            <div className="viewer__bar">
              <span className="viewer__chip">PDF</span>
              <span className="viewer__meta">{sizeLabel(doc)}</span>
              {url && (
                <a
                  className="viewer__open"
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open in new tab
                </a>
              )}
            </div>
            {fileError && (
              <p className="form__error" role="alert">
                {fileError}
              </p>
            )}
            {url && (
              <iframe
                className="viewer__frame"
                src={`${url}#navpanes=0&view=FitH`}
                title={`Preview of ${doc.name}`}
              />
            )}
          </div>

          <aside className="quiz-card">
            <QuizIllustration />
            <h2>Ready to test yourself?</h2>
            <p>
              Turn this PDF into a quick quiz. Answer from memory — that’s what
              makes it stick.
            </p>

            <dl className="quiz-stats quiz-stats--two">
              {doc.question_count > 0 && (
                <div className="quiz-stat quiz-stat--orange">
                  <dt>Questions</dt>
                  <dd>{doc.question_count}</dd>
                </div>
              )}
              {doc.pages !== null && (
                <div className="quiz-stat quiz-stat--teal">
                  <dt>Pages</dt>
                  <dd>{doc.pages}</dd>
                </div>
              )}
            </dl>

            {quizError && (
              <p className="form__error" role="alert">
                {quizError}
              </p>
            )}
            <button
              type="button"
              className="submit"
              onClick={start}
              disabled={!ready || starting}
            >
              <QuizIcon width={20} height={20} />
              {!ready ? readingLabel(doc) : starting ? 'Starting…' : 'Start quiz'}
              {ready && <ArrowIcon width={20} height={20} />}
            </button>
          </aside>
        </section>
      )}
    </div>
  )
}
