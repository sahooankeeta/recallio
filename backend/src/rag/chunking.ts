export type ChunkDraft = { index: number; pageStart: number; pageEnd: number; text: string };

const CHUNK_SIZE = 1000;

// YOUR TURN: rewrite this function.
//
// This is a deliberately naive placeholder: every page is cut into consecutive 1000-character
// pieces, with no overlap, and blank pieces are dropped. Pages are 1-based.
//
// Good chunking considers:
//  - Sentence/paragraph boundaries: don't cut a sentence in half.
//  - Overlap: repeat a little text between neighbours so an idea on the border isn't lost.
//  - Chunks spanning pages: an idea can continue onto the next page (pageStart != pageEnd).
//  - Repeated headers/footers and page numbers: they add noise to every chunk and to retrieval.
export function chunkPages(pages: string[]): ChunkDraft[] {
  const chunks: ChunkDraft[] = [];
  pages.forEach((page, i) => {
    for (let start = 0; start < page.length; start += CHUNK_SIZE) {
      const text = page.slice(start, start + CHUNK_SIZE);
      if (!text.trim()) continue;
      chunks.push({ index: chunks.length, pageStart: i + 1, pageEnd: i + 1, text });
    }
  });
  return chunks;
}
