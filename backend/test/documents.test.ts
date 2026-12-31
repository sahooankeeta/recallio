import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import { env } from "../src/env.js";
import type { FakeStorage } from "./fakes.js";
import { createTestUser, testApp, type TestUser } from "./helpers.js";

let app: FastifyInstance;
let storage: FakeStorage;

beforeAll(async () => {
  ({ app, storage } = await testApp());
});
afterAll(async () => {
  await app.close();
});

const bearer = (user: TestUser) => ({ authorization: `Bearer ${user.token}` });

function uploadUrl(user: TestUser, body: Record<string, unknown>) {
  return app.inject({ method: "POST", url: "/documents/upload-url", headers: bearer(user), payload: body });
}

const pdf = (fingerprint = "1700000000000-1234-notes.pdf") => ({ name: "notes.pdf", size: 1234, fingerprint });

describe("documents routes", () => {
  it("upload-url creates pending document with path userId/docId.pdf", async () => {
    const user = await createTestUser();
    const res = await uploadUrl(user, pdf());
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.bucket).toBe(env.SUPABASE_BUCKET);
    expect(body.path).toBe(`${user.id}/${body.document_id}.pdf`);

    const doc = await prisma.document.findUniqueOrThrow({ where: { id: body.document_id } });
    expect(doc.userId).toBe(user.id);
    expect(doc.status).toBe("pending_upload");
    expect(doc.storagePath).toBe(body.path);
    expect(doc.sizeBytes).toBe(1234);
    expect(doc.name).toBe("notes.pdf");

    const get = await app.inject({ method: "GET", url: `/documents/${body.document_id}`, headers: bearer(user) });
    expect(get.statusCode).toBe(200);
    expect(get.json()).toEqual({
      id: body.document_id,
      name: "notes.pdf",
      size_bytes: 1234,
      pages: null,
      pages_read: 0,
      status: "pending_upload",
      error: null,
      created_at: doc.createdAt.toISOString(),
      quiz_status: "none",
      question_count: 0,
      embed_status: "none",
      chunks_total: 0,
      chunks_embedded: 0,
    });
  });

  it("rejects non-pdf and >20MB with 422", async () => {
    const user = await createTestUser();
    const notPdf = await uploadUrl(user, { ...pdf(), name: "notes.docx" });
    expect(notPdf.statusCode).toBe(422);
    expect(typeof notPdf.json().detail).toBe("string");

    const tooBig = await uploadUrl(user, { ...pdf(), size: env.MAX_UPLOAD_BYTES + 1 });
    expect(tooBig.statusCode).toBe(422);
    expect(typeof tooBig.json().detail).toBe("string");

    // Upper-case extension is fine; exactly the max is fine.
    const upper = await uploadUrl(user, { ...pdf("fp-upper"), name: "NOTES.PDF", size: env.MAX_UPLOAD_BYTES });
    expect(upper.statusCode).toBe(200);

    expect(await prisma.document.count({ where: { userId: user.id } })).toBe(1);
  });

  it("rejects size <= 0 and malformed bodies with 422", async () => {
    const user = await createTestUser();
    for (const body of [
      { ...pdf(), size: 0 },
      { ...pdf(), size: -5 },
      { ...pdf(), size: 1.5 },
      { name: "notes.pdf", size: 10 },
      {},
    ]) {
      const res = await uploadUrl(user, body);
      expect(res.statusCode).toBe(422);
      expect(typeof res.json().detail).toBe("string");
    }
    expect(await prisma.document.count({ where: { userId: user.id } })).toBe(0);
  });

  it("same fingerprint reuses pending document and path", async () => {
    const user = await createTestUser();
    const first = (await uploadUrl(user, pdf())).json();
    const second = (await uploadUrl(user, pdf())).json();
    expect(second).toEqual(first);
    expect(await prisma.document.count({ where: { userId: user.id } })).toBe(1);

    // Another user with the same fingerprint gets their own document.
    const other = await createTestUser();
    const theirs = (await uploadUrl(other, pdf())).json();
    expect(theirs.document_id).not.toBe(first.document_id);
    expect(theirs.path).toBe(`${other.id}/${theirs.document_id}.pdf`);
  });

  it("same fingerprint after upload finished creates a new document", async () => {
    const user = await createTestUser();
    const first = (await uploadUrl(user, pdf())).json();
    await prisma.document.update({ where: { id: first.document_id }, data: { status: "ready" } });
    const second = (await uploadUrl(user, pdf())).json();
    expect(second.document_id).not.toBe(first.document_id);
    expect(second.path).not.toBe(first.path);
    expect(await prisma.document.count({ where: { userId: user.id } })).toBe(2);
  });

  it("another user's document is 404 for get, file-url and delete; non-UUID id is 404", async () => {
    const owner = await createTestUser();
    const intruder = await createTestUser();
    const { document_id } = (await uploadUrl(owner, pdf())).json();
    await prisma.document.update({ where: { id: document_id }, data: { status: "ready" } });

    for (const [method, url] of [
      ["GET", `/documents/${document_id}`],
      ["GET", `/documents/${document_id}/file-url`],
      ["DELETE", `/documents/${document_id}`],
      ["GET", "/documents/not-a-uuid"],
      ["GET", "/documents/not-a-uuid/file-url"],
      ["DELETE", "/documents/not-a-uuid"],
    ] as const) {
      const res = await app.inject({ method, url, headers: bearer(intruder) });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
      expect(res.json()).toEqual({ detail: "Document not found" });
    }
    expect(await prisma.document.count({ where: { id: document_id } })).toBe(1);
    expect(storage.deleted).not.toContain(`${owner.id}/${document_id}.pdf`);

    const list = await app.inject({ method: "GET", url: "/documents", headers: bearer(intruder) });
    expect(list.json()).toEqual([]);
  });

  it("file-url is 409 unless processing or ready, else returns a signed url", async () => {
    const user = await createTestUser();
    const { document_id, path } = (await uploadUrl(user, pdf())).json();
    const url = `/documents/${document_id}/file-url`;

    const pending = await app.inject({ method: "GET", url, headers: bearer(user) });
    expect(pending.statusCode).toBe(409);

    await prisma.document.update({ where: { id: document_id }, data: { status: "ready" } });
    const ready = await app.inject({ method: "GET", url, headers: bearer(user) });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({ url: await storage.signedDownloadUrl(path) });
  });

  it("list returns the user's documents newest first", async () => {
    const user = await createTestUser();
    const a = (await uploadUrl(user, pdf("fp-a"))).json();
    const b = (await uploadUrl(user, pdf("fp-b"))).json();
    await prisma.document.update({ where: { id: a.document_id }, data: { createdAt: new Date(Date.now() - 60_000) } });
    const res = await app.inject({ method: "GET", url: "/documents", headers: bearer(user) });
    expect(res.statusCode).toBe(200);
    expect(res.json().map((d: { id: string }) => d.id)).toEqual([b.document_id, a.document_id]);
  });

  it("list removes pending documents older than 24h and their files", async () => {
    const user = await createTestUser();
    const old = (await uploadUrl(user, pdf("fp-old"))).json();
    const recent = (await uploadUrl(user, pdf("fp-recent"))).json();
    const oldReady = (await uploadUrl(user, pdf("fp-old-ready"))).json();
    const hours = (h: number) => new Date(Date.now() - h * 3600_000);
    await prisma.document.update({ where: { id: old.document_id }, data: { createdAt: hours(25) } });
    await prisma.document.update({ where: { id: recent.document_id }, data: { createdAt: hours(1) } });
    await prisma.document.update({
      where: { id: oldReady.document_id },
      data: { createdAt: hours(48), status: "ready" },
    });

    const res = await app.inject({ method: "GET", url: "/documents", headers: bearer(user) });
    expect(res.statusCode).toBe(200);
    const ids = res.json().map((d: { id: string }) => d.id);
    expect(ids).toEqual([recent.document_id, oldReady.document_id]);
    expect(await prisma.document.count({ where: { id: old.document_id } })).toBe(0);
    expect(storage.deleted).toContain(old.path);
    expect(storage.deleted).not.toContain(recent.path);
    expect(storage.deleted).not.toContain(oldReady.path);
  });

  it("list still cleans up when the storage delete fails", async () => {
    const failing = await testApp();
    failing.storage.delete = async () => {
      throw new Error("storage down");
    };
    const user = await createTestUser();
    const old = (
      await failing.app.inject({
        method: "POST",
        url: "/documents/upload-url",
        headers: bearer(user),
        payload: pdf("fp-old"),
      })
    ).json();
    await prisma.document.update({
      where: { id: old.document_id },
      data: { createdAt: new Date(Date.now() - 25 * 3600_000) },
    });
    const res = await failing.app.inject({ method: "GET", url: "/documents", headers: bearer(user) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
    expect(await prisma.document.count({ where: { id: old.document_id } })).toBe(0);
    await failing.app.close();
  });

  it("delete removes storage object and chunks", async () => {
    const user = await createTestUser();
    const { document_id, path } = (await uploadUrl(user, pdf())).json();
    storage.put(path, new Uint8Array([1, 2, 3]));
    await prisma.chunk.create({
      data: { documentId: document_id, index: 0, pageStart: 1, pageEnd: 1, text: "hello" },
    });

    const res = await app.inject({ method: "DELETE", url: `/documents/${document_id}`, headers: bearer(user) });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    expect(storage.deleted).toContain(path);
    expect(storage.files.has(path)).toBe(false);
    expect(await prisma.document.count({ where: { id: document_id } })).toBe(0);
    expect(await prisma.chunk.count({ where: { documentId: document_id } })).toBe(0);

    const again = await app.inject({ method: "GET", url: `/documents/${document_id}`, headers: bearer(user) });
    expect(again.statusCode).toBe(404);
  });

  it("routes require auth", async () => {
    const res = await app.inject({ method: "GET", url: "/documents" });
    expect(res.statusCode).toBe(401);
  });
});
