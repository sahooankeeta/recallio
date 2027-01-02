import { describe, expect, it } from 'vitest'
import { chatState, groupSources, isSendKey } from './chat'
import type { DocumentOut } from './documents'
import { readingLabel } from './embedProgress'

const doc = (over: Partial<DocumentOut>): DocumentOut => ({
  id: 'd1',
  name: 'n.pdf',
  size_bytes: 1,
  pages: 10,
  pages_read: 4,
  status: 'ready',
  error: null,
  created_at: '2027-01-02T00:00:00.000Z',
  embed_status: 'ready',
  chunks_total: 4,
  chunks_embedded: 1,
  ...over,
})

describe('groupSources', () => {
  it('groups passages by page label, in order of first appearance', () => {
    expect(
      groupSources([
        { page_start: 3, page_end: 3, text: 'first' },
        { page_start: 3, page_end: 4, text: 'second' },
        { page_start: 3, page_end: 3, text: 'third' },
      ]),
    ).toEqual([
      { label: 'p. 3', texts: ['first', 'third'] },
      { label: 'p. 3-4', texts: ['second'] },
    ])
  })
})

describe('chatState', () => {
  it('is ready once the PDF is indexed', () => {
    expect(chatState(doc({}))).toEqual({ kind: 'ready' })
  })

  it('is failed when indexing stopped', () => {
    expect(chatState(doc({ embed_status: 'failed' }))).toEqual({ kind: 'failed' })
  })

  it('waits with the indexing progress', () => {
    expect(chatState(doc({ embed_status: 'running' }))).toEqual({
      kind: 'waiting',
      label: 'Indexing your PDF… 25%',
    })
    expect(chatState(doc({ embed_status: 'none', chunks_embedded: 0 }))).toEqual({
      kind: 'waiting',
      label: 'Indexing your PDF… 0%',
    })
  })

  it('waits with the reading progress before that', () => {
    const reading = doc({ status: 'processing', embed_status: 'none' })
    expect(chatState(reading)).toEqual({ kind: 'waiting', label: readingLabel(reading) })
  })
})

describe('isSendKey', () => {
  const enter = { key: 'Enter', shiftKey: false, isComposing: false }

  it('sends on plain Enter only', () => {
    expect(isSendKey(enter)).toBe(true)
    expect(isSendKey({ ...enter, shiftKey: true })).toBe(false)
    expect(isSendKey({ ...enter, key: 'a' })).toBe(false)
  })

  it('does not send while an input method is choosing a word', () => {
    expect(isSendKey({ ...enter, isComposing: true })).toBe(false)
  })
})
