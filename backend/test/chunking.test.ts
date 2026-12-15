import { describe, expect, it } from "vitest";
import { chunkPages, type ChunkDraft } from "../src/rag/chunking.js";

// Toy document: numbered sentences, so a test can tell exactly which sentence ended up where.
const sentence = (n: number) => `Sentence number ${n} is about topic ${n}.`;
const sentences = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => sentence(from + i)).join(" ");

/** Upper bound for a chunk's length. Your target size can be smaller; overlap must fit too. */
const MAX_CHARS = 1200;

const flat = (s: string) => s.replace(/\s+/g, " ").trim();

// Three pages of ~40 sentences each (~1500 chars per page).
const pages = [sentences(1, 40), sentences(41, 80), sentences(81, 120)];

describe("chunkPages: rules every chunker must keep", () => {
  it("returns no chunks for blank pages", () => {
    expect(chunkPages([])).toEqual([]);
    expect(chunkPages(["", "   \n  "])).toEqual([]);
  });

  it("numbers chunks 0, 1, 2, ... in order", () => {
    const chunks = chunkPages(pages);
    expect(chunks.map((c) => c.index)).toEqual(chunks.map((_, i) => i));
  });

  it("uses 1-based pages with pageStart <= pageEnd, in reading order", () => {
    const chunks = chunkPages(pages);
    for (const c of chunks) {
      expect(c.pageStart).toBeGreaterThanOrEqual(1);
      expect(c.pageEnd).toBeLessThanOrEqual(pages.length);
      expect(c.pageStart).toBeLessThanOrEqual(c.pageEnd);
    }
    const starts = chunks.map((c) => c.pageStart);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it("never returns a blank or oversized chunk", () => {
    for (const c of chunkPages(pages)) {
      expect(c.text.trim()).not.toBe("");
      expect(c.text.length).toBeLessThanOrEqual(MAX_CHARS);
    }
  });

  it("cuts a run-on text with no sentence ends at word boundaries, keeping every word", () => {
    const words = Array.from({ length: 600 }, (_, i) => `w${i}`);
    const chunks = chunkPages([words.join(" ")]);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(MAX_CHARS);
    const seen = new Set(chunks.flatMap((c) => c.text.split(" ")));
    expect(words.every((w) => seen.has(w))).toBe(true);
  });

  it("skips a blank page in the middle without breaking page numbers", () => {
    const chunks = chunkPages([sentences(1, 3), "  ", sentences(4, 6)]);
    const withS5 = chunks.find((c) => c.text.includes(sentence(5)));
    expect(withS5?.pageEnd).toBe(3);
  });
});

describe("chunkPages: quality (your goals)", () => {
  it("keeps every sentence whole inside at least one chunk", () => {
    const chunks = chunkPages(pages);
    for (let n = 1; n <= 120; n++) {
      expect(chunks.some((c) => flat(c.text).includes(sentence(n))), `sentence ${n}`).toBe(true);
    }
  });

  it("never cuts a sentence in half (chunks start and end on sentence boundaries)", () => {
    for (const c of chunkPages(pages)) {
      expect(flat(c.text)).toMatch(/^Sentence number \d+ .*\.$/);
    }
  });

  it("overlaps neighbours: the last sentence of a chunk also starts the next one", () => {
    const chunks = chunkPages(pages);
    expect(chunks.length).toBeGreaterThan(2);
    for (let i = 0; i + 1 < chunks.length; i++) {
      const last = flat(chunks[i]!.text).match(/Sentence number \d+ [^.]*\.$/)?.[0];
      expect(last, `chunk ${i} ends with a sentence`).toBeDefined();
      expect(flat(chunks[i + 1]!.text), `chunk ${i + 1} repeats it`).toContain(last!);
    }
  });

  it("keeps a sentence that runs onto the next page together, with pageStart < pageEnd", () => {
    const chunks = chunkPages([`${sentences(1, 5)} The French`, `Revolution began in 1789. ${sentences(6, 10)}`]);
    const spanning = chunks.find((c: ChunkDraft) => flat(c.text).includes("The French Revolution began in 1789."));
    expect(spanning).toBeDefined();
    expect(spanning).toMatchObject({ pageStart: 1, pageEnd: 2 });
  });
});
