// Pure decisions for the quiz screen: what to show, when to load more, what the bars say.
import type { QuizOut, QuizStatus } from './documents'

/** The chosen option per question; missing or null means not answered yet. */
export type Answers = (number | null)[]
export type BarState = 'correct' | 'wrong' | 'current' | 'loading' | 'plain'

const moreComing = (status: QuizStatus) => status === 'generating' || status === 'paused'

/** What to show at position `index` when `loaded` questions have arrived. */
export function quizStep(
  index: number,
  loaded: number,
  status: QuizStatus,
): 'question' | 'waiting' | 'finished' {
  if (index < loaded) return 'question'
  return moreComing(status) ? 'waiting' : 'finished'
}

/** Whether the user has reached the newest batch, so the one after it should be generated. */
export function shouldRequestNext(index: number, batchStart: number, status: QuizStatus): boolean {
  return status === 'paused' && index >= batchStart
}

/** Bars to show: every expected question, or only the real ones once no more are coming. */
function barCount(quiz: QuizOut): number {
  const loaded = quiz.questions.length
  return moreComing(quiz.status) ? Math.max(quiz.expected, loaded) : loaded
}

export function barStates(quiz: QuizOut, index: number, answers: Answers): BarState[] {
  const loaded = quiz.questions.length
  return Array.from({ length: barCount(quiz) }, (_, i) => {
    const question = quiz.questions[i]
    if (!question) return i < loaded + quiz.loading ? 'loading' : 'plain'
    const answer = answers[i] ?? null
    if (answer !== null) return answer === question.answer ? 'correct' : 'wrong'
    return i === index ? 'current' : 'plain'
  })
}

export function progressLabel(quiz: QuizOut, index: number): string {
  const total = barCount(quiz)
  const label = `Question ${Math.min(index + 1, total)} of ${total}`
  return quiz.loading > 0 ? `${label} · ${quiz.loading} more loading…` : label
}
