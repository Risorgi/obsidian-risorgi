export interface HttpRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

export interface HttpResponse {
  status: number;
  text: string;
  json: unknown;
}

export type HttpRequestFn = (request: HttpRequest) => Promise<HttpResponse>;

export interface SyncedNoteRecord {
  id: string;
  hash: string;
  tags: string[];
}

export class RisorgiApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "RisorgiApiError";
    this.status = status;
    this.code = code;
  }
}

export const DEFAULT_MCP_ENDPOINT = "https://www.risorgi.com/mcp";
const KEY_PATTERN = /^rsg_[0-9a-f]{64}$/;

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export class RisorgiClient {
  private readonly http: HttpRequestFn;
  private readonly endpoint: string;
  private apiKey: string;
  private rpcId = 1;

  constructor(http: HttpRequestFn, apiKey: string, endpoint = DEFAULT_MCP_ENDPOINT) {
    this.http = http;
    this.apiKey = apiKey.trim();
    this.endpoint = endpoint.trim() || DEFAULT_MCP_ENDPOINT;
  }

  setApiKey(nextKey: string): void {
    this.apiKey = nextKey.trim();
  }

  private requireKey(): string {
    if (!KEY_PATTERN.test(this.apiKey)) {
      throw new RisorgiApiError(
        401,
        "invalid_key",
        "Paste a valid Risorgi connector key (starts with rsg_) in plugin settings.",
      );
    }
    return this.apiKey;
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const key = this.requireKey();
    const res = await this.http({
      url: this.endpoint,
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.rpcId++,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });

    if (res.status === 401) {
      throw new RisorgiApiError(
        401,
        "unauthenticated",
        "Your Risorgi connector key is invalid or revoked. Create a new key in Risorgi Integrations.",
      );
    }
    if (res.status === 429) {
      throw new RisorgiApiError(429, "rate_limited", "Too many sync requests. Try again in a moment.");
    }
    if (res.status < 200 || res.status >= 300) {
      throw new RisorgiApiError(res.status, `http_${res.status}`, `Risorgi returned HTTP ${res.status}.`);
    }

    const payload = asObject(res.json);
    const rpcErr = asObject(payload?.error);
    if (rpcErr) {
      const msg = typeof rpcErr.message === "string" ? rpcErr.message : "Risorgi connector error.";
      throw new RisorgiApiError(500, "rpc_error", msg);
    }

    const result = asObject(payload?.result);
    const content = Array.isArray(result?.content) ? result.content : [];
    const first = asObject(content[0]);
    const text = typeof first?.text === "string" ? first.text : "";

    if (result?.isError === true) {
      const lower = text.toLowerCase();
      if (lower.includes("no item with that id")) {
        throw new RisorgiApiError(404, "not_found", text);
      }
      if (lower.includes("not allowed")) {
        throw new RisorgiApiError(
          403,
          "not_allowed",
          "Enable Save new memories and Organize and connect in Risorgi Integrations to sync notes.",
        );
      }
      throw new RisorgiApiError(400, "tool_refused", text || "Risorgi refused this request.");
    }

    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  async testConnection(): Promise<{ itemCount: number }> {
    const items = await this.callTool("list_items", { library: "personal", limit: 1 });
    return { itemCount: Array.isArray(items) ? items.length : 0 };
  }

  async syncNote(params: {
    markdown: string;
    tags: string[];
    hash: string;
    existing?: SyncedNoteRecord;
  }): Promise<{ record: SyncedNoteRecord; action: "created" | "updated" }> {
    if (!params.existing) {
      const created = await this.createNote(params.markdown, params.tags, params.hash);
      return { record: created, action: "created" };
    }

    try {
      const updated = await this.updateNoteInPlace(params.existing, params.markdown, params.tags, params.hash);
      return { record: updated, action: "updated" };
    } catch (err) {
      // If the note was deleted or trashed inside Risorgi, recreate it cleanly.
      if (err instanceof RisorgiApiError && err.code === "not_found") {
        const recreated = await this.createNote(params.markdown, params.tags, params.hash);
        return { record: recreated, action: "created" };
      }
      throw err;
    }
  }

  private async createNote(
    markdown: string,
    tags: string[],
    hash: string,
  ): Promise<SyncedNoteRecord> {
    const args: Record<string, unknown> = { content: markdown, library: "personal" };
    if (tags.length > 0) args.tags = tags;

    const reply = asObject(await this.callTool("add_item", args));
    const id = typeof reply?.id === "string" ? reply.id : "";
    if (!id) {
      throw new RisorgiApiError(500, "unexpected_response", "Risorgi did not return the created note ID.");
    }
    return { id, hash, tags };
  }

  private async updateNoteInPlace(
    existing: SyncedNoteRecord,
    markdown: string,
    tags: string[],
    hash: string,
  ): Promise<SyncedNoteRecord> {
    await this.callTool("update_item", { id: existing.id, content: markdown });

    const existingLower = new Set((existing.tags || []).map((t) => t.toLowerCase()));
    const addedTags = tags.filter((t) => !existingLower.has(t.toLowerCase()));
    if (addedTags.length > 0) {
      try {
        await this.callTool("add_tags", { id: existing.id, tags: addedTags });
      } catch {
        // Keep the note update intact if tag syncing fails.
      }
    }
    return { id: existing.id, hash, tags };
  }

  async trashNote(entityId: string): Promise<void> {
    try {
      await this.callTool("trash_item", { id: entityId });
    } catch (err) {
      if (err instanceof RisorgiApiError && err.code === "not_found") return;
      throw err;
    }
  }
}
