import { Notice, Platform, Plugin, TAbstractFile, TFile, normalizePath, requestUrl } from "obsidian";
import { HttpRequest, HttpResponse, RisorgiClient, SyncedNoteRecord } from "./client";
import {
  canonicalNoteMarkdown,
  formatNoteForRisorgi,
  formatRemoteNoteForObsidian,
  hashNotePayload,
  isPathInsideFolder,
  normalizeFolderPath,
  sanitizeFilename,
  shouldSyncPath,
} from "./markdown";
import { RisorgiSettingTab } from "./settings";

export type SyncMode = "one-way" | "two-way";

export interface RisorgiSettings {
  apiKey: string;
  syncMode: SyncMode;
  autoSync: boolean;
  pullIntervalMinutes: number;
  incomingFolder: string;
  pullRemoteEdits: boolean;
  syncDeletesToTrash: boolean;
  includeFolders: string;
  excludeFolders: string;
  syncedNotes: Record<string, SyncedNoteRecord>;
  dismissedRemoteIds: Record<string, true>;
  lastSyncedAt: string | null;
  lastPulledAt: string | null;
}

export interface PullSummary {
  created: number;
  updated: number;
  conflicts: number;
  unchanged: number;
  errors: number;
}

const DEFAULT_SETTINGS: RisorgiSettings = {
  apiKey: "",
  syncMode: "one-way",
  autoSync: true,
  pullIntervalMinutes: 5,
  incomingFolder: "Risorgi",
  pullRemoteEdits: true,
  syncDeletesToTrash: false,
  includeFolders: "",
  excludeFolders: "templates",
  syncedNotes: {},
  dismissedRemoteIds: {},
  lastSyncedAt: null,
  lastPulledAt: null,
};

async function obsidianHttp(req: HttpRequest): Promise<HttpResponse> {
  const res = await requestUrl({
    url: req.url,
    method: req.method,
    headers: req.headers,
    body: req.body,
    throw: false,
  });
  let parsed: unknown = null;
  try {
    parsed = res.json;
  } catch {
    parsed = null;
  }
  return { status: res.status, text: res.text, json: parsed };
}

function isoDateStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

function subtractOverlapSeconds(iso: string, seconds: number): string | undefined {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(Math.max(0, ms - seconds * 1000)).toISOString();
}

export default class RisorgiPlugin extends Plugin {
  settings: RisorgiSettings = { ...DEFAULT_SETTINGS, syncedNotes: {}, dismissedRemoteIds: {} };
  client!: RisorgiClient;

  private pendingTimers = new Map<string, number>();
  private suppressionTimers = new Map<string, number>();
  private suppressedPaths = new Set<string>();
  private inFlightPaths = new Map<string, Promise<void>>();
  private pullIntervalId: number | null = null;
  private startupPullTimer: number | null = null;
  private syncingVault = false;
  private pullingRemote = false;
  private statusEl: HTMLElement | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.client = new RisorgiClient(obsidianHttp, this.settings.apiKey);

    if (Platform.isDesktop) {
      this.statusEl = this.addStatusBarItem();
      this.setStatus("Risorgi ready");
    }

    this.addRibbonIcon("refresh-cw", "Sync vault with Risorgi", () => {
      void this.syncWholeVault(true);
    });

    this.addCommand({
      id: "sync-current-note",
      name: "Sync current note",
      callback: () => {
        const active = this.app.workspace.getActiveFile();
        if (active instanceof TFile && active.extension === "md") {
          void this.syncFileQueued(active, true);
        } else {
          new Notice("Open a Markdown note to sync it to Risorgi.");
        }
      },
    });

    this.addCommand({
      id: "sync-whole-vault",
      name: "Sync entire vault",
      callback: () => {
        void this.syncWholeVault(true);
      },
    });

