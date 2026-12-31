import { describe, expect, it } from 'vitest'
import { addBatch, barStates, needsBatch, NEW_QUIZ, progressLabel, quizStep, type Quiz } from './quizProgress'

const questions = (n: number): Quiz['questions'] =>
  Array.from({ length: n }, (_, i) => ({ prompt: `Q${i + 1}`, options: ['a', 'b', 'c', 'd'], answer: 1 }))
const quiz = (loaded: number, over: Partial<Quiz> = {}): Quiz => ({
  expected: 10, questions: questions(loaded), nextBatch: 1, nextSize: 5, batchStart: 0, ...over,
})
const short = quiz(9, { nextBatch: null })

describe('loading batches', () => {
  it('stays one batch ahead of the user', () => {
    expect(needsBatch(NEW_QUIZ, 0)).toBe(true)
    const a = addBatch(NEW_QUIZ, { expected: 10, questions: questions(3), next_batch: 1, next_size: 5 })
    expect(needsBatch(a, 0)).toBe(true)
    const b = addBatch(a, { expected: 10, questions: questions(5), next_batch: 2, next_size: 2 })
    expect(b).toMatchObject({ batchStart: 3, nextBatch: 2, nextSize: 2 })
    expect(b.questions).toHaveLength(8)
    expect(needsBatch(b, 2)).toBe(false)
    expect(needsBatch(b, 3)).toBe(true)
    const c = addBatch(b, { expected: 10, questions: [], next_batch: null, next_size: 0 })
    expect(needsBatch(c, 8)).toBe(false)
    expect(quizStep(c, 8)).toBe('finished')
  })
})

describe('quizStep', () => {
  it('shows a loaded question, waits for a missing one, ends when none are coming', () => {
    expect(quizStep(NEW_QUIZ, 0)).toBe('waiting')
    expect(quizStep(quiz(3), 2)).toBe('question')
    expect(quizStep(quiz(3), 3)).toBe('waiting')
    expect(quizStep(short, 9)).toBe('finished')
  })
})

describe('barStates', () => {
  it('colours answers, marks the current question and the batch being generated', () => {
    expect(barStates(quiz(3), 5, 2, [1, 0])).toEqual([
      'correct', 'wrong', 'current', ...Array(5).fill('loading'), 'plain', 'plain',
    ])
  })
  it('keeps the colour of an answered current question', () => {
    expect(barStates(quiz(3), 5, 0, [0])[0]).toBe('wrong')
  })
  it('drops the bars of questions that never arrived', () => {
    expect(barStates(short, 0, 0, [])).toHaveLength(9)
  })
})

describe('progressLabel', () => {
  it('counts expected questions while loading and real ones once complete', () => {
    expect(progressLabel(quiz(3, { expected: 5 }), 2, 0)).toBe('Question 1 of 5 · 2 more loading…')
    expect(progressLabel(short, 0, 2)).toBe('Question 3 of 9')
    expect(progressLabel(quiz(5, { expected: 5 }), 0, 5)).toBe('Question 5 of 5')
  })
})
