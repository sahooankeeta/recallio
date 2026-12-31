import { useEffect, useState } from 'react'
import Sidebar from './components/Sidebar'
import UploadPanel from './components/UploadPanel'
import PreviewPanel from './components/PreviewPanel'
import QuizPanel from './components/QuizPanel'
import AuthPage from './components/AuthPage'
import { currentUser, logout, onAuthChange, type User } from './auth'
import type { View } from './data'
import { useDocuments } from './useDocuments'
import { QUIZZES } from './quizzes'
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
  // Bumped on "Retake" so the quiz remounts with fresh state.
  const [attempt, setAttempt] = useState(0)

  const activeDoc =
    view.kind === 'upload' ? undefined : docs.find((d) => d.id === view.docId)
  const questions = activeDoc ? QUIZZES[activeDoc.id] : undefined

  function deleteDoc(id: string) {
    void remove(id)
    // Leave the preview/quiz if the open document was the one removed.
    if (view.kind !== 'upload' && view.docId === id) setView({ kind: 'upload' })
  }

  function clearAll() {
    void removeAll()
    setView({ kind: 'upload' })
  }

  async function openQuiz(docId: string) {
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

    if (view.kind === 'quiz' && questions) {
      return (
        <QuizPanel
          key={`${activeDoc.id}-${attempt}`}
          doc={activeDoc}
          questions={questions}
          onRetake={() => setAttempt((a) => a + 1)}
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
