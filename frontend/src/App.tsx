import { useEffect, useState } from 'react'
import Sidebar from './components/Sidebar'
import UploadPanel from './components/UploadPanel'
import PreviewPanel from './components/PreviewPanel'
import QuizPanel from './components/QuizPanel'
import AuthPage from './components/AuthPage'
import { currentUser, logout, onAuthChange, type User } from './auth'
import type { View } from './data'
import { useDocuments } from './useDocuments'
import { clearQuizzes, removeQuiz } from './quizStore'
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
  const { docs, error, refresh, remove, removeAll, retryEmbed, retryProcessing } =
    useDocuments(user?.id)
  // The upload card's document. Deleting it bumps the key, which gives a fresh, empty card.
  const [uploadedId, setUploadedId] = useState<string | null>(null)
  const [uploadKey, setUploadKey] = useState(0)

  const activeDoc =
    view.kind === 'upload' ? undefined : docs.find((d) => d.id === view.docId)

  function resetUpload() {
    setUploadedId(null)
    setUploadKey((k) => k + 1)
  }

  function deleteDoc(id: string) {
    if (id === uploadedId) resetUpload()
    removeQuiz(id)
    void remove(id)
    // Leave the preview/quiz if the open document was the one removed.
    if (view.kind !== 'upload' && view.docId === id) setView({ kind: 'upload' })
  }

  function clearAll() {
    if (uploadedId) resetUpload()
    clearQuizzes()
    void removeAll()
    setView({ kind: 'upload' })
  }

  /** Opens the document's quiz, which continues a saved one or generates a new one. */
  function openQuiz(docId: string) {
    setView({ kind: 'quiz', docId })
  }

  function render() {
    if (!activeDoc)
      return (
        <UploadPanel
          key={uploadKey}
          docs={docs}
          documentId={uploadedId}
          onDocumentId={setUploadedId}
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
        onRetry={() => retryProcessing(activeDoc.id)}
        onRetryEmbed={retryEmbed}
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
          clearQuizzes()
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
