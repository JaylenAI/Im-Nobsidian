<p align="center">
  <img src="assets/banner.png" alt="Im-Nobsidian" width="600" />
</p>

<h1 align="center">Im-Nobsidian</h1>

<p align="center">
  <strong>The only true bidirectional sync between Obsidian and Notion.</strong>
</p>

<p align="center">
  <a href="https://github.com/JaylenAI/Im-Nobsidian/actions/workflows/ci.yml"><img src="https://github.com/JaylenAI/Im-Nobsidian/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/im-nobsidian"><img src="https://img.shields.io/npm/v/im-nobsidian" alt="npm version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node.js-22%2B-green" alt="Node.js" /></a>
  <a href="https://www.npmjs.com/package/im-nobsidian"><img src="https://img.shields.io/npm/dm/im-nobsidian" alt="npm downloads" /></a>
</p>

<p align="center">
  <a href="README.ko.md">한국어</a> · <a href="docs/06-devlog/CHANGELOG.md">Changelog</a> · <a href="CONTRIBUTING.md">Contributing</a> · <a href="SECURITY.md">Security</a>
</p>

---

Edit in Obsidian, see it in Notion. Edit in Notion, see it in Obsidian. No copy-paste, no export-import, no manual sync. Just run `nobsi sync` and both sides stay perfectly in sync — formatting, properties, folder structure, and all.

Every other tool is one-way. Im-Nobsidian is the first and only open-source project that does true **bidirectional** sync with conflict resolution, property mapping, and round-trip preservation.

## Highlights

**True bidirectional sync** &nbsp; Edit on either side — changes propagate both ways. Not "export then import," but real two-way sync with change detection and delta updates.

**25+ block types preserved** &nbsp; Headings, code blocks, math (LaTeX), callouts, toggles, tables, checklists, columns, dividers, embeds, media (audio/video/pdf/file), tab blocks — all converted accurately in both directions. Colors, underlines, and Notion-only blocks are preserved via round-trip markers.

**Smart partial updates** &nbsp; When changes are small, Im-Nobsidian uses search-and-replace instead of overwriting the entire page — preserving other people's edits on the same page. Large changes still use full replace.

**Frontmatter ↔ Notion properties** &nbsp; Your YAML frontmatter maps directly to Notion database properties. Select, multi-select, date, number, checkbox, URL, people, status — 21 read types, 15 write types. Read-only properties (formula, rollup, etc.) are automatically skipped.

**Conflict resolution built in** &nbsp; When both sides change the same file, Im-Nobsidian detects it and shows the actual remote content for comparison. Choose: keep local, keep remote, or resolve manually. No silent data loss, ever.

**Multi-database sync** &nbsp; Sync multiple Notion databases to separate local folders. Each database can have its own filter (`pullFilter`). Database pages become individual markdown files with frontmatter properties.

**File attachments downloaded** &nbsp; Excel, PDF, Jupyter notebooks, and other file attachments in Notion are automatically downloaded to your local vault. Internal `file://` protocol links are resolved via the Notion API and saved locally.

**Deep child page discovery** &nbsp; Child pages nested inside any block type (lists, paragraphs, headings, toggles) are discovered and synced. Not just top-level children — every page in your hierarchy is found.

**Folder structure = Page hierarchy** &nbsp; Your Obsidian folder tree maps 1:1 to Notion's page hierarchy. `projects/plan.md` → Notion page "plan" under "projects."

**Zero configuration sync state** &nbsp; No database to set up. No server to run. State tracking is fully automatic via a local SQLite file in `.im-nobsidian/` — you never touch it.

**Notion DB → Obsidian Bases** &nbsp; Notion databases are automatically converted to Obsidian Bases `.base` files. Gallery views get cover images via `file.embeds[0]` formulas. Table, cards, list views with sorting, grouping, and property ordering — all mapped from Notion's Views API.

**Obsidian Plugin** &nbsp; Install as an Obsidian plugin with sync sidebar dashboard (Push/Pull/Sync buttons, progress bar, cancel button, and a Git-style change list — click a file to see its line diff, then push, revert or pull just that file), 6 DB view types, and ribbon icons for one-click sync.

**Library + CLI + Plugin** &nbsp; Use it as a CLI tool, import it as a Node.js library for custom integrations, or install it as an Obsidian plugin.

## Quick Install

### Linux, macOS, WSL2, Termux

```bash
curl -fsSL https://raw.githubusercontent.com/JaylenAI/Im-Nobsidian/main/scripts/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/JaylenAI/Im-Nobsidian/main/scripts/install.ps1 | iex
```

### Manual Install

If you already have Node.js 22+:

```bash
npm install -g im-nobsidian
```

Or run without installing:

```bash
npx im-nobsidian sync
```

## Getting Started

### 1. Create a Notion Integration

