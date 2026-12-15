import type { AppDeps } from "../app.js";
import { env } from "../env.js";
import type { Prisma } from "../generated/prisma/client.js";
import {
  buildQuizPrompt,
  type ChunkLike,
  dedupText,
  isDuplicate,
  parseQuestions,
  planBatches,
  QUIZ_SCHEMA,
  type QuizQuestion,
  sampleEvenly,
  splitSections,
  validateQuestion,
} from "./quiz.js";
import { searchChunks } from "./retrieval.js";

const FAILED_MESSAGE = "Couldn't generate questions from this document. Try again.";

type Chunk = ChunkLike & { index: number };

/**
 * Generate a quiz for a document, saving progress after every batch so the UI can show
 * questions early. Never throws: failures set quizStatus=failed with a short message.
 * Sets quizStatus="generating" and clears quizError at start (idempotent with the route).
 */
export async function runQuizJob(
  documentId: string,
  count: number,
  topic: string | null,
  deps: AppDeps,
  rand: () => number = Math.random,
): Promise<void> {
  const { prisma, llm } = deps;
  const save = (data: Prisma.DocumentUpdateInput) => prisma.document.update({ where: { id: documentId }, data });
  try {
    await save({ quizStatus: "generating", quizError: null, quizQuestions: [] });

    let chunks: Chunk[] = await prisma.chunk.findMany({
      where: { documentId },
      orderBy: { index: "asc" },
      select: { index: true, pageStart: true, text: true },
    });
    if (topic) {
      const [queryEmb] = await llm.embed([topic], "query");
      const hits = await searchChunks(prisma, documentId, queryEmb as number[], env.RETRIEVAL_TOP_K);
      if (hits.length === 0) {
        await save({ quizStatus: "failed", quizError: `This document doesn't seem to cover "${topic}"` });
        return;
      }
      chunks = hits.map((h) => ({ index: h.index, pageStart: h.pageStart, text: h.text })).sort((a, b) => a.index - b.index);
    }
    if (chunks.length === 0) {
      await save({ quizStatus: "failed", quizError: FAILED_MESSAGE });
      return;
    }

    const kept: QuizQuestion[] = [];
    const keptEmbs: number[][] = [];

    /** One generate call over `section`; keeps at most `limit` new valid, non-duplicate questions. */
    const generate = async (section: Chunk[], n: number, limit: number) => {
      const sampled = sampleEvenly(section, env.QUIZ_MAX_CHARS_PER_CALL, rand);
      const prompt = buildQuizPrompt(sampled, n, kept.map((k) => k.prompt), topic);
      const raw = await llm.generateJson(prompt, QUIZ_SCHEMA);
      const valid = parseQuestions(raw, sampled).filter((p) => validateQuestion(p.q, p.source));
      if (valid.length === 0) return;
      const embs = await llm.embed(valid.map((p) => dedupText(p.q)), "document");
      for (let i = 0; i < valid.length && limit > 0; i++) {
        const cand = (valid[i] as { q: QuizQuestion }).q;
        const emb = embs[i] as number[];
        if (isDuplicate(cand, emb, kept, keptEmbs, env.QUIZ_DEDUP_THRESHOLD)) continue;
        kept.push(cand);
        keptEmbs.push(emb);
        limit--;
      }
    };
    const saveProgress = () => save({ quizQuestions: kept as unknown as Prisma.InputJsonValue });

    const sizes = planBatches(count, env.QUIZ_FIRST_BATCH, env.QUIZ_BATCH_SIZE);
    const sections = splitSections(chunks, sizes);
    for (let b = 0; b < sizes.length; b++) {
      try {
        await generate(sections[b] as Chunk[], sizes[b] as number, sizes[b] as number);
        await saveProgress();
      } catch (err) {
        console.error(`quiz batch ${b + 1} failed for document ${documentId}:`, err);
      }
    }

    if (kept.length < count) {
      try {
        const remaining = count - kept.length;
        await generate(chunks, remaining, remaining);
        await saveProgress();
      } catch (err) {
        console.error(`quiz top-up failed for document ${documentId}:`, err);
      }
    }

    if (kept.length > 0) await save({ quizStatus: "ready", quizError: null });
    else await save({ quizStatus: "failed", quizError: FAILED_MESSAGE });
  } catch (err) {
    console.error(`quiz generation failed for document ${documentId}:`, err);
    try {
      await save({ quizStatus: "failed", quizError: "Quiz generation failed" });
    } catch (updateErr) {
      console.error(`could not mark quiz for document ${documentId} failed:`, updateErr);
    }
  }
}
