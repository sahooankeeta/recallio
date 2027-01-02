import { useEffect, useRef } from 'react'
import { chatState, groupSources, isSendKey, MAX_QUESTION, type ChatMessage } from '../chat'
import type { DocumentOut } from '../documents'
import type { useChat } from '../useChat'
import { ArrowIcon, CloseIcon } from './Icons'
import './ChatPanel.css'

type ChatPanelProps = {
  doc: DocumentOut
  chat: ReturnType<typeof useChat>
  onClose: () => void
  onRetryEmbed: (id: string) => void
}

/** Questions about the PDF, answered from its text. */
export default function ChatPanel({ doc, chat, onClose, onRetryEmbed }: ChatPanelProps) {
  const { messages, draft, setDraft, waiting, send, retry } = chat
  const state = chatState(doc)
  const ready = state.kind === 'ready'
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight })
  }, [messages])

  useEffect(() => {
    if (ready) input.current?.focus()
  }, [ready])

  return (
    <aside className="chat" aria-label="Ask this PDF">
      <header className="chat__head">
        <h2>Ask this PDF</h2>
        <button type="button" className="chat__close" onClick={onClose} aria-label="Close chat">
          <CloseIcon width={18} height={18} />
        </button>
      </header>

      <div className="chat__list" ref={list} aria-live="polite">
        {messages.length === 0 && (
          <p className="chat__empty">
            Ask anything about this PDF. Answers come only from its text.
          </p>
        )}
        {messages.map((m) => (
          <div key={m.id} className="chat__turn">
            <p className="chat__question">{m.question}</p>
            <Reply message={m} onRetry={() => retry(m.id)} retryDisabled={waiting} />
          </div>
        ))}
      </div>

      {state.kind === 'waiting' && (
        <p className="chat__notice" role="status">
          {state.label}
        </p>
      )}
      {state.kind === 'failed' && (
        <div className="chat__notice" role="alert">
          Indexing stopped.
          <button type="button" className="chat__retry" onClick={() => onRetryEmbed(doc.id)}>
            Try again
          </button>
        </div>
      )}

      <form
        className="chat__form"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <textarea
          ref={input}
          className="chat__input"
          aria-label="Your question"
          placeholder="Ask a question…"
          rows={2}
          maxLength={MAX_QUESTION}
          value={draft}
          disabled={!ready}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            const { key, shiftKey, nativeEvent } = e
            if (!isSendKey({ key, shiftKey, isComposing: nativeEvent.isComposing })) return
            e.preventDefault()
            send()
          }}
        />
        <button
          type="submit"
          className="chat__send"
          aria-label="Send"
          disabled={!ready || waiting || !draft.trim()}
        >
          <ArrowIcon width={20} height={20} />
        </button>
      </form>
    </aside>
  )
}

type ReplyProps = { message: ChatMessage; onRetry: () => void; retryDisabled: boolean }

function Reply({ message, onRetry, retryDisabled }: ReplyProps) {
  if (message.status === 'waiting') return <p className="chat__thinking">Thinking…</p>

  if (message.status === 'failed') {
    return (
      <div className="form__error">
        {message.error}
        <button type="button" className="chat__retry" onClick={onRetry} disabled={retryDisabled}>
          Try again
        </button>
      </div>
    )
  }

  return (
    <div className="chat__answer">
      <p className="chat__text">{message.answer}</p>
      {groupSources(message.sources).map(({ label, texts }) => (
        <details key={label} className="chat__source">
          <summary>{label}</summary>
          {texts.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
        </details>
      ))}
    </div>
  )
}
