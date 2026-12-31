import type { AppDeps } from "../app.js";
import { env } from "../env.js";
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

/** The quiz can't be made; the message is meant for the user. */
export class QuizError extends Error {}

type Chunk = ChunkLike & { index: number };

export type BatchRequest = {
  /** How many questions the whole quiz should have. */
  count: number;
  topic: string | null;
  /** Which planned batch to generate, from 0. */
  batch: number;
  /** Questions from earlier batches, which the browser keeps. */
  have: QuizQuestion[];
};

export type BatchResult = {
  /** Only the new questions. */
  questions: QuizQuestion[];
  /** The batch to ask for next, or null when the quiz is complete. */
  nextBatch: number | null;
  /** How many questions the next batch should bring. */
  nextSize: number;
};

/**
 * Generate the next questions of a quiz. A batch that adds nothing is skipped, and the last one
 * also tops up what earlier batches missed. Nothing is stored: the browser keeps the quiz.
 * Throws QuizError if the quiz would end without any questions.
 */
export async function generateQuizBatch(
  documentId: string,
  { count, topic, batch, have }: BatchRequest,
  { prisma, llm }: AppDeps,
  rand: () => number = Math.random,
): Promise<BatchResult> {
  let chunks: Chunk[] = await prisma.chunk.findMany({
    where: { documentId },
    orderBy: { index: "asc" },
    select: { index: true, pageStart: true, text: true },
  });
  if (topic) {
    const [queryEmb] = await llm.embed([topic], "query");
    const hits = await searchChunks(prisma, documentId, queryEmb as number[], env.RETRIEVAL_TOP_K);
    if (hits.length === 0) throw new QuizError(`This document doesn't seem to cover "${topic}"`);
    chunks = hits.map((h) => ({ index: h.index, pageStart: h.pageStart, text: h.text })).sort((a, b) => a.index - b.index);
  }

  const kept = [...have];
  // keptEmbs[i] belongs to kept[i]. Vectors aren't kept between batches, so this starts empty.
  const keptEmbs: number[][] = [];

  /** One generate call over `section`; keeps at most `limit` new valid, non-duplicate questions. */
  const generate = async (section: Chunk[], limit: number) => {
    const sampled = sampleEvenly(section, env.QUIZ_MAX_CHARS_PER_CALL, rand);
    const prompt = buildQuizPrompt(sampled, limit, kept.map((k) => k.prompt), topic);
    const raw = await llm.generateJson(prompt, QUIZ_SCHEMA);
    const valid = parseQuestions(raw).filter(validateQuestion);
    if (valid.length === 0) return;
    // With no earlier questions to reword, comparing the wording is enough. Skipping the
    // embedding gets the first questions on screen sooner.
    const compareMeaning = kept.length > 0;
    // Embed earlier questions that have no vector yet in the same request as the new ones.
    const missing = kept.slice(keptEmbs.length);
    let embs: number[][] | null = null;
    try {
      if (compareMeaning) {
        embs = await llm.embed([...missing, ...valid].map(dedupText), "document");
        keptEmbs.push(...embs.splice(0, missing.length));
      }
    } catch (err) {
      // Usually the PDF's own embedding has used up the quota. Good questions matter more than
      // spotting rewordings, so compare just the wording this time.
      console.error(`quiz questions for document ${documentId} could not be embedded:`, err);
    }
    for (let i = 0; i < valid.length && limit > 0; i++) {
      const cand = valid[i] as QuizQuestion;
      const emb = embs?.[i];
      // Without a vector, an empty list of kept vectors leaves only the wording check.
      if (isDuplicate(cand, emb ?? [], kept, emb ? keptEmbs : [], env.QUIZ_DEDUP_THRESHOLD)) continue;
      kept.push(cand);
      if (emb) keptEmbs.push(emb);
      limit--;
    }
  };
  /** A failed model call must not cost the user the questions they already have. */
  const tryGenerate = async (section: Chunk[], limit: number) => {
    try {
      await generate(section, limit);
    } catch (err) {
      console.error(`quiz questions failed for document ${documentId}:`, err);
    }
  };

  if (chunks.length > 0) {
    const sizes = planBatches(count, env.QUIZ_FIRST_BATCH, env.QUIZ_BATCH_SIZE);
    const sections = splitSections(chunks, sizes);
    for (let b = batch; b < sizes.length; b++) {
      const size = Math.min(sizes[b] as number, count - kept.length);
      if (size <= 0) break;
      await tryGenerate(sections[b] as Chunk[], size);
      const next = sizes[b + 1];
      if (kept.length > have.length && next !== undefined && kept.length < count) {
        return {
          questions: kept.slice(have.length),
          nextBatch: b + 1,
          nextSize: Math.min(next, count - kept.length),
        };
      }
    }
    if (kept.length < count) await tryGenerate(chunks, count - kept.length);
  }

  if (kept.length === 0) throw new QuizError("Couldn't generate questions from this document. Try again.");
  return { questions: kept.slice(have.length), nextBatch: null, nextSize: 0 };
}
