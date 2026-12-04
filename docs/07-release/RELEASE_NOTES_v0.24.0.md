# Im-Nobsidian v0.24.0 — Same Vault Twice

> **Release date:** 2026-12-04
> **Focus:** a vault that pulls the same Notion for the first time now gets the same files and the same screens as
> the original vault, apart from what the Notion API cannot carry (meeting-note bodies, merged table cells). A new
> judge script checks this file by file (ADR-066).

---

## English

### ✨ Added

- **Two-vault judge** — `node packages/core/scripts/judge-vaults.mjs <original> <fresh>` compares every file byte by
  byte. A file that differs must be explained by a known Notion API limit, otherwise the exit code is 1. It prints
  counts only unless you pass `--paths`.
- **Notion meeting notes** arrive as a read-only `[!meeting]` callout. Before, the raw tag stayed in the note and
  Notion refused any later push of that note ("would delete meeting notes"). Now the push keeps the meeting note
  intact (checked with Markdown v1 and v2). Text you type inside the callout does not reach Notion — the API cannot
  write meeting notes.
- **State-machine tests** for renames, deletes and restores across two vaults and Notion, and for database row
  properties edited in three places.

### 🔁 Changed

- **Quotes** — consecutive `>` lines become one Notion quote with line breaks; consecutive Notion quote blocks become
  separate quotes in the vault. Before, the two were swapped on the way.
- **Final newline** — pulled notes end with exactly one newline. A note you wrote another way keeps its form for other
  vaults through the `_im-nobsidian` database.
- **Notes with sub-pages next to them** (`N.md` + `N/`) arrive in a new vault the same way, not as a folder note
  (`layout` column in the `_im-nobsidian` database, added once to existing databases).
- **Calendar and timeline views** degraded to a date-sorted table now show the date column (and the end date for a
  timeline) instead of names only.

### 🐛 Fixed

- After Notion refused a push, its unfinished-write record stayed; the next push from this vault could overwrite
  what another vault using the same token had written in between.
- With `sync.renameOnTitleChange` on, two vaults that renamed the same note differently kept different file names
  forever, and a note deleted in one vault came back under its old name after a Notion title change.
- A database row edited in the vault arrived in a new vault with a different frontmatter key order and with empty
  values dropped.

---

## 한국어

### ✨ 더한 것

- **두 볼트 판정기** — `node packages/core/scripts/judge-vaults.mjs <원래 볼트> <새 볼트>`. 파일마다 바이트로 견주고, 다른 파일은 알려진
  API 한계가 설명해야 합니다. 아니면 종료코드 1. 기본은 개수만 냅니다(`--paths` 로 경로).
- **Notion 회의록** — 읽기 전용 콜아웃(`[!meeting]`)으로 받습니다. 예전에는 날 태그가 남았고 그 노트를 고쳐 올리면 Notion 이 거절했습니다.
  이제 고쳐 올려도 회의록이 그대로 남습니다(v1 · v2 실측). 콜아웃 안에 적은 글은 Notion 에 가지 않습니다(API 한계).
- **상태기계 시험** — 두 볼트 · Notion 의 이름 바꾸기 · 지우기 · 되살리기, 세 곳에서 고친 DB 행 속성.

### 🔁 바뀐 것

- **인용** — 빈 줄 없이 이은 `>` 줄은 Notion 에서 인용 하나, 잇단 인용 블록은 볼트에서 따로 된 인용입니다.
- **끝 줄바꿈** — 받은 노트는 줄바꿈 하나로 끝납니다. 다르게 쓴 노트는 메타 DB 가 그 꼴을 다른 볼트에 전합니다.
- **하위 페이지를 옆에 둔 노트**(`N.md` + `N/`) — 새 볼트도 같은 자리로 받습니다(메타 DB `layout` 열, 예전 DB 에는 한 번 더합니다).
- **격하한 달력 · 타임라인 보기** — 날짜순 표에 날짜(타임라인은 끝 날짜까지) 열을 둡니다.

### 🐛 고친 것

- Notion 이 거절한 push 의 기록이 남아, 같은 토큰의 다른 볼트가 그 뒤 고친 것을 다음 push 가 덮어쓸 수 있던 것.
- `renameOnTitleChange` 를 켠 두 볼트가 따로 이름을 바꾸면 파일 이름이 영영 갈리던 것 · 볼트에서 지운 노트가 Notion 제목이 바뀐 뒤 옛
  이름으로 되살아나던 것.
- 고쳐 올린 DB 행의 frontmatter 키 차례 · 지운 빈 값이 새 볼트에서 달랐던 것.

### 알려진 한계

- 병합된 표 칸(colspan)은 Notion API 가 만들지 못합니다 — 받으면 칸이 풀립니다.
- 회의록 내용 · 대시보드 · 양식 · 차트 · 지도 보기는 볼트에서 만들거나 고칠 수 없습니다(양식 · 차트 · 지도는 사이드카에 보존하고 알립니다).
  Obsidian 1.15.1 의 Bases 보기는 표 · 목록 · 카드 · 칸반 넷뿐입니다.
- `renameOnTitleChange` 가 꺼져 있으면(기본) Notion 에서 바꾼 제목이 다른 볼트의 파일 이름을 바꾸지 않습니다.
- Notion 에서 새로 만들거나 바꾼 것은 검색 색인 때문에 40~60초쯤 뒤의 pull 부터 보일 수 있습니다.
- API 로 지운 블록 감지 · 같은 줄 충돌은 v0.23.0 과 같습니다.

---

## Verification

- **Tests:** core 4,609 · cli 185 · plugin 512 (5,306 passed, 9 skipped) with build, lint, typecheck. The structural
  state machine also ran 400 random cases and the row state machine 300. New regression tests failed on the code
  before their fixes.
- **Real Notion (CLI, probe):** the original vault and a fresh vault — 22 files, 21 byte-identical, 1 differing only
  inside a meeting-note callout (API limit): judge PASS. Meeting notes pushed with v1 and v2 kept the Notion block.
  Two vaults renaming the same note differently converged on the later name, judge PASS. All nine view types the API
  can create were made on one database and pulled; the dashboard view cannot be created by the API.
- **Obsidian 1.15.1 (isolated profile):** both vaults opened side by side; the visible text of all 19 notes and
  `.base` files matched except the same meeting-note callout. The board opens as kanban in Notion's column order and
  the timeline as a table with start and end dates.
- **Not checked:** the refused-push fix only in unit tests (a refusal was not recreated in Notion); what Notion shows
  for API-made views without a column list.

---

## Upgrading

- The first sync adds a `layout` column to an existing `_im-nobsidian` database once. If it cannot (permissions),
  sync goes on without it — notes are the same, only the sub-page placement in new vaults may differ.
- The local state database is unchanged; going back to 0.23.0 needs no migration.

```bash
npm install -g im-nobsidian@0.24.0
npm install @im-nobsidian/core@0.24.0
```

**Obsidian plugin:** download `main.js`, `manifest.json` and `styles.css` from this release into
`<vault>/<config folder>/plugins/im-notion-sync/`, or update through BRAT.

**Full changelog:** [`docs/06-devlog/CHANGELOG.md`](../06-devlog/CHANGELOG.md)
