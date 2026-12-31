ALTER TABLE "documents"
  ADD COLUMN "embed_status" TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN "chunks_total" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "chunks_embedded" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "quiz_batches_done" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "quiz_batch_start" INTEGER NOT NULL DEFAULT 0;

-- Documents processed before this change were only marked ready once fully embedded.
UPDATE "documents" d
SET "embed_status" = 'ready', "chunks_total" = c.n, "chunks_embedded" = c.n
FROM (SELECT "document_id", count(*)::int AS n FROM "chunks" GROUP BY "document_id") c
WHERE c."document_id" = d."id" AND d."status" = 'ready';
