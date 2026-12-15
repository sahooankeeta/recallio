import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const getSession = vi.fn()
const refreshSession = vi.fn()

vi.mock('./supabase', () => ({
  supabase: { auth: { getSession, refreshSession } },
}))

const { API_URL, ApiError, apiFetch, apiJson } = await import('./api')

function session(token: string) {
  return { data: { session: { access_token: token } }, error: null }
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  getSession.mockResolvedValue(session('token-1'))
  refreshSession.mockImplementation(async () => {
    getSession.mockResolvedValue(session('token-2'))
    return session('token-2')
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

function authHeader(call: number) {
  const init = fetchMock.mock.calls[call]![1]
  return new Headers(init?.headers).get('Authorization')
}

describe('apiFetch', () => {
  it('adds bearer token', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ok: true }))
    const res = await apiFetch('/auth/me', { headers: { 'X-Test': '1' } })
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![0]).toBe(`${API_URL}/auth/me`)
    expect(authHeader(0)).toBe('Bearer token-1')
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get('X-Test')).toBe('1')
  })

  it('refreshes once on 401 and retries with new token', async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, { detail: 'Not authenticated' }))
      .mockResolvedValueOnce(json(200, { ok: true }))
    const res = await apiFetch('/auth/me')
    expect(res.status).toBe(200)
    expect(refreshSession).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(authHeader(0)).toBe('Bearer token-1')
    expect(authHeader(1)).toBe('Bearer token-2')
  })

  it('second 401 is returned as ApiError(401)', async () => {
    fetchMock.mockImplementation(async () => json(401, { detail: 'Not authenticated' }))
    const err = await apiJson('/auth/me').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as InstanceType<typeof ApiError>).status).toBe(401)
    expect(refreshSession).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throws ApiError(401) without calling the API when signed out', async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: null })
    const err = await apiFetch('/auth/me').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as InstanceType<typeof ApiError>).status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('apiJson', () => {
  it('returns the parsed body on 2xx', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { id: 'u1', email: 'a@b.c' }))
    expect(await apiJson('/auth/me')).toEqual({ id: 'u1', email: 'a@b.c' })
  })

  it('apiJson throws ApiError with detail and status', async () => {
    fetchMock.mockResolvedValueOnce(json(404, { detail: 'Document not found' }))
    const err = await apiJson('/documents/x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as Error).message).toBe('Document not found')
    expect((err as InstanceType<typeof ApiError>).status).toBe(404)
  })

  it('falls back to the status text when the error body has no detail', async () => {
    fetchMock.mockResolvedValueOnce(new Response('oops', { status: 500, statusText: 'Server Error' }))
    const err = await apiJson('/x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as InstanceType<typeof ApiError>).status).toBe(500)
    expect((err as Error).message).toBe('Server Error')
  })
})
