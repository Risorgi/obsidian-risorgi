import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { normalizeFolderPath } from "./markdown";
import type RisorgiPlugin from "./main";
import type { SyncMode } from "./main";

export class RisorgiSettingTab extends PluginSettingTab {
  private readonly plugin: RisorgiPlugin;

  constructor(app: App, plugin: RisorgiPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Connection")
      .setHeading();

    new Setting(containerEl)
      .setName("Connector key")
      .setDesc("Generate a personal key in Risorgi under integrations, then paste it here.")
      .addText((text) => {
        text.inputEl.type = "password";
        text.inputEl.autocomplete = "off";
        text
          .setPlaceholder("rsg_...")
          .setValue(this.plugin.settings.apiKey)
          .onChange(async (value) => {
            this.plugin.settings.apiKey = value.trim();
            this.plugin.client.setApiKey(this.plugin.settings.apiKey);
            await this.plugin.saveSettings();
          });
      })
      .addButton((button) => {
        button.setButtonText("Test connection").onClick(async () => {
          button.setDisabled(true);
          try {
            await this.plugin.client.testConnection();
            new Notice("Connected to Risorgi.");
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            new Notice(msg);
          } finally {
            button.setDisabled(false);
          }
        });
      });

    new Setting(containerEl)
      .setName("Sync behavior")
      .setHeading();

    new Setting(containerEl)
      .setName("Sync mode")
      .setDesc("Choose whether notes only sync from Obsidian to Risorgi, or also pull notes and edits back from Risorgi.")
      .addDropdown((dropdown) => {
        dropdown
          .addOption("one-way", "One-way (Obsidian to Risorgi)")
          .addOption("two-way", "Two-way (Obsidian and Risorgi)")
          .setValue(this.plugin.settings.syncMode)
          .onChange(async (value) => {
            const nextMode: SyncMode = value === "two-way" ? "two-way" : "one-way";
            this.plugin.settings.syncMode = nextMode;
            await this.plugin.saveSettings();
            this.plugin.refreshPullSchedule();
            this.display();
          });
      });

    new Setting(containerEl)
      .setName("Auto-sync on save")
      .setDesc("Automatically sync new and edited Markdown notes to Risorgi after a 3-second pause.")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.autoSync).onChange(async (value) => {
          this.plugin.settings.autoSync = value;
          await this.plugin.saveSettings();
        });
      });

    if (this.plugin.settings.syncMode === "two-way") {
      new Setting(containerEl)
        .setName("Risorgi folder")
        .setDesc("Folder where notes created outside your vault (for example from AI apps, web, or mobile) are saved as Markdown files.")
        .addText((text) => {
          text
            .setPlaceholder("Risorgi")
            .setValue(this.plugin.settings.incomingFolder)
            .onChange(async (value) => {
              this.plugin.settings.incomingFolder = normalizeFolderPath(value);
              await this.plugin.saveSettings();
            });
        });

      new Setting(containerEl)
        .setName("Auto-pull interval")
        .setDesc("How often to check Risorgi for new notes and remote edits.")
        .addDropdown((dropdown) => {
          dropdown
            .addOption("0", "Manual only")
            .addOption("2", "Every 2 minutes")
            .addOption("5", "Every 5 minutes")
            .addOption("15", "Every 15 minutes")
            .setValue(String(this.plugin.settings.pullIntervalMinutes))
            .onChange(async (value) => {
              const parsed = Number(value);
              this.plugin.settings.pullIntervalMinutes = Number.isFinite(parsed) && parsed >= 0 ? parsed : 5;
              await this.plugin.saveSettings();
              this.plugin.refreshPullSchedule();
            });
        });

      new Setting(containerEl)
        .setName("Pull remote edits to existing notes")
        .setDesc("Update local Obsidian notes when they are edited in Risorgi. Conflicting edits are never overwritten and are saved as a separate copy.")
        .addToggle((toggle) => {
          toggle.setValue(this.plugin.settings.pullRemoteEdits).onChange(async (value) => {
            this.plugin.settings.pullRemoteEdits = value;
            await this.plugin.saveSettings();
          });
        });
    }

    new Setting(containerEl)
      .setName("Move deleted notes to trash")
      .setDesc("When a synced note is deleted in Obsidian, move its copy in Risorgi to trash (recoverable for 30 days).")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.syncDeletesToTrash).onChange(async (value) => {
          this.plugin.settings.syncDeletesToTrash = value;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Folder filters")
      .setHeading();

    new Setting(containerEl)
      .setName("Include folders")
      .setDesc("Comma-separated folder paths to sync. Leave empty to sync your entire vault.")
      .addText((text) => {
        text
          .setPlaceholder("Notes, projects")
          .setValue(this.plugin.settings.includeFolders)
          .onChange(async (value) => {
            this.plugin.settings.includeFolders = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Exclude folders")
      .setDesc("Comma-separated folder paths to skip.")
      .addText((text) => {
        text
          .setPlaceholder("Templates, archive")
          .setValue(this.plugin.settings.excludeFolders)
          .onChange(async (value) => {
            this.plugin.settings.excludeFolders = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Actions")
      .setHeading();

    const syncedCount = Object.keys(this.plugin.settings.syncedNotes).length;
    const syncDesc = this.plugin.settings.lastSyncedAt
      ? `${syncedCount} notes tracked. Last synced ${new Date(this.plugin.settings.lastSyncedAt).toLocaleString()}.`
      : this.plugin.settings.syncMode === "two-way"
        ? "Sync eligible Markdown notes both ways between this vault and Risorgi."
        : "Send all eligible Markdown notes in this vault to Risorgi.";

    new Setting(containerEl)
      .setName("Sync vault now")
      .setDesc(syncDesc)
      .addButton((button) => {
        button
          .setButtonText("Sync now")
          .setCta()
          .onClick(async () => {
            button.setDisabled(true);
            try {
              await this.plugin.syncWholeVault(true);
              this.display();
            } finally {
              button.setDisabled(false);
            }
          });
      });

    if (this.plugin.settings.syncMode === "two-way") {
      const pullDesc = this.plugin.settings.lastPulledAt
        ? `Last pulled ${new Date(this.plugin.settings.lastPulledAt).toLocaleString()}.`
        : "Download new notes and edits from Risorgi into your vault.";

      new Setting(containerEl)
        .setName("Pull from Risorgi now")
        .setDesc(pullDesc)
        .addButton((button) => {
          button.setButtonText("Pull now").onClick(async () => {
            button.setDisabled(true);
            try {
              await this.plugin.pullFromRisorgi(true);
              this.display();
            } finally {
              button.setDisabled(false);
            }
          });
        });
    }

    new Setting(containerEl)
      .setName("Reset local sync map")
      .setDesc("Clear the local list of tracked note IDs without deleting anything in Obsidian or Risorgi.")
      .addButton((button) => {
        button.setButtonText("Reset").onClick(async () => {
          this.plugin.settings.syncedNotes = {};
          this.plugin.settings.dismissedRemoteIds = {};
          this.plugin.settings.lastSyncedAt = null;
          this.plugin.settings.lastPulledAt = null;
          await this.plugin.saveSettings();
          new Notice("Local Risorgi sync map cleared.");
          this.display();
        });
      });
  }
}
