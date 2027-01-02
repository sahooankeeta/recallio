import { useRef, useState } from 'react'
import type { ChatMessage } from './chat'
import { askDocument } from './documents'

/** A document's chat. It lives only as long as the component that calls this. */
export function useChat(docId: string) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const nextId = useRef(0)
  const waiting = messages.some((m) => m.status === 'waiting')

  function settle(message: ChatMessage) {
    setMessages((all) => all.map((m) => (m.id === message.id ? message : m)))
  }

  async function ask(id: number, question: string) {
    try {
      const { answer, sources } = await askDocument(docId, question)
      settle({ id, question, status: 'done', answer, sources })
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Couldn’t get an answer.'
      settle({ id, question, status: 'failed', error })
    }
  }

  function send() {
    const question = draft.trim()
    if (!question || waiting) return
    const id = nextId.current++
    setDraft('')
    setMessages((all) => [...all, { id, question, status: 'waiting' }])
    void ask(id, question)
  }

  /** Asks a failed question again. */
  function retry(id: number) {
    const failed = messages.find((m) => m.id === id && m.status === 'failed')
    if (!failed || waiting) return
    settle({ id, question: failed.question, status: 'waiting' })
    void ask(id, failed.question)
  }

  return { messages, draft, setDraft, waiting, send, retry }
}
