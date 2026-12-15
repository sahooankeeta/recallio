/** Port for object storage (PDF files). */
export interface Storage {
  /** Absolute, time-limited download URL for the browser. */
  signedDownloadUrl(path: string, expiresIn?: number): Promise<string>;
  download(path: string): Promise<Uint8Array>;
  delete(path: string): Promise<void>;
}

export class StorageError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(`Storage request failed (${status}): ${message}`);
    this.name = "StorageError";
  }
}

export interface SupabaseStorageOptions {
  url: string;
  secretKey: string;
  bucket: string;
  fetch?: typeof fetch;
}

/** Supabase Storage REST API client, authenticated with the secret key (server-side only). */
export class SupabaseStorage implements Storage {
  private readonly base: string;
  private readonly secretKey: string;
  private readonly bucket: string;
  private readonly fetchFn: typeof fetch;

  constructor(opts: SupabaseStorageOptions) {
    this.base = `${opts.url.replace(/\/+$/, "")}/storage/v1`;
    this.secretKey = opts.secretKey;
    this.bucket = opts.bucket;
    this.fetchFn = opts.fetch ?? fetch;
  }

  async signedDownloadUrl(path: string, expiresIn = 3600): Promise<string> {
    const res = await this.request("POST", `/object/sign/${this.bucket}/${encodePath(path)}`, { expiresIn });
    const body = (await res.json()) as { signedURL?: string };
    if (!body.signedURL) throw new StorageError(res.status, "response missing signedURL");
    return `${this.base}${body.signedURL}`;
  }

  async download(path: string): Promise<Uint8Array> {
    const res = await this.request("GET", `/object/${this.bucket}/${encodePath(path)}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async delete(path: string): Promise<void> {
    await this.request("DELETE", `/object/${this.bucket}`, { prefixes: [path] });
  }

  private async request(method: string, route: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = {
      apikey: this.secretKey,
      Authorization: `Bearer ${this.secretKey}`,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await this.fetchFn(`${this.base}${route}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new StorageError(res.status, await errorMessage(res));
    return res;
  }
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

async function errorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const j = JSON.parse(text) as { message?: string; error?: string };
    return j.message ?? j.error ?? (text || res.statusText);
  } catch {
    return text || res.statusText;
  }
}
