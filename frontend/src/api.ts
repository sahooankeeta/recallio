// Calls to the Recallio backend, authenticated with the Supabase access token.

import { getAccessToken } from './auth'
import { supabase } from './supabase'

export const API_URL: string = (
  import.meta.env.VITE_API_URL ||
  // The production build is served by the backend itself, so calls stay on the same origin.
  (import.meta.env.PROD ? '' : 'http://localhost:8000')
).replace(/\/$/, '')

/** A failed API call. `message` is the backend's `detail`; `status` the HTTP status. */
export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function send(path: string, init: RequestInit, token: string) {
  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${token}`)
  return fetch(`${API_URL}${path}`, { ...init, headers })
}

/**
 * fetch() against the backend with `Authorization: Bearer <access token>`. On a 401 it
 * refreshes the Supabase session once and retries once; a second 401 is returned as is.
 * Throws ApiError(401) when signed out.
 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await send(path, init, await getAccessToken())
  if (res.status !== 401) return res

  const { error } = await supabase.auth.refreshSession()
  if (error) return res
  return send(path, init, await getAccessToken())
}

async function errorDetail(res: Response): Promise<string> {
  try {
    const body: unknown = await res.json()
    if (body && typeof body === 'object' && 'detail' in body && typeof body.detail === 'string') {
      return body.detail
    }
  } catch {
    // Not JSON; fall through.
  }
  return res.statusText || `Request failed (${res.status})`
}

/** apiFetch + JSON body. Throws ApiError(status, detail) on a non-2xx response. */
export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(path, init)
  if (!res.ok) throw new ApiError(res.status, await errorDetail(res))
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}
