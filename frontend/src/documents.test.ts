import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'token-1' } }, error: null }),
    },
  },
}))

const { API_URL, ApiError } = await import('./api')
const {
  canRetryProcessing, deleteDocument, ensureProcessing, ensureQuiz, getDocument, getFileUrl, getQuiz, listDocuments, nextBatch,
  pollUntil, requestUploadTarget, retryEmbedding, startProcessing, startQuiz,
} = await import('./documents')

const fetchMock = vi.fn<typeof fetch>()

function reply(status: number, body: unknown) {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }))
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  vi.useRealTimers()
})

describe('document calls', () => {
  it('TODO 1: requestUploadTarget sends name, size and fingerprint as JSON', async () => {
    const target = { document_id: 'd1', path: 'u1/d1.pdf', bucket: 'pdfs' }
    reply(200, target)
    const file = new File(['12345'], 'notes.pdf', { lastModified: 99 })

    expect(await requestUploadTarget(file)).toEqual(target)

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${API_URL}/documents/upload-url`)
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(init?.body as string)).toEqual({
      name: 'notes.pdf',
      size: 5,
      fingerprint: '99-5-notes.pdf',
    })
  })

  it('TODO 2: startProcessing posts without a body or Content-Type', async () => {
    reply(202, { id: 'd1', status: 'processing' })
    expect((await startProcessing('d1')).status).toBe('processing')

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${API_URL}/documents/d1/process`)
    expect(init?.method).toBe('POST')
    expect(init?.body).toBeUndefined()
    expect(new Headers(init?.headers).has('Content-Type')).toBe(false)
  })

  it('TODO 3: getDocument reads one document', async () => {
    reply(200, { id: 'd1', status: 'ready' })
    expect((await getDocument('d1')).status).toBe('ready')

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${API_URL}/documents/d1`)
    expect(init?.method ?? 'GET').toBe('GET')
  })
})

describe('document list, file and quiz calls', () => {
  it.each([
    ['listDocuments', () => listDocuments(), 'GET', '/documents'],
    ['retryEmbedding', () => retryEmbedding('d1'), 'POST', '/documents/d1/embed'],
    ['startQuiz', () => startQuiz('d1'), 'POST', '/documents/d1/quiz'],
    ['getQuiz', () => getQuiz('d1'), 'GET', '/documents/d1/quiz'],
  ])('%s calls its route without a body and returns the reply', async (_name, call, method, path) => {
    reply(200, { ok: 1 })
    expect(await call()).toEqual({ ok: 1 })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${API_URL}${path}`)
    expect(init?.method ?? 'GET').toBe(method)
    expect(init?.body).toBeUndefined()
  })

  it('getFileUrl unwraps the url', async () => {
    reply(200, { url: 'https://files/x' })
    expect(await getFileUrl('d1')).toBe('https://files/x')
    expect(fetchMock.mock.calls[0]![0]).toBe(`${API_URL}/documents/d1/file-url`)
  })

  it('deleteDocument accepts an empty 204 reply', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await expect(deleteDocument('d1')).resolves.toBeUndefined()
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('DELETE')
  })

  it('nextBatch sends how many questions are loaded', async () => {
    reply(202, { status: 'generating' })
    await nextBatch('d1', 8)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${API_URL}/documents/d1/quiz/next`)
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(init?.body as string)).toEqual({ have: 8 })
  })
})

describe('canRetryProcessing', () => {
  it('offers a retry only when trying again could help', () => {
    const failed = (error: string | null) => canRetryProcessing({ status: 'failed', error })
    expect(failed('Processing failed')).toBe(true)
    expect(failed(null)).toBe(true)
    expect(failed('Could not read this PDF')).toBe(false)
    expect(failed("No text found — scanned PDFs aren't supported yet")).toBe(false)
    expect(canRetryProcessing({ status: 'ready', error: null })).toBe(false)
  })
})

describe('ensureProcessing', () => {
  it('starts it, and is fine with it having started already', async () => {
    reply(202, { status: 'processing' })
    await expect(ensureProcessing('d1')).resolves.toBeUndefined()
    reply(409, { detail: 'This document is already processing or ready' })
    await expect(ensureProcessing('d1')).resolves.toBeUndefined()
    expect(fetchMock.mock.calls[1]![0]).toBe(`${API_URL}/documents/d1/process`)
  })

  it('reports other refusals', async () => {
    reply(404, { detail: 'Document not found' })
    await expect(ensureProcessing('d1')).rejects.toThrow('Document not found')
  })
})

describe('ensureQuiz', () => {
  const methods = () => fetchMock.mock.calls.map(([, init]) => init?.method ?? 'GET')

  it.each(['generating', 'paused', 'ready'])('keeps a quiz that is %s', async (status) => {
    reply(200, { status })
    await ensureQuiz('d1')
    expect(methods()).toEqual(['GET'])
  })

  it.each(['none', 'failed'])('generates one when the status is %s', async (status) => {
    reply(200, { status })
    reply(202, { status: 'generating' })
    await ensureQuiz('d1')
    expect(methods()).toEqual(['GET', 'POST'])
  })

  it('is fine with another tab starting it first, but reports other refusals', async () => {
    reply(200, { status: 'none' })
    reply(409, { detail: 'A quiz is already being generated' })
    await expect(ensureQuiz('d1')).resolves.toBeUndefined()
    reply(200, { status: 'none' })
    reply(409, { detail: "Document isn't ready yet" })
    await expect(ensureQuiz('d1')).rejects.toThrow("Document isn't ready yet")
  })
})

describe('TODO 4: pollUntil', () => {
  it('stops when done and calls onUpdate each time', async () => {
    vi.useFakeTimers()
    let n = 0
    const fn = vi.fn(async () => ++n)
    const onUpdate = vi.fn()

    const result = pollUntil(fn, (v) => v === 3, { intervalMs: 2000, onUpdate })
    // Avoids an unhandled-rejection warning; the assertions below still see the failure.
    result.catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(fn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4000)

    expect(await result).toBe(3)
    expect(onUpdate.mock.calls).toEqual([[1], [2], [3]])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it('rides out a short outage, such as the backend restarting', async () => {
    vi.useFakeTimers()
    const fn = vi.fn(async () => 'ready')
    fn.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fn.mockRejectedValueOnce(new ApiError(503, 'Unavailable'))

    const result = pollUntil(fn, () => true, { intervalMs: 1000 })
    result.catch(() => {})
    await vi.advanceTimersByTimeAsync(2000)

    expect(await result).toBe('ready')
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it('gives up when the outage lasts, and at once when the request is refused', async () => {
    vi.useFakeTimers()
    const down = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    const outcome = pollUntil(down, () => true, { intervalMs: 1000 }).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(down).toHaveBeenCalledTimes(30)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await outcome).toBeInstanceOf(TypeError)
    expect(down).toHaveBeenCalledTimes(31)

    const refused = vi.fn(async () => { throw new ApiError(404, 'Document not found') })
    await expect(pollUntil(refused, () => true, { intervalMs: 1000 })).rejects.toThrow('Document not found')
    expect(refused).toHaveBeenCalledTimes(1)
  })

  it('stops and rejects on abort', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const fn = vi.fn(async () => 'processing')

    const result = pollUntil(fn, () => false, { intervalMs: 2000, signal: controller.signal })
    const outcome = result.catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(await outcome).toMatchObject({ name: 'AbortError' })
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
