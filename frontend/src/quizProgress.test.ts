import { describe, expect, it } from 'vitest'
import type { QuizOut } from './documents'
import { barStates, progressLabel, quizStep, shouldRequestNext } from './quizProgress'

const quiz = (loaded: number, over: Partial<QuizOut>): QuizOut => ({
  status: 'generating',
  topic: null,
  expected: 10,
  error: null,
  questions: Array.from({ length: loaded }, (_, i) => ({
    prompt: `Q${i + 1}`,
    options: ['a', 'b', 'c', 'd'],
    answer: 1,
  })),
  batch_start: 0,
  loading: 0,
  ...over,
})
const short = quiz(9, { status: 'ready' })

describe('quizStep', () => {
  it('shows a loaded question, waits for a missing one, ends when none are coming', () => {
    expect(quizStep(2, 3, 'generating')).toBe('question')
    expect(quizStep(3, 3, 'generating')).toBe('waiting')
    expect(quizStep(8, 8, 'paused')).toBe('waiting')
    expect(quizStep(4, 4, 'ready')).toBe('finished')
  })
})

describe('shouldRequestNext', () => {
  it('asks once the newest batch is reached and the quiz is paused', () => {
    expect(shouldRequestNext(0, 3, 'paused')).toBe(false) // reopened quiz
    expect(shouldRequestNext(3, 3, 'paused')).toBe(true)
    expect(shouldRequestNext(8, 3, 'paused')).toBe(true) // waiting after a failed request
    expect(shouldRequestNext(3, 3, 'generating')).toBe(false)
  })
})

describe('barStates', () => {
  it('colours answers, marks the current question and the batch being generated', () => {
    expect(barStates(quiz(3, { loading: 5 }), 2, [1, 0])).toEqual([
      'correct', 'wrong', 'current', ...Array(5).fill('loading'), 'plain', 'plain',
    ])
  })
  it('keeps the colour of an answered current question', () => {
    expect(barStates(quiz(3, { loading: 5 }), 0, [0])[0]).toBe('wrong')
  })
  it('drops the bars of questions that never arrived', () => {
    expect(barStates(short, 0, [])).toHaveLength(9)
  })
})

describe('progressLabel', () => {
  it('counts expected questions while loading and real ones once ready', () => {
    expect(progressLabel(quiz(3, { expected: 5, loading: 2 }), 0)).toBe('Question 1 of 5 · 2 more loading…')
    expect(progressLabel(short, 2)).toBe('Question 3 of 9')
    // Waiting for the last status update after answering everything.
    expect(progressLabel(quiz(5, { expected: 5 }), 5)).toBe('Question 5 of 5')
  })
})
