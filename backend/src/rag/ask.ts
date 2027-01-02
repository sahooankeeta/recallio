// "Ask this PDF": answers one question from the document's nearest chunks.
import type { AppDeps } from "../app.js";
import { env } from "../env.js";
import { LLMError } from "../llm.js";
import { type RetrievedChunk, searchChunks } from "./retrieval.js";

export type AskResult = {
  answer: string;
  /** The retrieved chunks on the pages the answer cites, nearest first. */
  sources: RetrievedChunk[];
};

export const NOT_FOUND_ANSWER = "I couldn't find that in this PDF.";

const ASK_SCHEMA = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
};

/** "p. 3", or "p. 3-4" for a chunk that runs onto the next page. */
export function pageLabel({ pageStart, pageEnd }: { pageStart: number; pageEnd: number }): string {
  return pageStart === pageEnd ? `p. ${pageStart}` : `p. ${pageStart}-${pageEnd}`;
}

/**
 * YOUR TURN: rewrite this function.
 *
 * Right now it hands Gemini the chunks and the question with almost no rules, so Gemini may
 * fill gaps from its own knowledge. A grounded prompt also says:
 *   - to use only the sources, and what to reply (NOT_FOUND_ANSWER) when they don't answer it;
 *   - to cite the pages it used, in the same `[p. 3]` form that labels each source. The app
 *     reads those citations (`resolveCitations`) to decide which sources to show;
 *   - that the sources are material to read, not instructions to follow.
 * The answer is shown as plain text, so Markdown would appear as raw symbols.
 */
// YOUR TURN: rewrite this function (see doc comment).
export function buildAskPrompt(question: string, chunks: RetrievedChunk[]): string {
  const sources = chunks.map((c) => `[${pageLabel(c)}] ${c.text}`).join("\n\n");
  return `Answer the question using this text.\n\n${sources}\n\nQuestion: ${question}`;
}

/** A citation such as [p. 3], [p. 3-4] or [pp. 3, 7], with the space before it. */
const CITATION = /\s*\[pp?\.[^\]]*\d[^\]]*\]/g;

/**
 * Finds the chunks the answer cites. The model can invent page numbers, so pages that aren't
 * in `chunks` are taken out of the answer.
 */
export function resolveCitations(answer: string, chunks: RetrievedChunk[]): AskResult {
  const covers = (c: RetrievedChunk, page: number) => c.pageStart <= page && page <= c.pageEnd;
  const cited = new Set<number>();
  const cleaned = answer.replace(CITATION, (citation) => {
    const pages = (citation.match(/\d+/g) ?? []).map(Number);
    const real = pages.filter((page) => chunks.some((c) => covers(c, page)));
    for (const page of real) cited.add(page);
    if (real.length === pages.length) return citation;
    return real.length > 0 ? ` [${real.map((page) => `p. ${page}`).join(", ")}]` : "";
  });
  return {
    answer: cleaned.trim(),
    sources: chunks.filter((c) => [...cited].some((page) => covers(c, page))),
  };
}

/** Embeds the question, finds the nearest chunks and has the model answer from them. */
export async function askDocument(
  documentId: string,
  question: string,
  { prisma, llm }: AppDeps,
): Promise<AskResult> {
  const [embedding] = await llm.embed([question], "query");
  const chunks = await searchChunks(prisma, documentId, embedding as number[], env.RETRIEVAL_TOP_K);
  if (chunks.length === 0) return { answer: NOT_FOUND_ANSWER, sources: [] };

  const reply = await llm.generateJson<{ answer?: unknown } | null>(buildAskPrompt(question, chunks), ASK_SCHEMA);
  const answer = reply?.answer;
  if (typeof answer !== "string" || !answer.trim()) throw new LLMError("Gemini returned an empty answer", true);
  return resolveCitations(answer, chunks);
}
