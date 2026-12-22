import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type RisorgiPlugin from "./main";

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
      .setName("Auto-sync on save")
      .setDesc("Automatically sync new and edited Markdown notes to Risorgi after a 3-second pause.")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.autoSync).onChange(async (value) => {
          this.plugin.settings.autoSync = value;
          await this.plugin.saveSettings();
        });
      });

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

    new Setting(containerEl)
      .setName("Reset local sync map")
      .setDesc("Clear the local list of tracked note IDs without deleting anything in Obsidian or Risorgi.")
      .addButton((button) => {
        button.setButtonText("Reset").onClick(async () => {
          this.plugin.settings.syncedNotes = {};
          this.plugin.settings.lastSyncedAt = null;
          await this.plugin.saveSettings();
          new Notice("Local Risorgi sync map cleared.");
          this.display();
        });
      });
  }
}
