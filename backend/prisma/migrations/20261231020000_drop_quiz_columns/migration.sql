-- Quizzes now live in the browser. This permanently deletes the ones saved here.
ALTER TABLE "documents"
  DROP COLUMN "quiz_status",
  DROP COLUMN "quiz_topic",
  DROP COLUMN "quiz_expected",
  DROP COLUMN "quiz_questions",
  DROP COLUMN "quiz_error",
  DROP COLUMN "quiz_batches_done",
  DROP COLUMN "quiz_batch_start";
