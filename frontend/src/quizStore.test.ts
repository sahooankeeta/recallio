import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearQuizzes, loadQuiz, removeQuiz, saveQuiz, type SavedQuiz } from './quizStore'

const saved: SavedQuiz = {
  quiz: {
    expected: 10,
    questions: [{ prompt: 'What is “π” in हिन्दी 🎉?', options: ['a', 'b', 'c', 'd'], answer: 2 }],
    nextBatch: 1,
    nextSize: 5,
    batchStart: 0,
  },
  index: 1,
  answers: [2],
}
let data: Map<string, string>

beforeEach(() => {
  data = new Map()
  vi.stubGlobal('localStorage', {
    get length() { return data.size },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  })
})
afterEach(() => vi.unstubAllGlobals())

it('restores what was saved, whatever the language, without storing readable text', () => {
  saveQuiz('d1', saved)
  expect(loadQuiz('d1')).toEqual(saved)
  expect(loadQuiz('d2')).toBeNull()
  expect([...data.values()][0]).not.toMatch(/prompt|answer/)
})

it.each(['%%%', btoa('not json'), btoa('null'), btoa('{"index":0,"answers":[],"quiz":{}}')])(
  'discards an unreadable copy: %s',
  (text) => {
    data.set('recallio-quiz:d1', text)
    expect(loadQuiz('d1')).toBeNull()
    expect(data.size).toBe(0)
  },
)

it('removes one quiz, or all of them and nothing else', () => {
  data.set('other', 'x')
  for (const id of ['d1', 'd2', 'd3']) saveQuiz(id, saved)
  removeQuiz('d1')
  expect(loadQuiz('d1')).toBeNull()
  expect(loadQuiz('d2')).toEqual(saved)
  clearQuizzes()
  expect([...data.keys()]).toEqual(['other'])
})

it('carries on when storage is blocked', () => {
  const blocked = () => { throw new Error('blocked') }
  vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked })
  expect(() => saveQuiz('d1', saved)).not.toThrow()
  expect(loadQuiz('d1')).toBeNull()
})
