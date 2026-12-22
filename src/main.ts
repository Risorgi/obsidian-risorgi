import { Notice, Platform, Plugin, TAbstractFile, TFile, requestUrl } from "obsidian";
import { HttpRequest, HttpResponse, RisorgiClient, SyncedNoteRecord } from "./client";
import { formatNoteForRisorgi, hashNotePayload, shouldSyncPath } from "./markdown";
import { RisorgiSettingTab } from "./settings";

export interface RisorgiSettings {
  apiKey: string;
  autoSync: boolean;
  syncDeletesToTrash: boolean;
  includeFolders: string;
  excludeFolders: string;
  syncedNotes: Record<string, SyncedNoteRecord>;
  lastSyncedAt: string | null;
}

const DEFAULT_SETTINGS: RisorgiSettings = {
  apiKey: "",
  autoSync: true,
  syncDeletesToTrash: false,
  includeFolders: "",
  excludeFolders: "templates",
  syncedNotes: {},
  lastSyncedAt: null,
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

export default class RisorgiPlugin extends Plugin {
  settings: RisorgiSettings = { ...DEFAULT_SETTINGS, syncedNotes: {} };
  client!: RisorgiClient;

  private pendingTimers = new Map<string, number>();
  private inFlightPaths = new Map<string, Promise<void>>();
  private syncingVault = false;
  private statusEl: HTMLElement | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.client = new RisorgiClient(obsidianHttp, this.settings.apiKey);

    if (Platform.isDesktop) {
      this.statusEl = this.addStatusBarItem();
      this.setStatus("Risorgi ready");
    }

    this.addRibbonIcon("refresh-cw", "Sync vault to Risorgi", () => {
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

    this.addSettingTab(new RisorgiSettingTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(
        this.app.vault.on("create", (file) => {
          if (this.settings.autoSync && this.isSyncableMarkdown(file)) {
            this.scheduleFile(file);
          }
        }),
      );
    });

    this.registerEvent(
      this.app.vault.on("modify", (file) => {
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
  }

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<RisorgiSettings> | null;
    this.settings = {
      apiKey: typeof stored?.apiKey === "string" ? stored.apiKey : DEFAULT_SETTINGS.apiKey,
      autoSync: typeof stored?.autoSync === "boolean" ? stored.autoSync : DEFAULT_SETTINGS.autoSync,
      syncDeletesToTrash:
        typeof stored?.syncDeletesToTrash === "boolean"
          ? stored.syncDeletesToTrash
          : DEFAULT_SETTINGS.syncDeletesToTrash,
      includeFolders:
        typeof stored?.includeFolders === "string" ? stored.includeFolders : DEFAULT_SETTINGS.includeFolders,
      excludeFolders:
        typeof stored?.excludeFolders === "string" ? stored.excludeFolders : DEFAULT_SETTINGS.excludeFolders,
      syncedNotes: { ...(stored?.syncedNotes || {}) },
      lastSyncedAt: typeof stored?.lastSyncedAt === "string" ? stored.lastSyncedAt : null,
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private setStatus(text: string): void {
    if (this.statusEl) this.statusEl.setText(text);
  }

  private isSyncableMarkdown(file: TAbstractFile): file is TFile {
    return (
      file instanceof TFile &&
      file.extension === "md" &&
      shouldSyncPath(file.path, this.settings.includeFolders, this.settings.excludeFolders)
    );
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

      this.setStatus(`Risorgi: ${created + updated} synced`);
      if (announce) {
        const parts: string[] = [];
        if (created > 0) parts.push(`${created} added`);
        if (updated > 0) parts.push(`${updated} updated`);
        if (parts.length === 0 && unchanged > 0) parts.push(`${unchanged} up to date`);
        if (errors > 0) parts.push(`${errors} failed`);
        new Notice(`Risorgi sync finished: ${parts.join(", ") || "no notes to sync"}.`);
      }
    } finally {
      this.syncingVault = false;
    }
  }
}
