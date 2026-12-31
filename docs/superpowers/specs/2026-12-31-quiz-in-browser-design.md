# Quiz kept in the browser

Replaces the quiz storage and `/quiz` routes described in the two earlier specs. Items marked
*(call)* are Claude's proposals, not something the user asked for.

## Why

The user doesn't want quiz questions in the database. The quiz lives in React state, with an
encoded copy in localStorage while it is in progress, removed once it is completed.

## Approaches

| Approach | Trade-off |
|---|---|
| **A. Browser holds the quiz, each request returns a batch (picked)** | No quiz state on the server; leaving mid-batch wastes that batch |
| B. Server memory plus polling | Lost on restart, and still needs polling |

## Backend

- `POST /documents/:id/quiz` takes `{count?, topic?, batch?, questions?}`, where `questions` are the
  ones the browser has. It replies `{expected, questions, next_batch, next_size}` with only the
  new questions; `next_batch` is null when the quiz is complete.
- A batch that adds nothing is skipped. The last batch also tops up missing questions.
- If a quiz ends with no questions at all, the reply is a 422 with the reason.
- `GET /quiz`, `/quiz/next`, the quiz job and its restart recovery are gone, and so are
  `quiz_status` and `question_count` in the document reply.
- A migration drops every `quiz_*` column. This deletes saved quizzes, so the user runs it.
- Prompt, validation, duplicate check and retrieval are unchanged.

## Frontend

- One batch is still loaded ahead of the user.
- `quizStore.ts` saves the questions, answers and position per document as base64 JSON. This
  hides them from a casual look; it is not encryption.
- The copy is removed when the results show, and *(call)* when the document is deleted or the
  user logs out. An unreadable copy is discarded.
- Outages are retried automatically; other errors show a "Try again" button *(call)*.
