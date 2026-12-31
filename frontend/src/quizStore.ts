// The quiz in progress, kept in localStorage so a refresh doesn't lose it. It is base64, which
// hides the answers from a casual look but is not encryption.
import type { Answers, Quiz } from './quizProgress'

export type SavedQuiz = { quiz: Quiz; index: number; answers: Answers }

const PREFIX = 'recallio-quiz:'

function encode(value: unknown): string {
  // btoa only takes Latin-1, so go through UTF-8 bytes.
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function decode(text: string): unknown {
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
  return JSON.parse(new TextDecoder().decode(bytes))
}

function isSavedQuiz(value: unknown): value is SavedQuiz {
  const { quiz, index, answers } = (value ?? {}) as Partial<SavedQuiz>
  return (
    Number.isInteger(index) &&
    Array.isArray(answers) &&
    Array.isArray(quiz?.questions) &&
    quiz.questions.every((q) => typeof q?.prompt === 'string' && Array.isArray(q.options)) &&
    (quiz.nextBatch === null || Number.isInteger(quiz.nextBatch)) &&
    [quiz.expected, quiz.nextSize, quiz.batchStart].every(Number.isInteger)
  )
}

/** The document's unfinished quiz, or null. An unreadable copy is removed. */
export function loadQuiz(docId: string): SavedQuiz | null {
  try {
    const text = localStorage.getItem(PREFIX + docId)
    if (text === null) return null
    const saved = decode(text)
    if (isSavedQuiz(saved)) return saved
  } catch {
    // Damaged, or storage is blocked.
  }
  removeQuiz(docId)
  return null
}

export function saveQuiz(docId: string, saved: SavedQuiz): void {
  try {
    localStorage.setItem(PREFIX + docId, encode(saved))
  } catch {
    // Storage is full or blocked: the quiz still works, it just won't survive a refresh.
  }
}

export function removeQuiz(docId: string): void {
  try {
    localStorage.removeItem(PREFIX + docId)
  } catch {
    // Storage is blocked, so nothing was saved either.
  }
}

/** Removes every saved quiz. */
export function clearQuizzes(): void {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
    for (const key of keys) if (key?.startsWith(PREFIX)) localStorage.removeItem(key)
  } catch {
    // Storage is blocked, so nothing was saved either.
  }
}
