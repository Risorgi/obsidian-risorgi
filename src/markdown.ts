export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function splitFolderList(raw: string): string[] {
  return String(raw || "")
    .split(/[\n,]/)
    .map((segment) => segment.trim().replace(/^\/+|\/+$/g, ""))
    .filter(Boolean);
}

export function shouldSyncPath(path: string, includeRaw: string, excludeRaw: string): boolean {
  const clean = path.replace(/^\/+/, "");
  const excludes = splitFolderList(excludeRaw);
  for (const ex of excludes) {
    if (clean === ex || clean.startsWith(`${ex}/`)) return false;
  }
  const includes = splitFolderList(includeRaw);
  if (includes.length === 0) return true;
  return includes.some((inc) => clean === inc || clean.startsWith(`${inc}/`));
}

function cleanTag(raw: string): string {
  return raw.trim().replace(/^["'#]+|["']+$/g, "").trim();
}

export function dedupeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of tags) {
    const tag = cleanTag(raw);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(tag);
    }
    if (unique.length >= 12) break;
  }
  return unique;
}

export function extractFrontmatterTags(markdown: string): string[] {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  if (!match) return [];
  const block = match[1];
  const collected: string[] = [];

  const inline = /^tags:\s*\[([^\]]*)\]/m.exec(block);
  if (inline) {
    for (const part of inline[1].split(",")) {
      const t = cleanTag(part);
      if (t) collected.push(t);
    }
  } else {
    const list = /^tags:\s*\r?\n((?:[ \t]*-[ \t]+.+\r?\n?)+)/m.exec(block);
    if (list) {
      for (const line of list[1].split(/\r?\n/)) {
        const t = cleanTag(line.replace(/^[ \t]*-[ \t]+/, ""));
        if (t) collected.push(t);
      }
    } else {
      const single = /^tags:\s*([^\r\n[\]]+)$/m.exec(block);
      if (single) {
        for (const part of single[1].split(",")) {
          const t = cleanTag(part);
          if (t) collected.push(t);
        }
      }
    }
  }

  return dedupeTags(collected);
}

export function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
}

export function canonicalNoteMarkdown(title: string, rawBody: string): string {
  const body = stripFrontmatter(rawBody);
  const cleanTitle = title.trim() || "Untitled note";
  const hasTopHeading = /^#\s+\S/.test(body);
  if (hasTopHeading) return body;
  if (!body || body === cleanTitle) return `# ${cleanTitle}`;
  return `# ${cleanTitle}\n\n${body}`;
}

export function formatNoteForRisorgi(
  basename: string,
  rawContent: string,
): { markdown: string; tags: string[] } {
  const markdown = canonicalNoteMarkdown(basename, rawContent);
  const tags = extractFrontmatterTags(rawContent);
  return { markdown, tags };
}

export async function hashNotePayload(markdown: string, tags: string[]): Promise<string> {
  const normalizedTags = dedupeTags(tags)
    .map((t) => t.toLowerCase())
    .sort()
    .join(",");
  return await sha256Hex(`${markdown.trim()}\n::${normalizedTags}`);
}
