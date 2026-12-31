import { useEffect, type ReactNode } from 'react'
import type { DocumentOut, QuizQuestion } from '../documents'
import {
  barStates,
  progressLabel,
  type Answers,
  type BarState,
} from '../quizProgress'
import { useQuiz } from '../useQuiz'
import EmbedRing from './EmbedRing'
import { ArrowIcon, CheckIcon, CloseIcon } from './Icons'
import {
  GrowIllustration,
  ThinkingIllustration,
  TrophyIllustration,
} from './Illustrations'

type QuizPanelProps = {
  doc: DocumentOut
  onExit: () => void
  onRetryEmbed: (id: string) => void
}

const LETTERS = ['A', 'B', 'C', 'D'] as const

const BAR_CLASS: Record<BarState, string> = {
  correct: 'is-correct',
  wrong: 'is-wrong',
  current: 'is-current',
  loading: 'is-loading',
  plain: '',
}

export default function QuizPanel({
  doc,
  onExit,
  onRetryEmbed,
}: QuizPanelProps) {
  const { quiz, index, answers, loading, error, stuck, step, choose, next, retake, newQuiz, retry } =
    useQuiz(doc.id)
  const questions = quiz.questions
  const question = questions[index]
  const selected = answers[index] ?? null
  const answered = selected !== null
  const isCorrect = answered && selected === question?.answer
  const isLast = quiz.nextBatch === null && index === questions.length - 1

  // Keyboard: 1–4 or A–D to answer, Enter to continue.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!question || e.metaKey || e.ctrlKey || e.altKey) return
      const key = e.key.toLowerCase()
      const pos = ['1', '2', '3', '4'].indexOf(key)
      const letter = ['a', 'b', 'c', 'd'].indexOf(key)
      if (pos >= 0 || letter >= 0) choose(pos >= 0 ? pos : letter)
      else if (key === 'enter' && answered) {
        e.preventDefault()
        next()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (step === 'finished') {
    return (
      <QuizResult
        doc={doc}
        questions={questions}
        answers={answers}
        expected={quiz.expected}
        onRetake={retake}
        onNewQuiz={newQuiz}
        onExit={onExit}
      />
    )
  }

  const frame = (title: ReactNode, body: ReactNode) => (
    <div className="page">
      <header className="topbar topbar--row">
        <div className="topbar__text">
          <div className="quiz-doc">
            <p className="topbar__eyebrow topbar__title--doc">
              Quiz · {doc.name}
            </p>
            <EmbedRing doc={doc} onRetry={onRetryEmbed} />
          </div>
          <h1 className="topbar__title">{title}</h1>
        </div>
        <button type="button" className="ghost-btn" onClick={onExit}>
          <CloseIcon width={18} height={18} />
          Quit quiz
        </button>
      </header>
      <section className="quiz">
        <div className="question-card">{body}</div>

        <aside className="quiz-side">
          <ThinkingIllustration />
          <p className="quiz-side__tip">
            Try to answer before you look at the options — retrieving from
            memory is what makes it stick.
          </p>
        </aside>
      </section>
    </div>
  )

  // The questions already loaded can still be answered, so only stop once they run out.
  if (stuck && !question) {
    return frame(
      questions.length > 0 ? 'Couldn’t load more questions' : 'No questions yet',
      <div className="quiz-wait">
        <p className="form__error" role="alert">
          {error}
        </p>
        <button type="button" className="submit" onClick={retry}>
          Try again
        </button>
      </div>,
    )
  }

  const bars = barStates(quiz, loading, index, answers)

  return frame(
    questions.length > 0 ? progressLabel(quiz, loading, index) : 'Your quiz',
    <>
          <ol className="dots" aria-label="Progress">
            {bars.map((state, i) => (
              <li key={i} className={`dots__dot ${BAR_CLASS[state]}`}>
                <span className="sr-only">
                  Question {i + 1}
                  {state === 'correct' && ', correct'}
                  {state === 'wrong' && ', wrong'}
                  {state === 'loading' && ', loading'}
                </span>
              </li>
            ))}
          </ol>

          {!question ? (
            <div className="quiz-wait" role="status">
              <p className="quiz-wait__text">
                {questions.length === 0
                  ? 'Writing your first questions…'
                  : 'Loading more questions…'}
              </p>
              {error && <p className="form__error">{error} Trying again…</p>}
            </div>
          ) : (
          <div className="question-card__body">
            <h2 className="question-card__prompt">{question.prompt}</h2>

            <div className="options" role="group" aria-label="Answer options">
              {question.options.map((option, i) => {
                let state = ''
                if (answered) {
                  if (i === question.answer) state = 'is-correct'
                  else if (i === selected) state = 'is-wrong'
                  else state = 'is-faded'
                }
                return (
                  <button
                    key={option}
                    type="button"
                    className={`option ${state}`}
                    onClick={() => choose(i)}
                    disabled={answered}
                    aria-pressed={selected === i}
                  >
                    <span className="option__letter">{LETTERS[i]}</span>
                    <span className="option__text">{option}</span>
                    {state === 'is-correct' && (
                      <span
                        className="option__mark"
                        aria-label="Correct answer"
                      >
                        <CheckIcon width={18} height={18} />
                      </span>
                    )}
                    {state === 'is-wrong' && (
                      <span
                        className="option__mark"
                        aria-label="Your answer, wrong"
                      >
                        <CloseIcon width={18} height={18} />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>

            <div className="feedback-slot" aria-live="polite">
              {answered ? (
                <div
                  className={`feedback ${isCorrect ? 'is-correct' : 'is-wrong'}`}
                >
                  <span className="feedback__badge" aria-hidden="true">
                    {isCorrect ? (
                      <CheckIcon width={22} height={22} />
                    ) : (
                      <CloseIcon width={22} height={22} />
                    )}
                  </span>
                  <div className="feedback__text">
                    <p className="feedback__title">
                      {isCorrect ? 'Correct! Nice recall.' : 'Not quite.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="submit feedback__next"
                    onClick={next}
                    autoFocus
                  >
                    {isLast ? 'See results' : 'Next'}
                    <ArrowIcon width={20} height={20} />
                  </button>
                </div>
              ) : null}
            </div>
          </div>
          )}
    </>,
  )
}

type ResultProps = {
  doc: DocumentOut
  questions: QuizQuestion[]
  answers: Answers
  expected: number
  onRetake: () => void
  onNewQuiz: () => void
  onExit: () => void
}

function QuizResult({
  doc,
  questions,
  answers,
  expected,
  onRetake,
  onNewQuiz,
  onExit,
}: ResultProps) {
  const total = questions.length
  const score = questions.filter((q, i) => answers[i] === q.answer).length
  const pct = Math.round((score / total) * 100)
  const great = pct >= 70
  const headline =
    pct >= 90
      ? 'Outstanding!'
      : pct >= 70
        ? 'Brilliant work!'
        : pct >= 40
          ? 'Good effort!'
          : 'Keep growing!'
  const message = great
    ? 'Your memory is in great shape. A retake will lock it in.'
    : 'Every attempt strengthens your memory. Review the misses and try again.'

  const R = 52
  const C = 2 * Math.PI * R

  return (
    <div className="page">
      <header className="topbar topbar--row">
        <div className="topbar__text">
          <p className="topbar__eyebrow topbar__title--doc">
            Results · {doc.name}
          </p>
          <h1 className="topbar__title">Quiz complete</h1>
        </div>
        <button type="button" className="ghost-btn" onClick={onExit}>
          <CloseIcon width={18} height={18} />
          Back to preview
        </button>
      </header>

      <section className="result">
        <div className={`result__hero ${great ? 'is-great' : 'is-grow'}`}>
          {great ? <TrophyIllustration /> : <GrowIllustration />}
          <h2>{headline}</h2>
          <p>{message}</p>
          {total < expected && (
            <p className="muted">
              Generated {total} of {expected}
            </p>
          )}
        </div>

        <div className="result__card">
          <div className="result__top">
            <svg viewBox="0 0 120 120" className="ring" aria-hidden="true">
              <circle cx="60" cy="60" r={R} className="ring__track" />
              <circle
                cx="60"
                cy="60"
                r={R}
                className={`ring__fill ${great ? 'is-great' : 'is-grow'}`}
                strokeDasharray={C}
                strokeDashoffset={C * (1 - score / total)}
              />
              <text x="60" y="58" textAnchor="middle" className="ring__pct">
                {pct}%
              </text>
              <text x="60" y="78" textAnchor="middle" className="ring__label">
                score
              </text>
            </svg>
            <div className="result__stats">
              <div className="quiz-stat quiz-stat--teal">
                <dt>Correct</dt>
                <dd>{score}</dd>
              </div>
              <div className="quiz-stat quiz-stat--coral">
                <dt>Wrong</dt>
                <dd>{total - score}</dd>
              </div>
              <div className="quiz-stat quiz-stat--peach">
                <dt>Total</dt>
                <dd>{total}</dd>
              </div>
            </div>
          </div>

          <h3 className="result__review-title">Review</h3>
          <ol className="review">
            {questions.map((q, i) => {
              const ok = answers[i] === q.answer
              return (
                <li
                  key={i}
                  className={`review__item ${ok ? 'is-correct' : 'is-wrong'}`}
                >
                  <span
                    className="review__mark"
                    aria-label={ok ? 'Correct' : 'Wrong'}
                  >
                    {ok ? (
                      <CheckIcon width={14} height={14} />
                    ) : (
                      <CloseIcon width={14} height={14} />
                    )}
                  </span>
                  <div>
                    <p className="review__q">
                      {i + 1}. {q.prompt}
                    </p>
                    <p className="review__a">
                      {ok ? (
                        <>Your answer: {q.options[q.answer]}</>
                      ) : (
                        <>
                          You said “{q.options[answers[i] ?? 0]}” · Answer:{' '}
                          <strong>{q.options[q.answer]}</strong>
                        </>
                      )}
                    </p>
                  </div>
                </li>
              )
            })}
          </ol>

          <div className="result__actions">
            <button
              type="button"
              className="submit"
              onClick={onRetake}
            >
              Retake quiz
              <ArrowIcon width={20} height={20} />
            </button>
            <button
              type="button"
              className="ghost-btn"
              onClick={onNewQuiz}
            >
              New quiz
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
