import { useCallback, useEffect, useRef, useState } from 'react'
import { deleteDocument, listDocuments, retryEmbedding, startProcessing, type DocumentOut } from './documents'
import { needsPolling } from './embedProgress'

const POLL_MS = 2000
// Reading a PDF takes seconds, so its percentage needs quicker updates.
const READING_POLL_MS = 1000
const NO_DOCS: DocumentOut[] = []

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong')

/** The signed-in user's documents, kept fresh while any is processing or embedding. */
export function useDocuments(userId: string | undefined) {
  const [loaded, setLoaded] = useState<{ userId: string; docs: DocumentOut[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Goes up whenever older list replies become outdated (newer request, delete, user change).
  const version = useRef(0)

  const docs = loaded && loaded.userId === userId ? loaded.docs : NO_DOCS

  const refresh = useCallback(async () => {
    if (!userId) return
    const mine = ++version.current
    try {
      const all = await listDocuments()
      if (mine !== version.current) return
      setLoaded({ userId, docs: all.filter((d) => d.status !== 'pending_upload') })
      setError(null)
    } catch (err) {
      if (mine === version.current) setError(messageOf(err))
    }
  }, [userId])

  useEffect(() => {
    version.current++ // replies meant for the previous user no longer count
    const timer = window.setTimeout(refresh)
    return () => window.clearTimeout(timer)
  }, [refresh])

  const polling = needsPolling(docs)
  const pollMs = docs.some((d) => d.status === 'processing') ? READING_POLL_MS : POLL_MS
  useEffect(() => {
    if (!polling) return
    let timer: number
    let stopped = false
    const tick = async () => {
      await refresh()
      if (!stopped) timer = window.setTimeout(tick, pollMs)
    }
    timer = window.setTimeout(tick, pollMs)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [polling, pollMs, refresh])

  const remove = useCallback(async (id: string) => {
    try {
      await deleteDocument(id)
      version.current++ // a list requested before the delete would bring it back
      setLoaded((prev) => prev && { ...prev, docs: prev.docs.filter((d) => d.id !== id) })
      setError(null)
    } catch (err) {
      setError(messageOf(err))
    }
  }, [])

  const removeAll = useCallback(async () => {
    const results = await Promise.allSettled(docs.map((d) => deleteDocument(d.id)))
    await refresh()
    const failed = results.find((r) => r.status === 'rejected')
    if (failed) setError(messageOf(failed.reason))
  }, [docs, refresh])

  const retryEmbed = useCallback(
    async (id: string) => {
      try {
        await retryEmbedding(id)
        await refresh()
      } catch (err) {
        setError(messageOf(err))
      }
    },
    [refresh],
  )

  /** Processes a failed document again. Rejects if that can't start. */
  const retryProcessing = useCallback(
    async (id: string) => {
      try {
        await startProcessing(id)
      } finally {
        await refresh()
      }
    },
    [refresh],
  )

  return { docs, error, refresh, remove, removeAll, retryEmbed, retryProcessing }
}
