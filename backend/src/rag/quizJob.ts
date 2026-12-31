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

type Plan = {
  count: number;
  topic: string | null;
  /** Questions from earlier batches. */
  kept: QuizQuestion[];
  /** Planned batches that have already run. */
  batchesDone: number;
  /** Pause once this many batches have added questions. */
  need: number;
};

/**
 * Start a new quiz: generate the first batch and the one after it, then pause, so the user
 * always has one batch waiting. Every batch is saved as it finishes, so the UI can show
 * questions early. Never throws: failures set quizStatus=failed with a short message.
 */
export async function runQuizJob(
  documentId: string,
  count: number,
  topic: string | null,
  deps: AppDeps,
  rand: () => number = Math.random,
): Promise<void> {
  await guarded(documentId, deps, async () => {
    await deps.prisma.document.update({
      where: { id: documentId },
      data: {
        quizStatus: "generating",
        quizTopic: topic,
        quizExpected: count,
        quizError: null,
        quizQuestions: [],
        quizBatchesDone: 0,
        quizBatchStart: 0,
      },
    });
    await generateBatches(documentId, { count, topic, kept: [], batchesDone: 0, need: 2 }, deps, rand);
  });
}

/** Resume a paused quiz: generate its next batch, then pause again or finish. Never throws. */
export async function continueQuizJob(
  documentId: string,
  deps: AppDeps,
  rand: () => number = Math.random,
): Promise<void> {
  await guarded(documentId, deps, async () => {
    const doc = await deps.prisma.document.findUniqueOrThrow({ where: { id: documentId } });
    const plan: Plan = {
      count: doc.quizExpected ?? 0,
      topic: doc.quizTopic,
      kept: doc.quizQuestions as QuizQuestion[],
      batchesDone: doc.quizBatchesDone,
      need: 1,
    };
    await generateBatches(documentId, plan, deps, rand);
  });
}

/** Runs `job`; if it throws, the quiz ends with the questions saved so far, or as failed. */
async function guarded(documentId: string, { prisma }: AppDeps, job: () => Promise<void>): Promise<void> {
  try {
    await job();
  } catch (err) {
    console.error(`quiz generation failed for document ${documentId}:`, err);
    try {
      const doc = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });
      const hasQuestions = (doc.quizQuestions as unknown[]).length > 0;
      await prisma.document.update({
        where: { id: documentId },
        data: hasQuestions
          ? { quizStatus: "ready", quizError: null }
          : { quizStatus: "failed", quizError: "Quiz generation failed" },
      });
    } catch (updateErr) {
      console.error(`could not end quiz for document ${documentId}:`, updateErr);
    }
  }
}

async function generateBatches(documentId: string, plan: Plan, deps: AppDeps, rand: () => number): Promise<void> {
  const { prisma, llm } = deps;
  const { count, topic, kept } = plan;
  const save = (data: Prisma.DocumentUpdateInput) => prisma.document.update({ where: { id: documentId }, data });
  const finish = (error: string) =>
    save(kept.length > 0 ? { quizStatus: "ready", quizError: null } : { quizStatus: "failed", quizError: error });

  let chunks: Chunk[] = await prisma.chunk.findMany({
    where: { documentId },
    orderBy: { index: "asc" },
    select: { index: true, pageStart: true, text: true },
  });
  if (topic) {
    const [queryEmb] = await llm.embed([topic], "query");
    const hits = await searchChunks(prisma, documentId, queryEmb as number[], env.RETRIEVAL_TOP_K);
    if (hits.length === 0) {
      await finish(`This document doesn't seem to cover "${topic}"`);
      return;
    }
    chunks = hits.map((h) => ({ index: h.index, pageStart: h.pageStart, text: h.text })).sort((a, b) => a.index - b.index);
  }
  if (chunks.length === 0) {
    await finish(FAILED_MESSAGE);
    return;
  }

  // keptEmbs[i] belongs to kept[i]. Vectors aren't stored, so a resumed quiz starts without them.
  const keptEmbs: number[][] = [];

  /** One generate call over `section`; keeps at most `limit` new valid, non-duplicate questions. */
  const generate = async (section: Chunk[], n: number, limit: number) => {
    const sampled = sampleEvenly(section, env.QUIZ_MAX_CHARS_PER_CALL, rand);
    const prompt = buildQuizPrompt(sampled, n, kept.map((k) => k.prompt), topic);
    const raw = await llm.generateJson(prompt, QUIZ_SCHEMA);
    const valid = parseQuestions(raw).filter(validateQuestion);
    if (valid.length === 0) return;
    // Embed earlier questions that have no vector yet in the same request as the new ones.
    const missing = kept.slice(keptEmbs.length);
    let embs: number[][] | null = null;
    try {
      embs = await llm.embed([...missing, ...valid].map(dedupText), "document");
      keptEmbs.push(...embs.splice(0, missing.length));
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
  const questions = () => kept as unknown as Prisma.InputJsonValue;

  const sizes = planBatches(count, env.QUIZ_FIRST_BATCH, env.QUIZ_BATCH_SIZE);
  const sections = splitSections(chunks, sizes);
  let need = plan.need;
  for (let b = plan.batchesDone; b < sizes.length; b++) {
    const before = kept.length;
    try {
      await generate(sections[b] as Chunk[], sizes[b] as number, sizes[b] as number);
    } catch (err) {
      console.error(`quiz batch ${b + 1} failed for document ${documentId}:`, err);
    }
    // A batch that added nothing doesn't count, so the user still gets one to answer next.
    const added = kept.length > before;
    if (added) need--;
    const pause = need <= 0 && b < sizes.length - 1;
    await save({
      quizQuestions: questions(),
      quizBatchesDone: b + 1,
      ...(added ? { quizBatchStart: before } : {}),
      ...(pause ? { quizStatus: "paused" } : {}),
    });
    if (pause) return;
  }

  if (kept.length < count) {
    try {
      const remaining = count - kept.length;
      await generate(chunks, remaining, remaining);
      await save({ quizQuestions: questions() });
    } catch (err) {
      console.error(`quiz top-up failed for document ${documentId}:`, err);
    }
  }
  await finish(FAILED_MESSAGE);
}
