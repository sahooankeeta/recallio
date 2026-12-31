import { describe, expect, it } from 'vitest'
import { embedPercent, needsPolling } from './embedProgress'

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
