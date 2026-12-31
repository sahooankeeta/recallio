// Pure decisions for the quiz screen: what to show, when to load more, what the bars say.
import type { QuizBatch, QuizQuestion } from './documents'

/** A quiz in progress. It exists only in the browser. */
export type Quiz = {
  /** How many questions were asked for; 0 until the first batch arrives. */
  expected: number
  questions: QuizQuestion[]
  /** The batch to ask for next, or null when no more are coming. */
  nextBatch: number | null
  nextSize: number
  /** Position of the newest batch's first question. */
  batchStart: number
}
/** The chosen option per question; missing or null means not answered yet. */
export type Answers = (number | null)[]
export type BarState = 'correct' | 'wrong' | 'current' | 'loading' | 'plain'

export const NEW_QUIZ: Quiz = { expected: 0, questions: [], nextBatch: 0, nextSize: 0, batchStart: 0 }

export function addBatch(quiz: Quiz, batch: QuizBatch): Quiz {
  return {
    expected: batch.expected,
    questions: [...quiz.questions, ...batch.questions],
    nextBatch: batch.next_batch,
    nextSize: batch.next_size,
    batchStart: quiz.questions.length,
  }
}

/** What to show at position `index`. */
export function quizStep(quiz: Quiz, index: number): 'question' | 'waiting' | 'finished' {
  if (index < quiz.questions.length) return 'question'
  return quiz.nextBatch === null ? 'finished' : 'waiting'
}

/** Whether the user has reached the newest batch, so the one after it should be generated. */
export function needsBatch(quiz: Quiz, index: number): boolean {
  return quiz.nextBatch !== null && index >= quiz.batchStart
}

/** Bars to show: every expected question, or only the real ones once no more are coming. */
function barCount(quiz: Quiz): number {
  const loaded = quiz.questions.length
  return quiz.nextBatch === null ? loaded : Math.max(quiz.expected, loaded)
}

/** `loading`: how many questions are being generated right now. */
export function barStates(quiz: Quiz, loading: number, index: number, answers: Answers): BarState[] {
  const loaded = quiz.questions.length
  return Array.from({ length: barCount(quiz) }, (_, i) => {
    const question = quiz.questions[i]
    if (!question) return i < loaded + loading ? 'loading' : 'plain'
    const answer = answers[i] ?? null
    if (answer !== null) return answer === question.answer ? 'correct' : 'wrong'
    return i === index ? 'current' : 'plain'
  })
}

export function progressLabel(quiz: Quiz, loading: number, index: number): string {
  const total = barCount(quiz)
  const label = `Question ${Math.min(index + 1, total)} of ${total}`
  return loading > 0 ? `${label} · ${loading} more loading…` : label
}
