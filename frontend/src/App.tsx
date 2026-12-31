import { useEffect, useState } from 'react'
import Sidebar from './components/Sidebar'
import UploadPanel from './components/UploadPanel'
import PreviewPanel from './components/PreviewPanel'
import QuizPanel from './components/QuizPanel'
import AuthPage from './components/AuthPage'
import { currentUser, logout, onAuthChange, type User } from './auth'
import type { View } from './data'
import { useDocuments } from './useDocuments'
import { ApiError } from './api'
import { startQuiz } from './documents'
import './App.css'

function App() {
  // undefined = still restoring the saved session.
  const [user, setUser] = useState<User | null | undefined>(undefined)

  useEffect(() => {
    currentUser().then(setUser)
    // Keeps the UI in sync when a token refresh fails or the user signs out.
    return onAuthChange(setUser)
  }, [])
  const [view, setView] = useState<View>({ kind: 'upload' })
  const { docs, error, refresh, remove, removeAll, retryEmbed } = useDocuments(user?.id)

  const activeDoc =
    view.kind === 'upload' ? undefined : docs.find((d) => d.id === view.docId)

  function deleteDoc(id: string) {
    void remove(id)
    // Leave the preview/quiz if the open document was the one removed.
    if (view.kind !== 'upload' && view.docId === id) setView({ kind: 'upload' })
  }

  function clearAll() {
    void removeAll()
    setView({ kind: 'upload' })
  }

  /** Opens the document's quiz, generating one first if it has none. Only ever runs on a click. */
  async function openQuiz(docId: string) {
    const quizStatus = docs.find((d) => d.id === docId)?.quiz_status ?? 'none'
    if (quizStatus === 'none' || quizStatus === 'failed') {
      try {
        await startQuiz(docId)
      } catch (err) {
        // Already being generated (say, from another tab): just open it.
        if (!(err instanceof ApiError && err.message === 'A quiz is already being generated')) throw err
      }
      await refresh()
    }
    setView({ kind: 'quiz', docId })
  }

  function render() {
    if (!activeDoc)
      return (
        <UploadPanel
          docs={docs}
          onChanged={refresh}
          onStartQuiz={openQuiz}
          onRetryEmbed={retryEmbed}
        />
      )

    if (view.kind === 'quiz') {
      return (
        <QuizPanel
          key={activeDoc.id}
          doc={activeDoc}
          onRetryEmbed={retryEmbed}
          onChanged={refresh}
          onExit={() => setView({ kind: 'preview', docId: activeDoc.id })}
        />
      )
    }

    return (
      <PreviewPanel
        key={activeDoc.id}
        doc={activeDoc}
        onBack={() => setView({ kind: 'upload' })}
        onStartQuiz={() => openQuiz(activeDoc.id)}
      />
    )
  }

  if (user === undefined) return null
  if (!user) return <AuthPage onAuth={setUser} />

  return (
    <div className="app">
      <Sidebar
        view={view}
        docs={docs}
        onNavigate={setView}
        onDelete={deleteDoc}
        onClearAll={clearAll}
        onRetryEmbed={retryEmbed}
        userEmail={user.email}
        onLogout={async () => {
          await logout()
          setUser(null)
          setView({ kind: 'upload' })
        }}
      />
      <main className="main">
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        {render()}
      </main>
    </div>
  )
}

export default App
