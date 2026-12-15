export type QuizQuestion = {
  prompt: string;
  options: [string, string, string, string];
  answer: 0 | 1 | 2 | 3;
  explanation: string;
  quote: string;
  page: number;
};

/** What the browser may see: never the verbatim `quote` (it is only for validation). */
export function toPublic(q: QuizQuestion) {
  return { prompt: q.prompt, options: q.options, answer: q.answer, explanation: q.explanation, page: q.page };
}

export type ChunkLike = { pageStart: number; text: string };

/** Batch sizes: a small first batch (fast first questions), then `size`-sized ones. */
export function planBatches(count: number, first: number, size: number): number[] {
  const out: number[] = [];
  let left = count;
  let next = first;
  while (left > 0) {
    const n = Math.min(next, left);
    out.push(n);
    left -= n;
    next = size;
  }
  return out;
}

/** Consecutive slices proportional to `sizes`; never empty (chunks are reused if too few). */
export function splitSections<T>(chunks: T[], sizes: number[]): T[][] {
  if (chunks.length === 0) return sizes.map(() => []);
  const total = sizes.reduce((a, b) => a + b, 0);
  let cum = 0;
  let start = 0;
  return sizes.map((s) => {
    cum += s;
    const end = Math.round((cum / total) * chunks.length);
    const slice = chunks.slice(start, end);
    start = Math.max(start, end);
    return slice.length > 0 ? slice : [chunks[Math.min(start, chunks.length - 1)] as T];
  });
}

/** All chunks if they fit in `maxChars`, else every n-th one from a random offset. */
export function sampleEvenly<T extends ChunkLike>(chunks: T[], maxChars: number, rand: () => number): T[] {
  const total = chunks.reduce((sum, c) => sum + c.text.length, 0);
  if (total <= maxChars) return chunks;
  const n = Math.ceil(total / maxChars);
  const offset = Math.min(Math.floor(rand() * n), chunks.length - 1);
  return chunks.filter((_, i) => i % n === offset);
}

export const QUIZ_SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          answer: { type: "integer" },
          explanation: { type: "string" },
          quote: { type: "string" },
          source: { type: "integer", description: "1-based number of the chunk the question is from" },
        },
        required: ["prompt", "options", "answer", "explanation", "quote", "source"],
      },
    },
  },
  required: ["questions"],
};

/**
 * YOUR TURN: rewrite this function.
 *
 * This naive prompt works but is weak. Things to improve:
 *  - Ground every question in the text only (no outside knowledge).
 *  - Exactly one correct answer; the other three options are plausible distractors.
 *  - `quote` must be copied verbatim from the source chunk (it is checked later).
 *  - Use `source` to say which numbered chunk each question comes from.
 *  - Tell the model not to repeat anything in the `avoid` list.
 *  - If `topic` is set, focus the questions on that topic.
 */
// YOUR TURN: rewrite this function (see doc comment).
export function buildQuizPrompt(chunks: ChunkLike[], n: number, avoid: string[], topic: string | null): string {
  const numbered = chunks.map((c, i) => `[${i + 1}] ${c.text}`).join("\n\n");
  const avoidText = avoid.length > 0 ? `\n\nDo not repeat these questions:\n${avoid.join("\n")}` : "";
  const topicText = topic ? ` Focus on: ${topic}.` : "";
  return `Write ${n} multiple-choice questions about this text as JSON.${topicText}\n\n${numbered}${avoidText}`;
}

/** Turn the model's JSON into questions; malformed items and bad `source` numbers are skipped. */
export function parseQuestions(raw: unknown, chunks: ChunkLike[]): Array<{ q: QuizQuestion; source: string }> {
  const items = (raw as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(items)) return [];
  const out: Array<{ q: QuizQuestion; source: string }> = [];
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const { prompt, options, answer, explanation, quote, source } = it as Record<string, unknown>;
    if (typeof prompt !== "string" || typeof explanation !== "string" || typeof quote !== "string") continue;
    if (!Array.isArray(options) || options.length !== 4 || !options.every((o) => typeof o === "string")) continue;
    if (!Number.isInteger(answer) || !Number.isInteger(source)) continue;
    const chunk = chunks[(source as number) - 1];
    if (!chunk) continue;
    out.push({
      q: {
        prompt,
        options: options as QuizQuestion["options"],
        answer: answer as QuizQuestion["answer"],
        explanation,
        quote,
        page: chunk.pageStart,
      },
      source: chunk.text,
    });
  }
  return out;
}

/**
 * YOUR TURN: rewrite this function.
 *
 * Right now it only checks 4 options and 0 <= answer <= 3. Ideas:
 *  - The four options are distinct (case/whitespace-insensitive).
 *  - `q.quote` really appears in `sourceText` (normalise whitespace first).
 *  - `prompt` and `explanation` are non-empty.
 */
// YOUR TURN: rewrite this function (see doc comment).
export function validateQuestion(q: QuizQuestion, sourceText: string): boolean {
  void sourceText;
  return q.options.length === 4 && q.answer >= 0 && q.answer <= 3;
}

/** The text we embed to compare questions: the prompt plus its correct answer. */
export function dedupText(q: QuizQuestion): string {
  return `${q.prompt}\nAnswer: ${q.options[q.answer]}`;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * YOUR TURN: rewrite this function.
 *
 * Right now it only compares lowercase, whitespace-collapsed prompts. Better: compute the
 * cosine similarity between `newEmb` and each of `keptEmbs` and treat the question as a
 * duplicate when any similarity is >= `threshold`.
 */
// YOUR TURN: rewrite this function (see doc comment).
export function isDuplicate(
  newQ: QuizQuestion,
  newEmb: number[],
  kept: QuizQuestion[],
  keptEmbs: number[][],
  threshold: number,
): boolean {
  void newEmb;
  void keptEmbs;
  void threshold;
  return kept.some((k) => norm(k.prompt) === norm(newQ.prompt));
}
