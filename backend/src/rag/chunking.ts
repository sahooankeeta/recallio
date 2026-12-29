export type ChunkDraft = { index: number; pageStart: number; pageEnd: number; text: string };

/** Chunks grow sentence by sentence until adding the next one would pass this size. */
const TARGET_CHARS = 1000;
/** Hard ceiling, including the overlap sentence carried over from the previous chunk. */
const MAX_CHARS = 1200;

type Sentence = { text: string; pageStart: number; pageEnd: number };

/**
 * Split a document into retrieval chunks.
 *
 * 1. Join all pages into one text (whitespace collapsed), remembering which page each
 *    character came from, so a sentence that runs onto the next page stays whole.
 * 2. Split that text into sentences (Intl.Segmenter); a sentence longer than
 *    TARGET_CHARS is cut at word boundaries.
 * 3. Pack sentences greedily into chunks of about TARGET_CHARS.
 * 4. Start each new chunk with the previous chunk's last sentence (overlap), so an idea
 *    that sits on a border is fully inside at least one chunk.
 *
 * Not handled yet: repeated headers/footers and page numbers, and words hyphenated
 * across line breaks.
 */
export function chunkPages(pages: string[]): ChunkDraft[] {
  // Step 1-2: one text, plus the 1-based page of every character, split into sentences.
  const sentences = splitSentences(pages).flatMap(splitLongSentence);
  const chunks: ChunkDraft[] = [];
  let current: Sentence[] = [];

  
  const emit = () =>
    chunks.push({
      index: chunks.length,
      pageStart: current[0]!.pageStart,
      pageEnd: current.at(-1)!.pageEnd,
      text: joinedText(current),
    });

  for (const sentence of sentences) {
    if (current.length > 0 && joinedLength([...current, sentence]) > TARGET_CHARS) {
      emit();
      const overlap = current.at(-1)!;
      current = joinedLength([overlap, sentence]) <= MAX_CHARS ? [overlap] : [];
    }
    current.push(sentence);
  }
  // `current` always holds at least one sentence that no emitted chunk has yet.
  if (current.length > 0) emit();
  return chunks;
}

/** One text for the whole document, plus the 1-based page of every character. */
function splitSentences(pages: string[]): Sentence[] {
  let text = "";
  const pageOf: number[] = [];
  pages.forEach((raw, i) => {
    const page = raw.replace(/\s+/g, " ").trim();
    if (!page) return; // blank page: skipped, but later pages keep their real numbers
    if (text) {
      text += " ";
      pageOf.push(i + 1);
    }
    text += page;
    for (let k = 0; k < page.length; k++) pageOf.push(i + 1);
  });

  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  const sentences: Sentence[] = [];
  for (const { segment, index } of segmenter.segment(text)) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const start = index + (segment.length - segment.trimStart().length);
    sentences.push({
      text: trimmed,
      pageStart: pageOf[start]!,
      pageEnd: pageOf[start + trimmed.length - 1]!,
    });
  }
  return sentences;
}

/** A run-on "sentence" (tables, lists without punctuation) is cut into word-boundary pieces. */
function splitLongSentence(sentence: Sentence): Sentence[] {
  if (sentence.text.length <= TARGET_CHARS) return [sentence];
  const pieces: Sentence[] = [];
  let piece = "";
  for (const word of sentence.text.split(" ")) {
    for (let i = 0; i < word.length; i += TARGET_CHARS) {
      const part = word.slice(i, i + TARGET_CHARS); // a single absurdly long "word"
      if (piece && piece.length + 1 + part.length > TARGET_CHARS) {
        pieces.push({ ...sentence, text: piece });
        piece = "";
      }
      piece = piece ? `${piece} ${part}` : part;
    }
  }
  if (piece) pieces.push({ ...sentence, text: piece });
  return pieces;
}

function joinedText(sentences: Sentence[]): string {
  return sentences.map((s) => s.text).join(" ");
}

function joinedLength(sentences: Sentence[]): number {
  return joinedText(sentences).length;
}
