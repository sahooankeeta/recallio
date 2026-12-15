// Retrieval playground: see real cosine distances between your questions and a PDF's chunks.
//
//   npm run playground -- path/to/file.pdf "first question" "an off-topic question" ...
//
// It extracts and chunks the PDF, embeds the chunks with Gemini (cached in .playground-cache/,
// so a second run for the same PDF costs only the question embeddings), then asks Postgres
// (pgvector's <=> operator) for the distance from each question to every chunk.
// Nothing is written to the database.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Prisma } from "../src/generated/prisma/client.js";
import { prisma } from "../src/db.js";
import { env } from "../src/env.js";
import { createLLM } from "../src/llm.js";
import { chunkPages } from "../src/rag/chunking.js";
import { extractPages } from "../src/rag/extract.js";
import { toVectorLiteral } from "../src/rag/vectors.js";

const SHOW = 8;

const [pdfPath, ...questions] = process.argv.slice(2);
if (!pdfPath || questions.length === 0) {
  console.error('Usage: npm run playground -- <file.pdf> "question" ["another question" ...]');
  process.exit(1);
}

const bytes = new Uint8Array(readFileSync(pdfPath));
const chunks = chunkPages(await extractPages(bytes));
console.log(`${pdfPath}: ${chunks.length} chunks\n`);
if (chunks.length === 0) process.exit(0);

const llm = createLLM();
const cacheDir = ".playground-cache";
// Keyed on the chunk texts and the model, so a different PDF, chunker or model re-embeds.
// (Not on `bytes`: the PDF parser takes over that buffer and leaves it empty.)
const cacheKey = createHash("sha256")
  .update(env.GEMINI_EMBED_MODEL)
  .update(JSON.stringify(chunks.map((c) => c.text)))
  .digest("hex")
  .slice(0, 16);
const cacheFile = `${cacheDir}/${cacheKey}.json`;
let chunkVecs: number[][];
if (existsSync(cacheFile)) {
  chunkVecs = JSON.parse(readFileSync(cacheFile, "utf8"));
} else {
  chunkVecs = await llm.embed(chunks.map((c) => c.text), "document");
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(chunkVecs));
}
const questionVecs = await llm.embed(questions, "query");

// Every chunk vector as an inline table, so pgvector does the maths without touching `chunks`.
const table = Prisma.join(chunkVecs.map((v, i) => Prisma.sql`(${i}, ${toVectorLiteral(v)}::vector)`));

for (const [qi, question] of questions.entries()) {
  const q = toVectorLiteral(questionVecs[qi]!);
  const rows = await prisma.$queryRaw<Array<{ i: number; distance: number }>>(Prisma.sql`
    SELECT i, embedding <=> ${q}::vector AS distance
    FROM (VALUES ${table}) AS t(i, embedding)
    ORDER BY distance`);

  const all = rows.map((r) => r.distance);
  console.log(`Q: ${question}`);
  console.log(
    `   distances over all ${all.length} chunks: best ${all[0]!.toFixed(3)}, ` +
      `median ${all[Math.floor(all.length / 2)]!.toFixed(3)}, worst ${all.at(-1)!.toFixed(3)}`,
  );
  for (const r of rows.slice(0, SHOW)) {
    const c = chunks[r.i]!;
    const pages = c.pageStart === c.pageEnd ? `p${c.pageStart}` : `p${c.pageStart}-${c.pageEnd}`;
    console.log(`   ${r.distance.toFixed(3)}  ${pages.padEnd(7)} ${c.text.slice(0, 90).replace(/\s+/g, " ")}…`);
  }
  console.log();
}

await prisma.$disconnect();
