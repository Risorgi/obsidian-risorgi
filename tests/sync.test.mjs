import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: ["src/markdown.ts", "src/client.ts"],
  outdir: ".test-out",
  bundle: true,
  format: "esm",
  platform: "node",
  write: true,
});
assert.equal(bundled.errors.length, 0);

const md = await import("../.test-out/markdown.js");
const { RisorgiClient, RisorgiApiError } = await import("../.test-out/client.js");

const VALID_KEY = "rsg_" + "a".repeat(64);

function mcpOk(id, value) {
  return {
    status: 200,
    text: "",
    json: {
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
        isError: false,
      },
    },
  };
}

function mcpErr(id, text) {
  return {
    status: 200,
    text: "",
    json: {
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text }],
        isError: true,
      },
    },
  };
}

test("markdown formatting strips frontmatter, preserves tags, and sets heading", async () => {
  const raw = [
    "---",
    "tags: [Strategy, #product, strategy]",
    "created: 2026-12-21",
    "---",
    "",
    "Keep the interface calm and fast.",
  ].join("\n");

  const out = md.formatNoteForRisorgi("Calm software", raw);
  assert.equal(out.markdown, "# Calm software\n\nKeep the interface calm and fast.");
  assert.deepEqual(out.tags, ["Strategy", "product"]);

  const blockList = "---\ntags:\n  - travel\n  - lisbon\n---\n# Already titled\n\nBody text";
  const out2 = md.formatNoteForRisorgi("Ignored filename", blockList);
  assert.equal(out2.markdown, "# Already titled\n\nBody text");
  assert.deepEqual(out2.tags, ["travel", "lisbon"]);

  const h1 = await md.hashNotePayload(out.markdown, ["Strategy", "product"]);
  const h2 = await md.hashNotePayload(out.markdown, ["PRODUCT", "strategy"]);
  assert.equal(h1, h2);
});

test("folder include and exclude rules behave predictably", () => {
  assert.equal(md.shouldSyncPath("Notes/hello.md", "", "templates"), true);
  assert.equal(md.shouldSyncPath("templates/daily.md", "", "templates"), false);
  assert.equal(md.shouldSyncPath("Projects/Risorgi/plan.md", "Projects, Research", "templates"), true);
  assert.equal(md.shouldSyncPath("Journal/day1.md", "Projects, Research", "templates"), false);
  assert.equal(md.shouldSyncPath("Projects/templates/note.md", "Projects", "Projects/templates"), false);
});

test("one-way MCP sync lifecycle: testConnection -> add_item -> update_item -> recreate -> trash_item", async () => {
  const calls = [];
  let nextId = 1;
  let forceMissingOnce = false;

  const mockHttp = async (req) => {
    assert.equal(req.url, "https://www.risorgi.com/mcp");
    assert.equal(req.headers.Authorization, `Bearer ${VALID_KEY}`);
    const body = JSON.parse(req.body);
    const { name, arguments: args } = body.params;
    calls.push({ name, args });

    if (name === "list_items") {
      return mcpOk(body.id, [{ id: "existing-1", kind: "note", title: "Saved in ChatGPT" }]);
    }
    if (name === "add_item") {
      const id = `00000000-0000-4000-8000-00000000000${nextId++}`;
      return mcpOk(body.id, { id, kind: "note", title: "Draft" });
    }
    if (name === "update_item") {
      if (forceMissingOnce) {
        forceMissingOnce = false;
        return mcpErr(body.id, "No item with that id.");
      }
      return mcpOk(body.id, { id: args.id, kind: "note", title: "Updated" });
    }
    if (name === "add_tags") {
      return mcpOk(body.id, { id: args.id, tags: args.tags });
    }
    if (name === "trash_item") {
      return mcpOk(body.id, { trashed: args.id });
    }
    return mcpErr(body.id, `Unknown tool: ${name}`);
  };

  const client = new RisorgiClient(mockHttp, VALID_KEY);

  // 0. Test connection
  const conn = await client.testConnection();
  assert.equal(conn.itemCount, 1);

  // 1. First sync creates note
  const first = await client.syncNote({
    markdown: "# Draft\n\nVersion 1",
    tags: ["ideas"],
    hash: "h1",
  });
  assert.equal(first.action, "created");
  assert.equal(first.record.id, "00000000-0000-4000-8000-000000000001");

  // 2. Edit updates same note in place and adds new tags
  const second = await client.syncNote({
    markdown: "# Draft\n\nVersion 2",
    tags: ["ideas", "shipped"],
    hash: "h2",
    existing: first.record,
  });
  assert.equal(second.action, "updated");
  assert.equal(second.record.id, first.record.id);
  const updateCall = calls.find((c) => c.name === "update_item");
  assert.equal(updateCall.args.content, "# Draft\n\nVersion 2");
  const tagCall = calls.find((c) => c.name === "add_tags");
  assert.deepEqual(tagCall.args.tags, ["shipped"]);

  // 3. Deleted remotely in Risorgi -> update_item returns "No item with that id." -> recreates cleanly
  forceMissingOnce = true;
  const third = await client.syncNote({
    markdown: "# Draft\n\nVersion 3",
    tags: ["ideas"],
    hash: "h3",
    existing: second.record,
  });
  assert.equal(third.action, "created");
  assert.equal(third.record.id, "00000000-0000-4000-8000-000000000002");

  // 4. Optional delete calls trash_item
  await client.trashNote(third.record.id);
  const trashCall = calls.find((c) => c.name === "trash_item");
  assert.equal(trashCall.args.id, third.record.id);
});

test("invalid key and disabled AI permissions give clear human guidance", async () => {
  const badClient = new RisorgiClient(async () => ({ status: 200, text: "", json: {} }), "not-a-key");
  await assert.rejects(() => badClient.testConnection(), (err) => {
    assert.ok(err instanceof RisorgiApiError);
    assert.match(err.message, /rsg_/);
    return true;
  });

  const deniedClient = new RisorgiClient(async (req) => {
    const body = JSON.parse(req.body);
    return mcpErr(body.id, "That is not allowed. The user can allow it in Risorgi, in Settings, under AI apps.");
  }, VALID_KEY);

  await assert.rejects(
    () => deniedClient.syncNote({ markdown: "# Hi", tags: [], hash: "h" }),
    (err) => {
      assert.ok(err instanceof RisorgiApiError);
      assert.equal(err.code, "not_allowed");
      assert.match(err.message, /Risorgi Integrations/);
      return true;
    },
  );
});
