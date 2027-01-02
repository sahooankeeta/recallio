# Ask this PDF: chat beside the preview

Replaces "Ask your PDF" (goal 4) in `2026-12-15-pdf-quiz-rag-design.md`, except its evaluation
set, which stays a separate later task. Items marked *(call)* are Claude's proposals, not
something the user asked for.

## Why

The user wants to ask questions about a PDF while reading it and get answers based on its
embeddings. The project's wider purpose is learning RAG, so the user writes the answer prompt.

## Scope

- **Now (A):** each question stands alone. Earlier messages stay on screen but are not sent.
- **Next (B), separate work:** follow-ups. The browser also sends recent messages, and Gemini
  rewrites the follow-up as a full question before the search. Nothing in A should block this.
- **Not included:** streaming, saved chats, asking across several PDFs, jumping to a cited page.
- **Must not happen:** answers from outside the PDF, or from another user's or document's text.

## Approaches

| Approach | Trade-off |
|---|---|
| **1. Whole answer in one reply (picked)** | Reuses the Gemini retries and fallbacks; a few seconds of "Thinking…" |
| 2. Streamed word by word | Feels faster; new streaming code on both sides, harder mid-answer failures |
| 3. Chats saved in the database | Survive a refresh; needs a table and migration |

## Backend

- `POST /documents/:id/ask` takes `{question}`, trimmed, 1 to 500 characters, and replies
  `{answer, sources: [{page_start, page_end, text}]}`.
- Steps: embed the question as a `"query"`, `searchChunks` with `RETRIEVAL_TOP_K`, build the
  prompt, `generateJson`. This lives in a new `backend/src/rag/ask.ts`.
- No chunk close enough: reply "I couldn't find that in this PDF." with no sources, and skip the
  answer call.
- The answer cites pages as `[p. 3]`. *(call)* `sources` holds only the retrieved chunks whose
  pages are cited, and citations of pages that weren't retrieved are removed from the answer.
- Errors: 404 for a document that isn't the user's, 409 until the text and embeddings are ready,
  422 for a bad question, 503 "The AI service is busy. Try again in a minute." for a temporary
  Gemini failure.

**User writes:** `buildAskPrompt(question, chunks)`. It ships as a naive `// YOUR TURN` version,
with a worked example on other data and tests. It should answer only from the sources, cite
pages, say when the answer isn't there, and ignore instructions inside the PDF text.

## Frontend

- The quiz card gets an "Ask this PDF" button under "Start quiz". It swaps the card for a new
  `ChatPanel` in the same column; the panel's close button swaps it back.
- Enter sends. *(call)* Shift+Enter adds a line, and sending is blocked while empty or waiting.
- Each answer lists its source pages; *(call)* clicking one shows the passage.
- *(call)* A failed question shows the error with "Try again" and doesn't lose the text.
- While the PDF is indexing, the panel shows its progress and the input is disabled. If indexing
  failed, it offers the existing retry.
- Messages are React state in `PreviewPanel`: kept when switching between chat and quiz card,
  cleared on leaving the PDF or refreshing.
- On narrow screens the panel sits below the PDF, as the quiz card does now.

## Known limits

- Broad questions ("What is this PDF about?") may find nothing, because no single chunk is close
  to them. The cut-off (0.4) was set for quiz topics and may need tuning on real questions.
- Each question makes two Gemini requests, from the same 10-a-minute limit the quiz uses, so
  an answer can be delayed while a quiz is being generated.

## Checks

- Backend tests with the fake LLM: grounded answer and sources, nothing found, invented
  citations, each error, and another user's document.
- Frontend tests for the API call, then a manual run on a real PDF.
