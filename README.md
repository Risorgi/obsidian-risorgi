# Risorgi for Obsidian

Sync your Obsidian Markdown notes with [Risorgi](https://www.risorgi.com) (one-way or two-way) so ChatGPT, Claude, Gemini, Perplexity, Grok, Cursor, and every other AI you use stays up to date with what you write.

## Features

- **Choose one-way or two-way sync:** Keep sync strictly one-way (Obsidian to Risorgi, never modifying local files) or switch to two-way sync so notes saved from ChatGPT, Claude, iPhone, or Web also land in your Obsidian vault.
- **In-place updates:** Editing or renaming a note updates the same note without creating duplicates.
- **Safe conflict handling:** In two-way mode, if a note is edited in both Obsidian and Risorgi before syncing, your local file is never overwritten; Risorgi's version is saved as a separate conflict copy alongside it.
- **Frontmatter preserved:** Existing Obsidian YAML properties (aliases, dates, custom fields) stay intact when remote edits are pulled, and YAML `tags` sync cleanly.
- **Automatic sync:** Pushes local saves after a 3-second pause and optionally checks Risorgi on a configurable interval, plus manual commands to sync or pull anytime.
- **Folder controls:** Choose folders to include or exclude, pick the destination folder for incoming Risorgi notes (`Risorgi/` by default), and optionally move deleted notes to Risorgi Trash (recoverable for 30 days).
- **Desktop and mobile:** Built with Obsidian's native `requestUrl` API and works on macOS, Windows, Linux, iOS, and Android.

## Setup

1. Install **Risorgi** from **Settings -> Community plugins -> Browse** in Obsidian (or from [community.obsidian.md/plugins/risorgi](https://community.obsidian.md/plugins/risorgi)) and enable it.
2. Sign in to [Risorgi](https://www.risorgi.com/app), open **Integrations**, and connect **Obsidian** to create a connector key (starts with `rsg_`). Make sure **Save new memories** and **Organize and connect** are enabled under **AI permissions**.
3. Open **Obsidian -> Settings -> Risorgi**, paste your connector key, and click **Test connection**.
4. Pick **One-way (Obsidian to Risorgi)** or **Two-way (Obsidian and Risorgi)** under **Sync mode**, then click **Sync now**.

## Network and privacy disclosure

This plugin connects to the Risorgi remote MCP endpoint at `https://www.risorgi.com/mcp` over HTTPS using the personal connector key you create in your Risorgi account. Only eligible Markdown notes from folders you allow are sent to or pulled from your own Risorgi library. No third-party analytics, ads, or telemetry are included in this plugin. See the [Risorgi Privacy Policy](https://www.risorgi.com/privacy) and [Terms of Service](https://www.risorgi.com/terms) for details.

## Development

```bash
npm install
npm test
npm run build
```