1. Go to [notion.so/my-integrations](https://www.notion.so/my-integrations)
2. Click **"New integration"** → name it anything → submit
3. Copy the **Internal Integration Secret** (starts with `ntn_`)

### 2. Connect Your Page

In Notion, open the page you want to sync → click `···` (top-right) → **Connections** → add your integration.

### 3. Initialize

```bash
cd ~/your-obsidian-vault
nobsi init
```

The interactive setup will ask for your token and show available pages. Pick one. Done.

### 4. Sync

```bash
nobsi sync     # Bidirectional — pull then push
nobsi push     # Obsidian → Notion only
nobsi pull     # Notion → Obsidian only
nobsi watch    # Auto-sync on file changes
```

That's it. Your vault and Notion workspace are now linked.

## In Action

<table>
<tr>
<td align="center"><strong>nobsi init</strong></td>
<td align="center"><strong>nobsi sync</strong></td>
</tr>
<tr>
<td><img src="assets/demo/init.gif" alt="nobsi init" width="400" /></td>
<td><img src="assets/demo/sync.gif" alt="nobsi sync" width="400" /></td>
</tr>
<tr>
<td align="center"><strong>nobsi push</strong></td>
<td align="center"><strong>nobsi pull</strong></td>
</tr>
<tr>
<td><img src="assets/demo/push.gif" alt="nobsi push" width="400" /></td>
<td><img src="assets/demo/pull.gif" alt="nobsi pull" width="400" /></td>
</tr>
<tr>
<td align="center"><strong>nobsi status</strong></td>
<td align="center"><strong>nobsi diff</strong></td>
</tr>
<tr>
<td><img src="assets/demo/status.gif" alt="nobsi status" width="400" /></td>
<td><img src="assets/demo/diff.gif" alt="nobsi diff" width="400" /></td>
</tr>
<tr>
<td align="center"><strong>nobsi resolve</strong></td>
<td align="center"><strong>nobsi watch</strong></td>
</tr>
<tr>
<td><img src="assets/demo/resolve.gif" alt="nobsi resolve" width="400" /></td>
<td><img src="assets/demo/watch.gif" alt="nobsi watch" width="400" /></td>
</tr>
</table>

## CLI Reference

| Command                     | Description                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `nobsi init`                | Interactive setup — Notion token + root page                                                                                                     |
| `nobsi push`                | Push local changes to Notion                                                                                                                     |
| `nobsi pull`                | Pull Notion changes to local                                                                                                                     |
| `nobsi sync`                | Bidirectional sync (pull → push)                                                                                                                 |
| `nobsi status`              | Show sync status + conflicts (add `--full` for Notion too: changes, pages the next pull moves or renames)                                        |
| `nobsi diff [path]`         | Show local edits since the last sync as a unified diff (`--remote`: vs Notion)                                                                   |
| `nobsi discard <path...>`   | Discard local edits — restore notes to the last synced text (Notion untouched)                                                                   |
| `nobsi prepare-db <folder>` | Turn a vault folder of notes (+ its `.base`) into a Notion database on the next push — infers property types and views, writes nothing to Notion |
| `nobsi fetch`               | Scan remote for new / modified / deleted pages (read-only)                                                                                       |
| `nobsi verify`              | Verify completeness — every remote row **and page** is in the vault (read-only)                                                                  |
| `nobsi resolve`             | Resolve sync conflicts                                                                                                                           |
| `nobsi watch`               | Watch for changes + auto-sync                                                                                                                    |

`push`, `pull`, and `sync` support `--dry-run` to preview changes without applying them. `pull --force` runs a full scan now instead of fetching only what changed — it applies deletions made in Notion and recovers pages missed by Notion's search indexing lag (see [Pull](#pull-notion--obsidian)).

`pull --rerender` re-renders notes you already pulled with the current converter, even when the Notion page has not changed — it fixes notes left in an older form after an update (such as `🔖 Bookmark` links pointing at the Notion block). Notes you edited in the vault and notes in conflict are left alone. It reads every note from Notion, so a large vault takes a while (narrow it with `--path`). In the plugin, run the command **Pull from Notion (받아 둔 노트 다시 그리기)**.

`verify` answers a different question from `status`: not "is anything out of date?" but **"is anything
missing?"**. It compares _sets_ of ids, not counts, on two axes — database rows (per database) and pages
(under the root) — and exits non-zero when something exists in Notion but not locally. Idempotency checks
(re-running `pull` and seeing no churn) cannot detect this — a discovery pass that misses the same items
every time produces identical results on every run, and churn counts only what was created or updated, so
a _smaller_ second enumeration is indistinguishable from a matching one. Add `--json` for machine-readable
output in CI.

The two axes are deliberately asymmetric. For rows, anything present locally but not remotely is stale
residue and fails the check. For pages, local-only entries are reported but do **not** fail — an unpushed
local note, the root page itself, and Notion's search indexing lag all land there legitimately, and a gate
that cries wolf gets ignored. Page verification is skipped in database mode (there is no root subtree).

### Non-interactive mode (CI / scripts)

```bash
nobsi init --token ntn_xxx --root-page-id "https://www.notion.so/myspace/Notes-0123456789abcdef0123456789abcdef" --non-interactive
nobsi sync --dry-run
```

## How It Works

```
Obsidian Vault                        Notion Workspace
┌──────────────┐                    ┌──────────────────┐
│  project/    │   nobsi push       │  📄 project      │
│   plan.md    │  ───────────────►  │    📄 plan       │
│   notes.md   │                    │    📄 notes      │
│  meeting.md  │  ◄───────────────  │  📄 meeting      │
│              │   nobsi pull       │                   │
└──────────────┘                    └──────────────────┘
        │                                    │
        └──────── nobsi sync ────────────────┘
                  (bidirectional)
```

### Push (Obsidian → Notion)

1. Scans your vault for `.md` files
2. Compares SHA-256 hashes against last sync state
3. Converts changed files: frontmatter → properties, markdown → Notion blocks
4. Creates/updates pages via Notion API (up to 171 requests per minute, 570 on Business — `advanced.notionPlan`)

A note renamed and edited at once still updates the same page — the CLI can't see renames, so it pairs a new note with a
vanished one in the same folder or with the same file name when their text overlaps enough (0.6 or more). Two equally
close candidates are left unpaired.

### Pull (Notion → Obsidian)

1. Finds what changed in Notion since the last pull — pages, database rows, and databases whose schema
   changed — and queries only those databases. Unchanged databases cost no requests
2. Once an hour (`sync.fullReconcileInterval`) it runs a **full scan** instead: reads every page under
   your root page and every database. Notion's search doesn't return trashed pages, so every pull also
   asks Notion about the pages and rows it tracks, 15 at a time in turn (all of them in a small vault).
   A page deleted in Notion takes the notes under it, and the folder they leave empty, with it. Pages
   moved out of scope are noticed by the full scan
3. Pages you moved to another parent in Notion are moved in the vault too (same file name, into the new
   parent's folder). Moving a page doesn't change its edit time, so the full scan is what notices it.
   A move is left alone, with the reason printed, if the target name is taken, the note was moved in
   the vault and not yet pushed, or the folder holds a database you listed in `notion.databases`. A folder
   holding found databases moves with them — their `.base` views and embeds follow the new folder (the
   same when you move it in the vault). For moves into or out of a database see
   [Moving Pages and Rows Between Databases](#moving-pages-and-rows-between-databases). Links to the moved
   note written as a path (`[[Folder/Note]]`, `[x](Folder/Note.md)`) are updated in your other notes.
   A title changed in Notion goes into the note's frontmatter `title:` and the file name stays — turn on
   `sync.renameOnTitleChange` (plugin: **Settings → Notion 에서 바꾼 제목으로 이름 바꾸기**) to rename the
   file instead; links to it are updated the same way. Renaming a database renames its folder too (only while the folder
   still follows the database's previous name). `status` and `pull --dry-run` show the renames ahead. Links are also
   updated in other connections' folders and in notes that aren't synced. When a sync move leaves a `.base` you made
   yourself filtering on the old folder, it isn't changed silently — you're asked what to do: the CLI asks at the end of
   pull, push or sync (`--yes` fixes without asking), the plugin opens a dialog when the run is done
4. Detects changes by `last_edited_time`
5. Converts Notion blocks → markdown, properties → frontmatter
6. Downloads images to your attachments folder (deduplicated)

The first pull, `pull --force` and database mode always run a full scan. `pull`, `sync` and `status`
say which scan ran and when the last full scan was; after a changes-only scan with `sync.deleteSync` on,
they also say when deletions in Notion will be applied. In the plugin, the sidebar shows the last full
scan (hover for details) and the command **Pull from Notion (전체 확인)** runs one now.

### Conflict Resolution

When both sides change the same file, `pull`/`sync` flags it as a conflict instead of overwriting. Run `nobsi resolve` — interactively (per file) or in bulk with `--strategy`:

- `local-first` — keep the Obsidian version
- `remote-first` — keep the Notion version
- `duplicate` — keep both (writes a `.conflict` copy)

Interactive mode adds a **merge** option (3-way auto-merge with conflict markers). The default `sync.conflictStrategy` is `manual` — conflicts are flagged and left for you to resolve.

In the plugin, the **충돌 해결** command asks per note; turn on **남은 충돌 N개도 같은 것으로** in the dialog to apply your choice to
the rest (notes where that choice can't apply — e.g. merging a note deleted in Notion — are still asked).

Set `sync.conflictStrategy` to `merge` (plugin: **둘 다 바뀐 노트 → 다른 줄이면 합치기**) to merge automatically on `pull`/`sync`: when the
note and the Notion page changed different lines since the last sync, both changes are combined (3-way, against the last synced
copy) and written to the vault; `sync` uploads the result in the same run, `pull` leaves it as a local edit for the next `push`.
When both sides changed the same lines it stays a conflict as with `manual` — no conflict markers are written into the note.

### CLI and Plugin on the Same Vault

The CLI and the Obsidian plugin share one sync-state database per vault (`.im-nobsidian/sync.db`),
so only one of them can have it open at a time. While one holds it, the other stops and says who
holds it — for example, close Obsidian or disable the plugin for that vault before running CLI
commands on it. A lock left behind by a process that crashed on the same machine is taken over
automatically. If the message persists while nothing is running, delete `.im-nobsidian/sync.db.lock`.

If a CLI run was killed before it finished, run any CLI command in the vault once (for example
`nobsi status`) to merge its last records, then refresh the plugin.

Update the CLI and the plugin together — older versions don't take the lock.

### Obsidian Mobile (iOS, Android)

Since v0.17.0 the plugin also runs in Obsidian Mobile. Mobile has no Node.js, so there the plugin writes
`.im-nobsidian/sync.db` through Obsidian's own vault API and takes no lock — the CLI does not run on a phone. It
writes the database as soon as Obsidian goes to the background, because the system may suspend the app without
unloading the plugin (ADR-053).

- Enter the token once on each device — Obsidian's keychain is per device.
- A first sync of a large vault takes a while (see _Rate limit_ under Known Limitations). Keep Obsidian in the
  foreground until it finishes; if the system suspends it, run sync again.
- If you also sync this vault between devices (Obsidian Sync, iCloud, …), sync with Notion from one device at a
  time. Every device uses the same integration token, so one device's Notion writes look like the other's own
  (_Edits from the same token elsewhere_). When another device's copy of `sync.db` replaces the file under the
  plugin, the plugin does not overwrite it — it reopens and reads the newer one.

### If the Sync-State Database Is Lost

If `.im-nobsidian/sync.db` was deleted or only the vault was moved to another machine, **pull (or sync) before you push**.
Pull relinks each note that sits where its Notion page belongs instead of downloading a second copy. Notes whose text
differs become conflicts — pick a side with `nobsi resolve`. A push in that state stops when Notion already has a page
with the same name and asks you to pull first, so Notion never gets duplicates. Notes you renamed in the meantime
cannot be matched and are downloaded again (ADR-049).

## Supported Conversions

| Feature                                                       |        Push         |     Pull      |
| ------------------------------------------------------------- | :-----------------: | :-----------: |
| Headings, paragraphs, bold/italic/strikethrough               |         ✅          |      ✅       |
| Code blocks (30+ languages)                                   |         ✅          |      ✅       |
| Ordered / unordered / checkbox lists                          |         ✅          |      ✅       |
| Links and wikilinks                                           |         ✅          |      ✅       |
| Heading and block links (`[[Note#Heading]]` · `[[Note#^id]]`) |   ✅ block links    |      ✅       |
| Callouts / Notion callout blocks (collapsible)                |         ✅          |      ✅       |
| Math equations (LaTeX, inline + block)                        |         ✅          |      ✅       |
| Tables                                                        |         ✅          |      ✅       |
| Dividers                                                      |         ✅          |      ✅       |
| Toggle blocks                                                 |         ✅          |      ✅       |
| Column layouts                                                |         ✅          |      ✅       |
| Colors and underlines                                         |         ✅          | ✅ Preserved  |
| Media (audio / video / pdf / file)                            |         ✅          |      ✅       |
| Tab blocks                                                    |         ✅          | ✅ Preserved  |
| Video / embed URLs                                            |         ✅          |      ✅       |
| Frontmatter ↔ database properties (21 types)                  |         ✅          |      ✅       |
| Highlights (`==mark==`)                                       |         ✅          |      ✅       |
| Footnotes (`[^1]`)                                            |         ✅          | ✅ Round-trip |
| Table column alignment                                        |         ✅          | ✅ Round-trip |
| Obsidian comments (`%%…%%`)                                   | ✅ Hidden in Notion |  ✅ Restored  |
| Images                                                        |         ✅          |  ✅ Download  |
| File attachments (xlsx, pdf, csv, etc.)                       |        ✅ ¹         |  ✅ Download  |
| Cover images + icons (frontmatter `icon` · `cover`)           |         ✅          |  ✅ Download  |
| Archived pages (frontmatter `notion-archived: true`)³         |         ✅          |      ✅       |
| Notion-only blocks (bookmark, embed, etc.)                    |         ✅          | ✅ Preserved  |
| Notion HTML blocks ↔ `.html` attachments                      |         ✅          |  ✅ Download  |
| Notion-only blocks (button, form, synced block)               |        API ²        | 📌 Preserved  |

✅ supported · ✅ Preserved / Round-trip — kept through a round trip even where the other side can't show it · 📌 kept as a placeholder only.

¹ Attachments embedded in a note go up with the note — found anywhere in the vault by name, as Obsidian does. Other files in a
folder go to that folder's Notion page (`sync.syncFiles`) and come back into the same folder under the same name on other vaults
(ADR-054). Files in a folder that has a folder note (`X/X.md`), or that is named after a note (`N.md` beside `N/`), go to the end
of that note's page captioned `📁 name` and are taken out of the note when received (ADR-056). The same goes for a folder named
after a database row (to the row's page) and for files at the vault root (to the root page in page mode) (ADR-057). Not uploaded:
the download folder (`paths.attachments`), files directly in a database folder or at the root of a database-mode vault (listed
on push) — a Notion database has no body — and formats Notion refuses (`.ipynb`, …). With `sync.deleteSync`, deleting a folder file on either side deletes it on the other.
² The Notion API cannot create these blocks (see [Known Limitations](#known-limitations)).

³ Archiving is being rolled out by Notion and is not available in every workspace. Where it is missing, the push warns and
sends everything else. Archived pages are never treated as deleted.

## Configuration

After `nobsi init`, config lives in `.im-nobsidian/config.json`:

```jsonc
{
  "notion": {
    "token": "ntn_...", // your integration token
    "rootPageId": "...", // root page or database ID
    "parentMode": "page", // "page" or "database"
  },
  "sync": {
    "direction": "both", // "push" | "pull" | "both"
    "conflictStrategy": "manual", // "local-first" | "remote-first" | "manual" | "duplicate" | "merge"
    "deleteSync": false, // true: deleting a note deletes it on the other side too (the plugin's default)
    "renameOnTitleChange": false, // true: a title changed in Notion renames the file and updates links to it
    "fullReconcileInterval": 3600, // seconds between full scans of Notion — 0 = every pull
    "autoSync": false, // true: `nobsi watch` also syncs every autoSyncInterval seconds (30–3600)
    "autoSyncInterval": 300,
    "notifications": "silent", // "silent": pages the sync writes don't notify people (mentions, person properties) | "default"
  },
  "paths": {
    "include": ["**/*"], // glob patterns to include
    "exclude": [], // glob patterns to exclude
    "excludeObsidianOnly": true, // skip Canvas, Excalidraw and the template folder (Templates / Templater setting)
    "attachments": "attachments", // image download folder
  },
}
```

The plugin also has **Sync 미리 보기 (반영하지 않음)** (like `nobsi sync --dry-run`: what would be pulled, pushed, left as a
conflict or refused) and **빠짐없이 받았는지 확인** (like `nobsi verify`) in the command palette, and **동기화 기록** for this session's
results and engine warnings. **Settings → 연결 상태 → Notion 확인** asks Notion whether the token is valid and the root page
(or the DB in DB mode) is shared with the integration, and says what to fix — before the first sync finds out.

The plugin's settings tab has the same options as this file: **둘 다 바뀐 노트** (`conflictStrategy`), **지운 것을 반대쪽에서도
지우기** (`deleteSync`, on by default in the plugin), **첨부 파일 올리기** (`syncFiles`), **DB 정의가 있는 폴더를 Notion DB 로
만들기** (`createDatabases`), **동기화가 쓴 페이지의 알림** (`notifications`), **Notion 전체 확인 주기** (`fullReconcileInterval`), **첨부 폴더**
(`attachments`), **Notion 의 그림 받기** (`imageDownload`), **Notion Markdown API 쓰기** (`preferMarkdownApi`), **Notion 마크다운 v2**
(`markdownVersion` — Notion's newer Markdown API format, on by default; it also picks the Notion API version — notes are the same either way), and under
**Notion DB** the database mode and extra databases (`notion.databases`). Database settings belong to the vault connection only.

The CLI also reads `.im-nobsidian-ignore` (one exclude pattern per line, `#` for comments) at the vault root. The Obsidian plugin applies the same patterns from **Settings → 동기화 범위** (sync scope, one pattern per line) and reads the ignore file in each connection folder. See [Configuration](docs/05-guides/CONFIGURATION.md#include--exclude) for the pattern rules.
New Notion pages that would land in an excluded place aren't pulled — `pull` and `status --full` list them.
Canvas (`.canvas`), Excalidraw (`.excalidraw.md`, `.excalidraw`) and the template folder set in Obsidian's Templates or
Templater settings are skipped by default (`paths.excludeObsidianOnly`, plugin: **Obsidian 에서만 쓰는 것은 빼기**) — Notion
can't draw or use them. Turning it on for an already-synced vault doesn't delete their Notion pages.

## Database Mode

Sync to a Notion **database** instead of a page tree. Each markdown file becomes a database row, and frontmatter fields map to database properties:

```yaml
---
status: In Progress # → Select property
tags: [ai, project] # → Multi-select property
priority: 1 # → Number property
due: 2026-06-30 # → Date property
---
```

Enable it:

```jsonc
// .im-nobsidian/config.json — `nobsi init` does not ask for these
"notion": {
  "parentMode": "database",
  "databaseId": "<database ID>" // without it the vault stays in page mode
}
```

In the plugin: **Settings → Notion DB → DB 모드**, paste the database's address.

### Editing a database's properties

Property changes travel both ways (since v0.13.0, [ADR-045](docs/02-architecture/adr/045-schema-bidirectional.md)):

- **Renamed or deleted in Notion** — the next pull follows the property by its id: row notes get the new key with their
  values, and a deleted property's key is removed. A property added in Notion appears in the rows on the next pull.
- **Renamed in a row note** — rename the key the same way in the database's rows (Obsidian's property rename does this)
  and push: the Notion property is renamed instead of a new one being created. Don't change a value in the same push if
  the database has a single row — there is nothing to tell the rename from a new key; push again afterwards.
- **Edited in the sidecar** — `<db>.notion.json` next to the rows lists the properties. Rename, retype, add or delete one
  there, or change a formula, number format or select options, and push. Renaming a select option carries the rows'
  values along — the API can't rename options, so push adds the new one, moves the rows over and removes the old one.
  Pull keeps an edited sidecar until that push.
  The title property can't be deleted, retyped or added, and databases with several data sources aren't edited this way.
  Only sidecars this vault pulled are applied — one copied from another vault still makes a new database (ADR-036).

### Editing a database's views

Edit a view in Obsidian — rename it, reorder or hide columns, change its sort or filter — and push: the matching Notion view
is updated (since v0.13.0, [ADR-046](docs/02-architecture/adr/046-base-view-push.md)). Pull keeps the edited `.base` until
everything in it has gone up, then rewrites it.

- Filters are translated only when every condition has a Notion equivalent (text, number, checkbox, select, status,
  multi-select, date, and the relative dates Notion has — `today()` ± `"1d"` · `"7d"` · `"1M"`, past / next week, month or
  year — empty / not empty, and / or / not up to two levels). Otherwise the
  filter is left as it is in Notion and push tells you why.
- Notion decides "today" in UTC through the API, and compares date-times by their UTC day; Bases uses your computer's
  time zone. Where the two days differ (00:00–09:00 in Korea) a relative-date view can show a day more or less in one of
  them (measured 2026-10-31).
- A view also changed in Notion since the last pull isn't overwritten. Sorting by created / edited time isn't sent —
  change that in Notion.
- Views added in the vault (table, cards, list) are created in Notion, and views removed are deleted there. A view
  changed in Notion meanwhile, and a `.base` with every view removed, aren't deleted.
- A linked view placed on another page arrives as its own `.base` in the source database's folder ("Source title - view
  name") with that view's name, filter and sort. The note embeds it, and push turns the embed back into the same linked
  view block. A linked view deleted in Notion takes its `.base` and the embed with it.

### Moving Pages and Rows Between Databases

Moving a note into or out of a database folder moves the same Notion page (since v0.14.0,
[ADR-047](docs/02-architecture/adr/047-page-database-moves.md)) — its id, comments and backlinks stay.

| In the vault                                  | Push does in Notion                                                                      |
| --------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Page note into a database folder              | It becomes a row — frontmatter becomes properties                                        |
| Row note out of the database folder           | It becomes a page — frontmatter stays in the vault                                       |
| Row note into another database folder         | It becomes a row there — Notion adds the columns the target lacks (shown beforehand)     |
| Move or rename a database folder              | The database moves under the new parent and is renamed — rows and views stay             |
| `nobsi prepare-db` on a folder already pushed | Creates the database and moves its pages in as rows — the emptied folder page is trashed |

Moves made in Notion are followed by pull — a page into a database, a row out of one, a row to another database, a
database under another page. A row's subpage folder moves with it. Moving doesn't change Notion's edit time, so the full
scan (hourly, or `pull --force`) is what notices it. If both sides moved a note, the vault wins: pull leaves it and the
next push moves Notion to the vault's place. A note with Notion edits not yet pulled isn't moved — push asks you to
pull first.

## Several Notion Workspaces in One Vault

Each connection owns one folder of the vault and keeps its own settings and state in that folder's
`.im-nobsidian/` ([ADR-038](docs/02-architecture/adr/038-connection-folders.md)). The vault's top
level is a connection too — the single connection you had before.

```bash
cd ~/Vault/Work && nobsi init   # a second connection: Work/ syncs with another workspace
nobsi sync                       # run from the folder; the top-level connection skips Work/
```

In the plugin: **Settings → 폴더 연결 추가**, pick the folder, give it a keychain token name and a
root page. Commands run every ready connection in turn, and the changes panel lets you pick one.

- A folder that the outer connection already syncs cannot become its own connection — the outer
  connection would read its notes as deleted. `init` refuses, and sync stops if it finds one.
- Wikilinks between connections stay plain text in Notion — a page cannot link to another
  workspace. When one connection's sync moves a note, links to it in other connections' notes are
  updated too.

## Packages

| Package                                             | Description                                          | npm                                                                                                                                          |
| --------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@im-nobsidian/core`](packages/core)               | Sync engine — conversion, state, conflict resolution | [![npm](https://img.shields.io/npm/v/@im-nobsidian/core)](https://www.npmjs.com/package/@im-nobsidian/core)                                  |
| [`im-nobsidian`](packages/cli)                      | CLI tool (`nobsi` command)                           | [![npm](https://img.shields.io/npm/v/im-nobsidian)](https://www.npmjs.com/package/im-nobsidian)                                              |
| [`obsidian-im-nobsidian`](packages/obsidian-plugin) | Obsidian plugin (sync sidebar + DB views)            | [![release](https://img.shields.io/github/v/release/JaylenAI/Im-Nobsidian)](https://github.com/JaylenAI/Im-Nobsidian/releases/latest) + BRAT |

### Using as a Library

```typescript
import {
  SyncOrchestrator,
  ConfigManager,
  StateDB,
  NotionClient,
  NodeVaultFS,
} from "@im-nobsidian/core";

const config = await new ConfigManager("/path/to/vault").load();
const stateDb = StateDB.open("/path/to/vault/.im-nobsidian/sync.db");
const client = new NotionClient({ token: config.notion.token });
const vaultFs = new NodeVaultFS("/path/to/vault", config.paths);

const orchestrator = new SyncOrchestrator(config, stateDb, client, vaultFs);

// Push all local changes to Notion
const result = await orchestrator.push({ dryRun: false });
console.log(`Created: ${result.created}, Updated: ${result.updated}`);

// Pull all Notion changes to local
await orchestrator.pull({ dryRun: false });

// Bidirectional sync
await orchestrator.sync({ dryRun: false });
```

## Known Limitations

Sync is **idempotent and convergent**: re-syncing an unchanged vault produces zero churn, and where
a rendition has to change it settles on the **first** round-trip and never moves again. Content
survives the round-trip except where the tables below say otherwise — they list the places we know
of where Notion's storage model constrains the _rendition_, grouped by whether the constraint is
permanent or a one-time normalization. The block-API mode (`conversion.preferMarkdownApi: false`)
loses more; see [Configuration](docs/05-guides/CONFIGURATION.md#prefermarkdownapi).

### Permanent limitations

| Limitation                                         | Reason                                                                                                                                                  | Workaround                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Notion-only blocks                                 | API returns `unsupported` for buttons, forms, synced blocks                                                                                             | Preserved as callout placeholders                                                                                                                                                                                                                                                                                                                                                                                                    |
| Rate limit                                         | A fixed 60-second window since 2026-09-09: 600 requests/min on Business and Enterprise, 180/min on other plans                                          | Built-in limiter (95% of the plan's window — 171/min, or 570/min with `advanced.notionPlan: "business"`) that honours `Retry-After` and pauses every worker together on a 429. A first push of 150 linked notes took 63 s and 182 requests (measured 2026-12-04): new notes are created link targets first, so they are not sent twice. Inline databases are found with one search per 100 databases instead of one request per page |
| Soft breaks split blocks                           | A single newline becomes a separate paragraph block in Notion                                                                                           | Use hard paragraph breaks (blank line) for intended splits                                                                                                                                                                                                                                                                                                                                                                           |
| Consecutive blank lines                            | Notion has no "N empty paragraphs" concept — collapses to one                                                                                           | No semantic difference — spacing is restored on pull                                                                                                                                                                                                                                                                                                                                                                                 |
| Note embeds (`![[note]]`)                          | Notion has no note-transclusion concept, and drops custom-scheme links                                                                                  | Kept **verbatim as text**, so the embed still renders in Obsidian after a sync                                                                                                                                                                                                                                                                                                                                                       |
| First-push wikilinks                               | Notion needs the target page to exist before a link can point at it                                                                                     | The same push sends the linking note again once its targets exist (since v0.4.0) — except notes outside a narrowed push or with unpushed edits, which resolve on a later push                                                                                                                                                                                                                                                        |
| Links to pages outside the vault                   | The target isn't shared with your integration, or isn't part of what you pull                                                                           | Kept as a **clickable `https://www.notion.so/…` link** labelled with the page title (since v0.4.1) instead of a broken wikilink — the page id survives, so it becomes a real wikilink once that page enters the vault. Footnote anchors (`#<blockId>`) survive too, so the link still lands on the right block                                                                                                                       |
| Several data sources in one database               | The API reports each data source's properties separately                                                                                                | Rows sync with their own source's properties and new rows go to the first source. Property edits through the sidecar are refused for such databases — rename or delete those properties in Notion                                                                                                                                                                                                                                    |
| Deletions/DB renames arrive late                   | Search skips trash, and a DB rename keeps its edit time                                                                                                 | Each pull checks 15 tracked pages for deletion in turn, so a large vault catches up over several pulls. `nobsi pull --force`, or **Pull from Notion (전체 확인)** in the plugin, runs a full scan now. Set the interval to `0` to scan fully on every pull                                                                                                                                                                           |
| A block deleted alone in Notion                    | Deleting a block doesn't change the page's edit time (measured through the API), so neither scan sees it                                                | The note catches up when the page is next edited in Notion, or now with `nobsi pull --rerender`                                                                                                                                                                                                                                                                                                                                      |
| Bot mentions                                       | Notion's Markdown API does not export mentions of bots or integrations                                                                                  | They are missing from pulled notes, and pushing that note removes them in Notion too — re-add them in Notion                                                                                                                                                                                                                                                                                                                         |
| Formulas over related pages                        | The API rejects formulas that compute on related pages' properties (`map(current.prop(…))`, `sum()` over a show-original rollup) and rollups of rollups | Push creates the database without them and prints each formula so you can paste it in Notion. Button properties cannot be created either                                                                                                                                                                                                                                                                                             |
| Relations to pages outside the target database     | Notion silently drops them (200 response, value gone)                                                                                                   | Push only sends relations it can resolve inside the target database, and warns about the rest                                                                                                                                                                                                                                                                                                                                        |
| Guests in person properties                        | The API's user list returns members and bots, not guests or permission groups                                                                           | Guests and groups already on the row are kept when you edit it. A **new** name that is a guest or a group (or a name two members share) is not sent — add it in Notion                                                                                                                                                                                                                                                               |
| One-entry properties                               | A person, file or relation property set to «one» refuses the whole row when it gets more                                                                | The rest of the row is sent, the property is listed after the push, and both sides keep their value until you shorten it in the note                                                                                                                                                                                                                                                                                                 |
| External files in a file property                  | Pull writes the URL only, not the display name Notion shows                                                                                             | Re-pushing the row shows the URL as the name. Uploaded files keep their names                                                                                                                                                                                                                                                                                                                                                        |
| Large attachments                                  | Notion's upload limit per file (5 MB on the Free plan)                                                                                                  | The file stays in the vault and Notion gets a `📎 name` placeholder line                                                                                                                                                                                                                                                                                                                                                             |
| Notion autolinks                                   | Notion links text that looks like a domain (`config.md`, `example.com`)                                                                                 | The vault that pushed keeps its plain text; a fresh pull gets the link                                                                                                                                                                                                                                                                                                                                                               |
| Custom emoji · link previews                       | The Notion API cannot create them                                                                                                                       | Pulled as text or a link; push does not recreate them                                                                                                                                                                                                                                                                                                                                                                                |
| Meeting-note contents                              | The API cannot write meeting notes — they arrive as a read-only `[!meeting]` callout, and text typed inside it stays in the vault                       |
| Merged table cells                                 | The API cannot create a cell spanning columns — a pulled table has the cells split                                                                      |
| Dashboard, form, chart and map views               | Obsidian Bases has table, list, cards and kanban views only — these stay in the `.notion.json` sidecar (the API cannot create dashboards at all)        |
| Callout aliases and folding (`[!faq]-`, `[!tldr]`) | Notion callouts have no type name or fold state                                                                                                         | Kept for other vaults in the `_im-nobsidian` database Notion gets under your sync root (`sync.metaStore`, on by default). With it off, a fresh vault gets the base type with the same icon (`[!question]`)                                                                                                                                                                                                                           |
| File names that differ from `title:`               | A Notion page has a title, not a file name                                                                                                              | Since v0.25.0 the same database keeps the file name, so a new vault gets `plan.md` as `plan.md`. Notes pushed earlier get it when next pushed; renaming only the file does not rename it in vaults that already have the note                                                                                                                                                                                                        |
| Edits from the same token elsewhere                | Another device using the same integration token looks like this tool's own write                                                                        | Since v0.15.0 a note synced at least once is checked by its content, so the edit is pulled, not overwritten. A page this vault created and hasn't synced since relies on time and editor only. A Notion edit made within about a second of a push can still be overwritten — Notion has no conditional write ([ADR-017](docs/02-architecture/adr/017-same-minute-remote-edit.md))                                                    |
| Edits made in Notion during a push                 | A push reads the page and then writes it; the API can compare the body in the same request, but not properties                                          | Since v0.25.0 the body is replaced only if it is still what was read, so an edit made in between is kept and pulled next. A property edited in that instant, or a page over about 440 KB, can still be overwritten                                                                                                                                                                                                                   |
| A folder holding only its folder note              | A Notion page without subpages is the same whether it was a note or a folder                                                                            | The vault that pushed keeps `fn/fn.md`; another vault receives `fn.md`. Subpages added later land in `fn/` beside `fn.md` in that vault                                                                                                                                                                                                                                                                                              |
| `\|` inside code in a table cell                   | A pipe in a table cell must be written `\|`, and Obsidian shows the backslash inside code                                                               | Notion gets the plain pipe — only the vault display differs                                                                                                                                                                                                                                                                                                                                                                          |
| `$$` in running text                               | Notion reads a text `$$` as an empty equation, and `$$ x $$` sharing a line with text as empty equations around text                                    | An unpaired `$$` is sent as text and `$$ x $$` as an inline equation (since v0.4.0). A `$$` pair spread over several lines of one paragraph is math only in Obsidian                                                                                                                                                                                                                                                                 |

### One-time normalizations

These change how something is _written_, once, on the first round-trip — and are stable from then
on (`nobsi status` reports no churn afterwards). Nothing is lost; only the spelling settles on the
form Notion can actually store.

| You write                                | After the first round-trip                      | Why                                                                                                                                                                                          |
| ---------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `\[escaped\]`                            | `[escaped]`                                     | Notion stores plain text, not markdown escapes — a backslash cannot survive a store/export cycle. Consequence: `\[\[note\]\]` becomes a real wikilink, so escaping is not a way to hide one. |
| `%%im-nobsidian:toggle:start%%` … `:end` | `> [!toggle]- Title`                            | Notion returns toggles as `<details>`, which maps to the Obsidian callout form. The marker form is legacy input and still accepted.                                                          |
| A column list with _N_ columns           | One `%%im-nobsidian:column%%` marker per column | The marker opens a column rather than separating two, so the first column gets one too.                                                                                                      |

Escapes inside fenced or inline code are untouched, and `\\[` (an escaped backslash) is left alone
— only a genuine `\[` normalizes.

## Roadmap

```
v0.25.0 ✅ what you wrote stays: quotes, lists, links, code and badges keep meaning and
        spelling, Notion edits made during a push are kept, same file names in a new
        vault, nightly live regression (ADR-067~078)
v0.24.0 ✅ a new vault gets the same files and screens, two-vault judge (ADR-066)
v0.17.0 ✅ Obsidian Mobile (iOS, Android): no Node modules at load, sync-state DB through
        the vault API, written as soon as the app goes to the background (ADR-053)
v0.16.0 ✅ plugin has the CLI's settings and commands (Notion check, preview, verify),
        macOS NFD and case-only names, Obsidian-only files excluded by default, large
        vaults: 5,000-note first push without rate-limit stalls (ADR-050~052)
v0.15.0 ✅ heading/block links, linked views and .base views both ways, line merge
        (`merge`), interrupted writes resumed, lost sync-state DB relinks (ADR-048, 049)
v0.14.0 ✅ moving notes into, out of and between databases moves the same Notion page,
        from either side (ADR-047)
v0.13.0 ✅ database properties and views both ways — renames, deletions, type changes,
        sidecar edits, .base view edits (ADR-045, 046)
v0.12.0 ✅ HTML blocks ↔ .html attachments, long titles, read-only property edits undone,
        deletions seen on every pull (ADR-043, 044)
v0.11.0 ✅ path filters in the plugin, renames from Notion titles, folder moves both ways
v0.10.0 ✅ pages moved in Notion move in the vault (ADR-039)
v0.9.0 ✅ push creates Notion databases from the vault (schema, rows, relations,
        rollups, formulas, views, icons/covers), vault folders → Notion databases,
        column guides, several workspaces in one vault (connection folders), 42% fewer
        requests on a first pull, person/file properties survive a copy to another root,
        full-workspace E2E and a 172-note re-round-trip on the release candidate
v0.4.1 ✅ real-data round trip: 1,492-note push to a new root (346 → 1,492), synced-block
        originals left untouched, glued inline math, child links with `/` in the title,
        out-of-vault mention titles, no rewrite on pull right after push
v0.4.0 ✅ incremental sync like Obsidian Git (per-note push/pull/discard, line diff,
        periodic full reconcile, pull --rerender, --json), data safety (23 deep-QA
        defects and those found after: lost edits, duplicate pages, missed changes),
        block mode through the NFM converter, 3-file plugin, keychain token,
        real-vault copy E2E (3,235 files, 0 failures,
        no churn on repeat), 3980 tests
v0.3.2 ✅ render fidelity (toggles/tables/callouts/code fences — 15 defect classes +
        document-swallowing code-fence fix), sync resilience (pull stalls, network
        deadlines, Retry-After, 4 link classes, CLI exit codes), deleted DB-row
        restore, clean-slate 1268-note real-data E2E (churn-0, 0 render defects),
        1662 tests
v0.3.1 ✅ steady-churn elimination (same-title inline-DB folder separation,
        linked-view container dedup), Obsidian/HTML comment round-trip, page-mention
        URL fix, clean-slate 887-file real-data E2E (churn-0, lossless), 1285 tests
v0.3.0 ✅ round-trip fidelity sweep (comments/footnotes/highlights/table alignment/
        block spacing), incremental-pull gap fixes, --force full scan, Node 22+
v0.2.1  --version dynamic read fix, docs refresh, 1038 tests
v0.2.0  100% lossless·idempotent·convergent, invariant safety net, npm publish
v0.1.12 Pull fidelity + sync stability, nested DB→Bases, gallery covers, 777 tests
v1.0.0  → Community plugin submission (when the maintainer decides)
```

See [ROADMAP.md](docs/06-devlog/ROADMAP.md) for the full plan.

## Development

```bash
git clone https://github.com/JaylenAI/Im-Nobsidian.git
cd Im-Nobsidian
pnpm install
pnpm build
pnpm test
pnpm lint
pnpm typecheck
```

To run the `nobsi` command from your local build:

```bash
cd packages/cli && npm link && cd ../..
nobsi --version
```

### Project Structure

```
packages/
├── core/              # @im-nobsidian/core — sync engine
│   ├── src/
│   │   ├── converter/     # Markdown ↔ Notion conversion pipeline
│   │   ├── notion/        # Notion API client + property mapper
│   │   ├── state/         # SQLite state database
│   │   ├── sync/          # Orchestrator, change detection, vault FS
│   │   ├── view/          # DB view rendering + Bases .base file generator
│   │   └── utils/         # Hash, logger, sanitize
│   └── tests/
├── cli/               # im-nobsidian CLI (nobsi command)
└── obsidian-plugin/   # Obsidian plugin (sync sidebar + DB views)
    └── src/views/         # Svelte 5 components (Gallery/Board/Table/Calendar/List/Timeline + Sidebar)
```

## Contributing

Contributions welcome! See the [Contributing Guide](CONTRIBUTING.md) for setup, code style, and PR process.

```bash
git clone https://github.com/JaylenAI/Im-Nobsidian.git
cd Im-Nobsidian
pnpm install && pnpm build && pnpm test
```

## Privacy and Network Use

- **Account:** you need a Notion account and an internal integration token that you create
  yourself ([Getting Started](#1-create-a-notion-integration)). The plugin keeps the token in
  Obsidian's keychain; the CLI keeps it in `.im-nobsidian/config.json`.
- **Network:** the plugin and the CLI talk only to the Notion API (`api.notion.com`) and download
  attachments from Notion's own file hosts. Nothing is sent anywhere else. Requests run only when
  you ask for them (sync, status, refreshing the changes panel) or on the auto-sync
  interval you turn on.
- **Files:** the plugin reads and writes inside your vault only. It writes the sync state to
  `.im-nobsidian/` in the vault — with Node's file system API on desktop, and with Obsidian's vault
  API on mobile.
- **No telemetry, no ads, no payments.** The plugin is free and fully open source
  ([MIT](LICENSE)).

## Security

To report vulnerabilities, see [Security Policy](SECURITY.md).

## License

[MIT](LICENSE) — built by [@JaylenAI](https://github.com/JaylenAI).
