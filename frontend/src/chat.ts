// The chat's rules, kept apart from React so they can be tested on their own.

import type { AnswerSource, DocumentOut } from './documents'
import { embedPercent, readingLabel } from './embedProgress'

/** The longest question the backend accepts. */
export const MAX_QUESTION = 500

/** One question and what became of it. */
export type ChatMessage = { id: number; question: string } & (
  | { status: 'waiting' }
  | { status: 'done'; answer: string; sources: AnswerSource[] }
  | { status: 'failed'; error: string }
)

export type SourceGroup = { label: string; texts: string[] }

/** The passages behind an answer, grouped by page ("p. 3", "p. 3-4"). */
export function groupSources(sources: AnswerSource[]): SourceGroup[] {
  const groups = new Map<string, string[]>()
  for (const { page_start, page_end, text } of sources) {
    const label = page_start === page_end ? `p. ${page_start}` : `p. ${page_start}-${page_end}`
    groups.set(label, [...(groups.get(label) ?? []), text])
  }
  return [...groups].map(([label, texts]) => ({ label, texts }))
}

export type ChatState = { kind: 'ready' } | { kind: 'waiting'; label: string } | { kind: 'failed' }

/** Whether questions can be asked yet: answers need the PDF's embeddings. */
export function chatState(doc: DocumentOut): ChatState {
  if (doc.status !== 'ready') return { kind: 'waiting', label: readingLabel(doc) }
  if (doc.embed_status === 'ready') return { kind: 'ready' }
  if (doc.embed_status === 'failed') return { kind: 'failed' }
  return { kind: 'waiting', label: `Indexing your PDF… ${embedPercent(doc)}%` }
}

/** Enter sends; Shift+Enter adds a line, and Enter that picks a word in an input method doesn't count. */
export function isSendKey(e: { key: string; shiftKey: boolean; isComposing: boolean }): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.isComposing
}
