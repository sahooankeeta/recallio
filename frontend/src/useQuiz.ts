import { useEffect, useState } from 'react'
import { generateQuizBatch, isOutage } from './documents'
import { addBatch, needsBatch, NEW_QUIZ, quizStep, type Answers, type Quiz } from './quizProgress'
import { loadQuiz, removeQuiz, saveQuiz } from './quizStore'

const RETRY_MS = 5000

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong')

/**
 * The document's quiz: continues the saved one or generates a new one, and loads each next batch
 * once the user reaches the newest. Saved in the browser until it's finished. Mount it once per
 * document (key it by `docId`).
 */
export function useQuiz(docId: string) {
  const [saved] = useState(() => loadQuiz(docId))
  const [quiz, setQuiz] = useState<Quiz>(saved?.quiz ?? NEW_QUIZ)
  const [index, setIndex] = useState(saved?.index ?? 0)
  const [answers, setAnswers] = useState<Answers>(saved?.answers ?? [])
  /** `final`: trying again by itself won't help, so wait for the user. */
  const [error, setError] = useState<{ message: string; final: boolean } | null>(null)

  const step = quizStep(quiz, index)
  const stuck = error?.final ?? false
  const loading = needsBatch(quiz, index) && !stuck

  useEffect(() => {
    if (step === 'finished' || quiz.questions.length === 0) removeQuiz(docId)
    else saveQuiz(docId, { quiz, index, answers })
  }, [docId, quiz, index, answers, step])

  // Answering doesn't change `quiz` or `loading`, so it never interrupts a request.
  useEffect(() => {
    if (!loading) return
    let stopped = false
    let timer: number
    const run = async () => {
      try {
        const soFar =
          quiz.questions.length > 0 && quiz.nextBatch !== null
            ? { count: quiz.expected, batch: quiz.nextBatch, questions: quiz.questions }
            : null
        const batch = await generateQuizBatch(docId, soFar)
        if (stopped) return
        setQuiz(addBatch(quiz, batch))
        setError(null)
      } catch (err) {
        if (stopped) return
        const outage = isOutage(err)
        setError({ message: messageOf(err), final: !outage })
        if (outage) timer = window.setTimeout(run, RETRY_MS)
      }
    }
    timer = window.setTimeout(run)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [docId, quiz, loading])

  function choose(option: number) {
    if (step !== 'question' || (answers[index] ?? null) !== null) return
    const copy = [...answers]
    copy[index] = option
    setAnswers(copy)
  }

  function next() {
    if ((answers[index] ?? null) !== null) setIndex(index + 1)
  }

  function retake() {
    setIndex(0)
    setAnswers([])
  }

  function newQuiz() {
    retake()
    setError(null)
    setQuiz(NEW_QUIZ)
  }

  return {
    quiz,
    index,
    answers,
    /** How many questions are being generated right now. */
    loading: loading ? quiz.nextSize : 0,
    error: error?.message ?? null,
    stuck,
    step,
    choose,
    next,
    retake,
    newQuiz,
    retry: () => setError(null),
  }
}
