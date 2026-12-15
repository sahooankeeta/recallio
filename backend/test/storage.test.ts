import { describe, expect, it } from "vitest";
import { StorageError, SupabaseStorage } from "../src/storage.js";

type Call = { url: string; init: RequestInit };

function makeStorage(respond: () => Response, url = "https://proj.supabase.co/") {
  const calls: Call[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond();
  }) as typeof fetch;
  const storage = new SupabaseStorage({
    url,
    secretKey: "sb_secret_test",
    bucket: "pdfs",
    fetch: fakeFetch,
  });
  return { storage, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("SupabaseStorage", () => {
  it("signs download with secret key", async () => {
    const { storage, calls } = makeStorage(() => json({ signedURL: "/object/sign/pdfs/a/b.pdf?token=t" }));
    await storage.signedDownloadUrl("a/b c.pdf", 120);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://proj.supabase.co/storage/v1/object/sign/pdfs/a/b%20c.pdf");
    expect(calls[0]!.init.method).toBe("POST");
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get("apikey")).toBe("sb_secret_test");
    expect(headers.get("authorization")).toBe("Bearer sb_secret_test");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ expiresIn: 120 });
  });

  it("defaults expiresIn to 3600", async () => {
    const { storage, calls } = makeStorage(() => json({ signedURL: "/object/sign/pdfs/a?token=t" }));
    await storage.signedDownloadUrl("a");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ expiresIn: 3600 });
  });

  it("download url is absolute", async () => {
    const { storage } = makeStorage(() => json({ signedURL: "/object/sign/pdfs/a/b.pdf?token=t" }));
    expect(await storage.signedDownloadUrl("a/b.pdf")).toBe(
      "https://proj.supabase.co/storage/v1/object/sign/pdfs/a/b.pdf?token=t",
    );
  });

  it("downloads bytes", async () => {
    const { storage, calls } = makeStorage(() => new Response(new Uint8Array([1, 2, 3])));
    const bytes = await storage.download("a/b.pdf");
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(calls[0]!.url).toBe("https://proj.supabase.co/storage/v1/object/pdfs/a/b.pdf");
    expect(calls[0]!.init.method ?? "GET").toBe("GET");
  });

  it("deletes via prefixes", async () => {
    const { storage, calls } = makeStorage(() => json([]));
    await storage.delete("a/b.pdf");
    expect(calls[0]!.url).toBe("https://proj.supabase.co/storage/v1/object/pdfs");
    expect(calls[0]!.init.method).toBe("DELETE");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ prefixes: ["a/b.pdf"] });
  });

  it("non-2xx throws StorageError", async () => {
    const { storage } = makeStorage(() => json({ message: "Object not found", error: "not_found" }, 404));
    const err = await storage.download("x/y.pdf").catch((e) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect(err.status).toBe(404);
    expect(err.message).toContain("Object not found");
    expect(err.message).not.toContain("sb_secret_test");
  });
});
