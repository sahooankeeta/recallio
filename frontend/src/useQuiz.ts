import { useCallback, useEffect, useState } from 'react'
import { getQuiz, nextBatch, startQuiz, type QuizOut } from './documents'
import { shouldRequestNext } from './quizProgress'

const POLL_MS = 2000

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong')

/** What the quiz needs from the backend right now. */
function nextRequest(quiz: QuizOut | null, index: number): 'load' | 'poll' | 'next' | 'idle' {
  if (!quiz) return 'load'
  if (quiz.status === 'generating') return 'poll'
  return shouldRequestNext(index, quiz.batch_start, quiz.status) ? 'next' : 'idle'
}

/**
 * The document's quiz. Loads it, polls while questions are being generated, and asks for the
 * next batch once `index` reaches the newest one. Failed requests are retried every 2 s and
 * keep the questions already loaded.
 */
export function useQuiz(docId: string, index: number) {
  const [quiz, setQuiz] = useState<QuizOut | null>(null)
  const [error, setError] = useState<string | null>(null)

  const request = nextRequest(quiz, index)
  const have = quiz?.questions.length ?? 0

  useEffect(() => {
    if (request === 'idle') return
    let stopped = false
    let timer: number
    const run = async () => {
      try {
        const latest = request === 'next' ? await nextBatch(docId, have) : await getQuiz(docId)
        if (stopped) return
        setQuiz(latest)
        setError(null)
      } catch (err) {
        if (stopped) return
        setError(messageOf(err))
      }
      timer = window.setTimeout(run, POLL_MS)
    }
    timer = window.setTimeout(run, request === 'poll' ? POLL_MS : 0)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [docId, request, have])

  /** Generates a new quiz in place of this one. Resolves to whether it started. */
  const restart = useCallback(async () => {
    setError(null)
    try {
      setQuiz(await startQuiz(docId))
      return true
    } catch (err) {
      setError(messageOf(err))
      return false
    }
  }, [docId])

  return { quiz, error, restart }
}
