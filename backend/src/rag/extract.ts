import { extractText, getDocumentProxy } from "unpdf";

/** The PDF could not be read (corrupt, encrypted, ...). */
export class ExtractError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ExtractError";
  }
}

/**
 * Drops NUL characters, which some PDF fonts produce and Postgres refuses to store, and
 * replaces broken halves of emoji-style characters.
 */
export function cleanText(text: string): string {
  return text.replaceAll("\0", "").toWellFormed();
}

/** Text of each page, in order (index 0 = page 1). `onPage` is called after every page. */
export async function extractPages(
  pdf: Uint8Array,
  onPage?: (read: number, total: number) => void,
): Promise<string[]> {
  try {
    const doc = await getDocumentProxy(pdf);
    try {
      const pages: string[] = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const { text } = await extractText(doc, { mergePages: false, pages: [n] });
        pages.push(cleanText(text[0] ?? ""));
        onPage?.(n, doc.numPages);
        // Let other requests (and the progress update) through between pages.
        await new Promise((resolve) => setImmediate(resolve));
      }
      return pages;
    } finally {
      await doc.loadingTask.destroy();
    }
  } catch (err) {
    throw new ExtractError("Could not read this PDF", { cause: err });
  }
}
