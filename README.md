# Risorgi for Obsidian

Sync your Obsidian Markdown notes into [Risorgi](https://www.risorgi.com) so ChatGPT, Claude, Gemini, Perplexity, Grok, Cursor, and every other AI you use stays up to date with what you write.

## Features

- **One-way sync into Risorgi:** Your local Obsidian files are never modified or deleted.
- **In-place updates:** Editing or renaming a note in Obsidian updates the same note in Risorgi without creating duplicates.
- **Automatic sync on save:** Sends changes quietly after a 3-second pause, plus manual commands to sync the current note or entire vault.
- **Frontmatter tags preserved:** YAML `tags` are carried over cleanly alongside your Markdown body.
- **Folder filters:** Choose folders to include or exclude.
- **Optional Trash sync:** Optionally move a synced note to Risorgi Trash (recoverable for 30 days) if you delete it in Obsidian.
- **Desktop and mobile:** Built with Obsidian's native `requestUrl` API and works on macOS, Windows, Linux, iOS, and Android.

## Setup

1. Install **Risorgi** from **Settings -> Community plugins -> Browse** in Obsidian and enable it.
2. Sign in to [Risorgi](https://www.risorgi.com/app), open **Integrations**, and connect **Obsidian** to create a connector key (starts with `rsg_`). Make sure **Save new memories** and **Organize and connect** are enabled under **AI permissions**.
3. Open **Obsidian -> Settings -> Risorgi**, paste your connector key, and click **Test connection**.
4. Click **Sync now** to bring your existing notes into Risorgi. New and edited notes sync automatically from then on.

## Network and privacy disclosure

This plugin connects to the Risorgi remote MCP endpoint at `https://www.risorgi.com/mcp` over HTTPS using the personal connector key you create in your Risorgi account. Only eligible Markdown notes from folders you allow are sent to your own Risorgi library. No third-party analytics, ads, or telemetry are included in this plugin. See the [Risorgi Privacy Policy](https://www.risorgi.com/privacy) and [Terms of Service](https://www.risorgi.com/terms) for details.

## Development

```bash
npm install
npm test
npm run build
```
