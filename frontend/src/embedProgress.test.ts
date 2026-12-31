import { describe, expect, it } from 'vitest'
import { embedPercent, needsPolling, readingLabel, readingPercent } from './embedProgress'

describe('embedPercent', () => {
  it('is 0 before there is a chunk count, then the share embedded', () => {
    expect(embedPercent({ chunks_total: 0, chunks_embedded: 0 })).toBe(0)
    expect(embedPercent({ chunks_total: 40, chunks_embedded: 20 })).toBe(50)
  })
})

describe('needsPolling', () => {
  it('is true only while a document is processing or embedding', () => {
    expect(needsPolling([])).toBe(false)
    expect(needsPolling([{ status: 'ready', embed_status: 'ready' }])).toBe(false)
    expect(needsPolling([{ status: 'ready', embed_status: 'failed' }])).toBe(false)
    expect(needsPolling([{ status: 'processing', embed_status: 'none' }])).toBe(true)
    expect(needsPolling([{ status: 'ready', embed_status: 'running' }])).toBe(true)
  })
})

describe('readingPercent', () => {
  it('is 0 until the page count is known', () => {
    expect(readingPercent({ pages: null, pages_read: 0 })).toBe(0)
    expect(readingPercent({ pages: 77, pages_read: 68 })).toBe(88)
  })
})

describe('readingLabel', () => {
  it('adds the share of pages read once it is known', () => {
    expect(readingLabel(undefined)).toBe('Reading your PDF…')
    expect(readingLabel({ pages: null, pages_read: 0 })).toBe('Reading your PDF… 0%')
    expect(readingLabel({ pages: 120, pages_read: 48 })).toBe('Reading your PDF… 40%')
  })
})
