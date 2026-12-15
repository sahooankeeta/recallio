import { extractText, getDocumentProxy } from "unpdf";

/** The PDF could not be read (corrupt, encrypted, ...). */
export class ExtractError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ExtractError";
  }
}

/** Text of each page, in order (index 0 = page 1). */
export async function extractPages(pdf: Uint8Array): Promise<string[]> {
  try {
    const doc = await getDocumentProxy(pdf);
    try {
      const { text } = await extractText(doc, { mergePages: false });
      return text;
    } finally {
      await doc.loadingTask.destroy();
    }
  } catch (err) {
    throw new ExtractError("Could not read this PDF", { cause: err });
  }
}
