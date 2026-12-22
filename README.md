# Risorgi for Obsidian

Sync your Obsidian Markdown notes into [Risorgi](https://www.risorgi.com) so ChatGPT, Claude, Gemini, Perplexity, Grok, Cursor, and every other AI you use stays up to date with what you write.

## Features

- **Clean one-way sync:** Sends your Markdown notes from Obsidian into Risorgi without ever touching or modifying your local vault files.
- **Real-time auto-sync:** Syncs new, edited, and renamed notes automatically after a 3-second pause, plus manual commands to sync the current note or your entire vault anytime.
- **In-place updates:** Editing or renaming a note updates the same item in Risorgi without creating duplicates, and unchanged notes are skipped using SHA-256 content hashes.
- **Tag support:** Reads YAML frontmatter `tags` and attaches them to your synced notes in Risorgi.
- **Folder controls:** Choose folders to include or exclude, and optionally move deleted notes to Risorgi Trash (recoverable for 30 days).
- **Desktop and mobile:** Built with Obsidian's native `requestUrl` API and works on macOS, Windows, Linux, iOS, and Android.

## Setup

1. Install **Risorgi** from **Settings -> Community plugins -> Browse** in Obsidian (or from [community.obsidian.md/plugins/risorgi](https://community.obsidian.md/plugins/risorgi)) and enable it.
2. Sign in to [Risorgi](https://www.risorgi.com/app), open **Integrations**, and connect **Obsidian** to create a connector key (starts with `rsg_`). Make sure **Save new memories** and **Organize and connect** are enabled under **AI permissions**.
3. Open **Obsidian -> Settings -> Risorgi**, paste your connector key, and click **Test connection**.
4. Click **Sync now** to send your existing notes, and leave **Auto-sync on save** on to keep Risorgi updated as you write.

## Network and privacy disclosure

This plugin connects to the Risorgi remote MCP endpoint at `https://www.risorgi.com/mcp` over HTTPS using the personal connector key you create in your Risorgi account. Only eligible Markdown notes from folders you allow are sent to your own Risorgi library. No third-party analytics, ads, or telemetry are included in this plugin. See the [Risorgi Privacy Policy](https://www.risorgi.com/privacy) and [Terms of Service](https://www.risorgi.com/terms) for details.

## Development

```bash
npm install
npm test
npm run build
```