    this.addCommand({
      id: "pull-remote-notes",
      name: "Pull notes",
      callback: () => {
        if (this.settings.syncMode !== "two-way") {
          new Notice("Switch sync mode to two-way in Risorgi plugin settings to pull notes from Risorgi.");
          return;
        }
        void this.pullFromRisorgi(true);
      },
    });

    this.addSettingTab(new RisorgiSettingTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(
        this.app.vault.on("create", (file) => {
          if (this.suppressedPaths.has(file.path)) return;
          if (this.settings.autoSync && this.isSyncableMarkdown(file)) {
            this.scheduleFile(file);
          }
        }),
      );

      this.refreshPullSchedule();
      if (this.settings.syncMode === "two-way" && this.settings.pullIntervalMinutes > 0 && this.settings.apiKey) {
        this.startupPullTimer = window.setTimeout(() => {
          this.startupPullTimer = null;
          void this.pullFromRisorgi(false);
        }, 5000);
      }
    });

    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (this.suppressedPaths.has(file.path)) return;
        if (this.settings.autoSync && this.isSyncableMarkdown(file)) {
          this.scheduleFile(file);
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        const prev = this.settings.syncedNotes[oldPath];
        if (prev) {
          delete this.settings.syncedNotes[oldPath];
          this.settings.syncedNotes[file.path] = prev;
          void this.saveSettings();
        }
        const pendingTimer = this.pendingTimers.get(oldPath);
        if (pendingTimer !== undefined) {
          window.clearTimeout(pendingTimer);
          this.pendingTimers.delete(oldPath);
        }
        if (this.suppressedPaths.has(file.path)) return;
        if (this.settings.autoSync && this.isSyncableMarkdown(file)) {
          this.scheduleFile(file);
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        const pendingTimer = this.pendingTimers.get(file.path);
        if (pendingTimer !== undefined) {
          window.clearTimeout(pendingTimer);
          this.pendingTimers.delete(file.path);
        }
        const existing = this.settings.syncedNotes[file.path];
        if (!existing) return;

        delete this.settings.syncedNotes[file.path];
        if (!this.settings.syncDeletesToTrash) {
          this.settings.dismissedRemoteIds[existing.id] = true;
        }
        void this.saveSettings();

        if (this.settings.syncDeletesToTrash && this.settings.apiKey) {
          void this.client.trashNote(existing.id).catch(() => {
            // Keep deletion quiet if offline; item remains safe in Risorgi.
          });
        }
      }),
    );
  }

  onunload(): void {
    for (const timer of this.pendingTimers.values()) {
      window.clearTimeout(timer);
    }
    this.pendingTimers.clear();
    for (const timer of this.suppressionTimers.values()) {
      window.clearTimeout(timer);
    }
    this.suppressionTimers.clear();
    this.suppressedPaths.clear();
    if (this.pullIntervalId !== null) {
      window.clearInterval(this.pullIntervalId);
      this.pullIntervalId = null;
    }
    if (this.startupPullTimer !== null) {
      window.clearTimeout(this.startupPullTimer);
      this.startupPullTimer = null;
    }
  }

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<RisorgiSettings> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(stored || {}),
      syncMode: stored?.syncMode === "two-way" ? "two-way" : "one-way",
      pullIntervalMinutes:
        typeof stored?.pullIntervalMinutes === "number" && stored.pullIntervalMinutes >= 0
          ? stored.pullIntervalMinutes
          : DEFAULT_SETTINGS.pullIntervalMinutes,
      incomingFolder: normalizeFolderPath(stored?.incomingFolder ?? DEFAULT_SETTINGS.incomingFolder),
      syncedNotes: { ...(stored?.syncedNotes || {}) },
      dismissedRemoteIds: { ...(stored?.dismissedRemoteIds || {}) },
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  refreshPullSchedule(): void {
    if (this.pullIntervalId !== null) {
      window.clearInterval(this.pullIntervalId);
      this.pullIntervalId = null;
    }
    if (this.settings.syncMode !== "two-way" || this.settings.pullIntervalMinutes <= 0) {
      return;
    }
    const intervalMs = Math.max(1, this.settings.pullIntervalMinutes) * 60 * 1000;
    this.pullIntervalId = window.setInterval(() => {
      if (this.settings.apiKey && this.settings.syncMode === "two-way") {
        void this.pullFromRisorgi(false);
      }
    }, intervalMs);
  }

  private setStatus(text: string): void {
    if (this.statusEl) this.statusEl.setText(text);
  }

  private getIncomingFolder(): string {
    return normalizeFolderPath(this.settings.incomingFolder);
  }

  private isSyncableMarkdown(file: TAbstractFile): file is TFile {
    const alwaysInclude = this.settings.syncMode === "two-way" ? this.getIncomingFolder() : undefined;
    return (
      file instanceof TFile &&
      file.extension === "md" &&
      shouldSyncPath(file.path, this.settings.includeFolders, this.settings.excludeFolders, alwaysInclude)
    );
  }

  private suppressPathBriefly(path: string): void {
    this.suppressedPaths.add(path);
    const prev = this.suppressionTimers.get(path);
    if (prev !== undefined) window.clearTimeout(prev);
    const timer = window.setTimeout(() => {
      this.suppressedPaths.delete(path);
      this.suppressionTimers.delete(path);
    }, 2500);
    this.suppressionTimers.set(path, timer);
  }

  private async ensureFolderExists(folderPath: string): Promise<void> {
    const normalized = normalizePath(folderPath);
    if (!normalized || normalized === "/") return;
    const parts = normalized.split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (!existing) {
        await this.app.vault.createFolder(current);
      }
    }
  }

  private uniquePathInFolder(folder: string, baseTitle: string): string {
    const safeName = sanitizeFilename(baseTitle);
    const baseDir = normalizePath(folder);
    const candidate = normalizePath(baseDir ? `${baseDir}/${safeName}.md` : `${safeName}.md`);
    if (!this.app.vault.getAbstractFileByPath(candidate)) {
      return candidate;
    }
    for (let idx = 2; idx < 200; idx += 1) {
      const alt = normalizePath(baseDir ? `${baseDir}/${safeName} (${idx}).md` : `${safeName} (${idx}).md`);
      if (!this.app.vault.getAbstractFileByPath(alt)) {
        return alt;
      }
    }
    return normalizePath(baseDir ? `${baseDir}/${safeName} (${Date.now()}).md` : `${safeName} (${Date.now()}).md`);
  }

  private uniqueConflictPath(file: TFile): string {
    const dir = file.parent && file.parent.path && file.parent.path !== "/" ? file.parent.path : "";
    const stamp = isoDateStamp();
    const base = `${file.basename} (Risorgi conflict ${stamp})`;
    const first = normalizePath(dir ? `${dir}/${base}.md` : `${base}.md`);
    if (!this.app.vault.getAbstractFileByPath(first)) return first;
    for (let idx = 2; idx < 100; idx += 1) {
      const alt = normalizePath(dir ? `${dir}/${base} ${idx}.md` : `${base} ${idx}.md`);
      if (!this.app.vault.getAbstractFileByPath(alt)) return alt;
    }
    return normalizePath(dir ? `${dir}/${base} ${Date.now()}.md` : `${base} ${Date.now()}.md`);
  }

  private scheduleFile(file: TFile): void {
    if (!this.settings.apiKey) return;
    const prev = this.pendingTimers.get(file.path);
    if (prev !== undefined) window.clearTimeout(prev);

    const timer = window.setTimeout(() => {
      this.pendingTimers.delete(file.path);
      void this.syncFileQueued(file, false);
    }, 3000);
    this.pendingTimers.set(file.path, timer);
  }

  private async syncFileQueued(
    file: TFile,
    announce: boolean,
  ): Promise<"created" | "updated" | "unchanged" | "skipped" | "error"> {
    const prior = this.inFlightPaths.get(file.path);
    if (prior) {
      await prior.catch(() => {});
    }
    let outcome: "created" | "updated" | "unchanged" | "skipped" | "error" = "skipped";
    const task = (async () => {
      outcome = await this.syncFile(file, announce);
    })();
    this.inFlightPaths.set(file.path, task);
    try {
      await task;
    } finally {
      if (this.inFlightPaths.get(file.path) === task) {
        this.inFlightPaths.delete(file.path);
      }
    }
    return outcome;
  }

  private async syncFile(
    file: TFile,
    announce: boolean,
  ): Promise<"created" | "updated" | "unchanged" | "skipped" | "error"> {
    if (!this.settings.apiKey) {
      if (announce) new Notice("Add your Risorgi connector key in plugin settings first.");
      return "skipped";
    }
    if (!this.isSyncableMarkdown(file)) return "skipped";

    const raw = await this.app.vault.cachedRead(file);
    if (!raw || !raw.trim()) return "skipped";

    const formatted = formatNoteForRisorgi(file.basename, raw);
    const hash = await hashNotePayload(formatted.markdown, formatted.tags);
    const existing = this.settings.syncedNotes[file.path];

    if (existing && existing.hash === hash) {
      if (announce) new Notice(`"${file.basename}" is already up to date in Risorgi.`);
      return "unchanged";
    }

    try {
      this.setStatus(`Risorgi: syncing ${file.basename}…`);
      const { record, action } = await this.client.syncNote({
        markdown: formatted.markdown,
        tags: formatted.tags,
        hash,
        existing,
      });
      this.settings.syncedNotes[file.path] = record;
      delete this.settings.dismissedRemoteIds[record.id];
      this.settings.lastSyncedAt = new Date().toISOString();
      await this.saveSettings();
      this.setStatus("Risorgi synced");
      if (announce) {
        new Notice(action === "updated" ? `Updated "${file.basename}" in Risorgi.` : `Synced "${file.basename}" to Risorgi.`);
      }
      return action;
    } catch (err) {
      this.setStatus("Risorgi sync error");
      if (announce) {
        const message = err instanceof Error ? err.message : String(err);
        new Notice(`Risorgi sync failed: ${message}`);
      }
      return "error";
    }
  }

  async pullFromRisorgi(announce: boolean): Promise<PullSummary> {
    const summary: PullSummary = { created: 0, updated: 0, conflicts: 0, unchanged: 0, errors: 0 };
    if (this.pullingRemote) return summary;
    if (!this.settings.apiKey) {
      if (announce) new Notice("Add your Risorgi connector key in plugin settings first.");
      return summary;
    }
    if (this.settings.syncMode !== "two-way") {
      return summary;
    }

    this.pullingRemote = true;
    try {
      this.setStatus("Risorgi: checking updates…");
      const updatedSince = this.settings.lastPulledAt
        ? subtractOverlapSeconds(this.settings.lastPulledAt, 60)
        : undefined;
      const remoteNotes = await this.client.listNotes({
        updatedSince,
        limit: updatedSince ? 200 : 500,
      });

      const idToPath = new Map<string, string>();
      for (const [path, rec] of Object.entries(this.settings.syncedNotes)) {
        if (rec?.id) idToPath.set(rec.id, path);
      }

      const incomingFolder = this.getIncomingFolder();
      let newestSeenMs = this.settings.lastPulledAt ? Date.parse(this.settings.lastPulledAt) : 0;
      let dirty = false;

      for (let i = 0; i < remoteNotes.length; i += 1) {
        const note = remoteNotes[i];
        const noteStamp = Date.parse(note.updated || note.created);
        if (Number.isFinite(noteStamp) && noteStamp > newestSeenMs) {
          newestSeenMs = noteStamp;
        }

        if (this.settings.dismissedRemoteIds[note.id]) {
          summary.unchanged += 1;
          continue;
        }

        const mappedPath = idToPath.get(note.id);
        if (mappedPath) {
          const record = this.settings.syncedNotes[mappedPath];
          const existing = this.app.vault.getAbstractFileByPath(mappedPath);
          if (!(existing instanceof TFile)) {
            delete this.settings.syncedNotes[mappedPath];
            this.settings.dismissedRemoteIds[note.id] = true;
            dirty = true;
            continue;
          }
          if (record?.remoteUpdated && note.updated && record.remoteUpdated === note.updated) {
            summary.unchanged += 1;
            continue;
          }
          if (!isPathInsideFolder(mappedPath, incomingFolder) && !this.settings.pullRemoteEdits) {
            summary.unchanged += 1;
            continue;
          }

          try {
            this.setStatus(`Risorgi: pulling ${i + 1}/${remoteNotes.length}`);
            const detail = await this.client.getNote(note.id);
            const remoteMarkdown = canonicalNoteMarkdown(detail.title, detail.text);
            const remoteHash = await hashNotePayload(remoteMarkdown, detail.tags);

            if (record && remoteHash === record.hash) {
              record.remoteUpdated = detail.updated || note.updated;
              dirty = true;
              summary.unchanged += 1;
              continue;
            }

            const localRaw = await this.app.vault.read(existing);
            const localFormatted = formatNoteForRisorgi(existing.basename, localRaw);
            const localHash = await hashNotePayload(localFormatted.markdown, localFormatted.tags);

            if (localHash === remoteHash) {
              this.settings.syncedNotes[mappedPath] = {
                id: detail.id,
                hash: remoteHash,
                tags: detail.tags,
                remoteUpdated: detail.updated || note.updated,
              };
              dirty = true;
              summary.unchanged += 1;
              continue;
            }

            if (record && localHash === record.hash) {
              const mergedContent = formatRemoteNoteForObsidian({
                title: detail.title,
                text: detail.text,
                tags: detail.tags,
                existingLocalRaw: localRaw,
              });
              const mergedFormatted = formatNoteForRisorgi(existing.basename, mergedContent);
              const mergedHash = await hashNotePayload(mergedFormatted.markdown, mergedFormatted.tags);
              this.suppressPathBriefly(existing.path);
              await this.app.vault.modify(existing, mergedContent);
              this.settings.syncedNotes[mappedPath] = {
                id: detail.id,
                hash: mergedHash,
                tags: mergedFormatted.tags,
                remoteUpdated: detail.updated || note.updated,
              };
              dirty = true;
              summary.updated += 1;
            } else {
              const conflictContent = formatRemoteNoteForObsidian({
                title: detail.title,
                text: detail.text,
                tags: detail.tags,
              });
              const conflictPath = this.uniqueConflictPath(existing);
              this.suppressPathBriefly(conflictPath);
              await this.app.vault.create(conflictPath, conflictContent);
              if (record) {
                record.remoteUpdated = detail.updated || note.updated;
                dirty = true;
              }
              summary.conflicts += 1;
              new Notice(
                `Sync conflict on "${existing.basename}": kept your local note and saved Risorgi's copy as "${conflictPath}".`,
              );
            }
          } catch {
            summary.errors += 1;
          }
          continue;
        }

        // New note in Risorgi -> create cleanly inside incomingFolder.
        try {
          this.setStatus(`Risorgi: pulling ${i + 1}/${remoteNotes.length}`);
          const detail = await this.client.getNote(note.id);
          if (!detail.text.trim() && (!detail.title.trim() || detail.title === "Untitled note")) {
            summary.unchanged += 1;
            continue;
          }
          await this.ensureFolderExists(incomingFolder);
          const targetPath = this.uniquePathInFolder(incomingFolder, detail.title);
          const content = formatRemoteNoteForObsidian({
            title: detail.title,
            text: detail.text,
            tags: detail.tags,
          });
          const basename = targetPath.slice(targetPath.lastIndexOf("/") + 1).replace(/\.md$/i, "");
          const formatted = formatNoteForRisorgi(basename, content);
          const hash = await hashNotePayload(formatted.markdown, formatted.tags);

          this.suppressPathBriefly(targetPath);
          await this.app.vault.create(targetPath, content);
          this.settings.syncedNotes[targetPath] = {
            id: detail.id,
            hash,
            tags: formatted.tags,
            remoteUpdated: detail.updated || note.updated,
          };
          idToPath.set(detail.id, targetPath);
          dirty = true;
          summary.created += 1;
        } catch {
          summary.errors += 1;
        }
      }

      if (summary.errors === 0) {
        this.settings.lastPulledAt = newestSeenMs > 0
          ? new Date(newestSeenMs).toISOString()
          : new Date().toISOString();
        dirty = true;
      }
      if (dirty) {
        this.settings.lastSyncedAt = new Date().toISOString();
        await this.saveSettings();
      }

      this.setStatus(
        summary.created + summary.updated > 0
          ? `Risorgi: ${summary.created + summary.updated} pulled`
          : "Risorgi synced",
      );

      if (announce) {
        const parts: string[] = [];
        if (summary.created > 0) parts.push(`${summary.created} downloaded`);
        if (summary.updated > 0) parts.push(`${summary.updated} updated`);
        if (summary.conflicts > 0) parts.push(`${summary.conflicts} conflict copies`);
        if (summary.errors > 0) parts.push(`${summary.errors} failed`);
        new Notice(`Risorgi pull finished: ${parts.join(", ") || "everything up to date"}.`);
      }
    } catch (err) {
      summary.errors += 1;
      this.setStatus("Risorgi sync error");
      if (announce) {
        const message = err instanceof Error ? err.message : String(err);
        new Notice(`Risorgi pull failed: ${message}`);
      }
    } finally {
      this.pullingRemote = false;
    }
    return summary;
  }

  async syncWholeVault(announce: boolean): Promise<void> {
    if (this.syncingVault) return;
    if (!this.settings.apiKey) {
      if (announce) new Notice("Add your Risorgi connector key in plugin settings first.");
      return;
    }

    this.syncingVault = true;
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    let errors = 0;

    try {
      const files = this.app.vault.getMarkdownFiles().filter((f) => this.isSyncableMarkdown(f));
      for (let i = 0; i < files.length; i += 1) {
        this.setStatus(`Risorgi: ${i + 1}/${files.length}`);
        const result = await this.syncFileQueued(files[i], false);
        if (result === "created") created += 1;
        else if (result === "updated") updated += 1;
        else if (result === "unchanged") unchanged += 1;
        else if (result === "error") errors += 1;
      }

      let pulled: PullSummary | null = null;
      if (this.settings.syncMode === "two-way") {
        pulled = await this.pullFromRisorgi(false);
        errors += pulled.errors;
      }

      const totalChanged = created + updated + (pulled ? pulled.created + pulled.updated : 0);
      this.setStatus(`Risorgi: ${totalChanged} synced`);
      if (announce) {
        const parts: string[] = [];
        if (created > 0) parts.push(`${created} uploaded`);
        if (updated > 0) parts.push(`${updated} updated remotely`);
        if (pulled && pulled.created > 0) parts.push(`${pulled.created} downloaded`);
        if (pulled && pulled.updated > 0) parts.push(`${pulled.updated} updated locally`);
        if (pulled && pulled.conflicts > 0) parts.push(`${pulled.conflicts} conflict copies`);
        if (parts.length === 0 && unchanged > 0) parts.push(`${unchanged} up to date`);
        if (errors > 0) parts.push(`${errors} failed`);
        new Notice(`Risorgi sync finished: ${parts.join(", ") || "no notes to sync"}.`);
      }
    } finally {
      this.syncingVault = false;
    }
  }
}
