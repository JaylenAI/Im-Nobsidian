# Im-Nobsidian v0.25.0 — What You Wrote Stays

> **Release date:** 2026-12-22
> **Focus:** quotes, lists, links, code and images keep their meaning in Notion and their exact spelling in the vault;
> an edit made in Notion during a push is no longer overwritten; and a new vault receives notes under the same file
> names (ADR-067 ~ ADR-078).

---

## English

### ⚠️ Read before upgrading

- **Pages already in Notion are not rewritten.** Shapes fixed in this release (split quotes, images that left their
  list, badges without a link, links to the wrong same-named note, Markdown links turned into web addresses, file
  names) are corrected for each note **when you next edit and push it**.
- Pulling converts about 17% slower than 0.24.0 (118 notes: 16.7 s → 19.5 s of conversion, measured on one machine).
  Creating or editing a note costs one more read request.

### ✨ Added

- **Same file names in every vault** — a note whose `title:` differs from its file name (`plan.md`, `title: This year`)
  arrives in a new vault as `plan.md`, not `This year.md` (`file` column in the `_im-nobsidian` database, ADR-078).
- **Archived pages** — archiving a page in Notion shows up as `notion-archived: true` in the note, and writing it in
  the vault archives the page. Before, archived rows silently vanished from queries (ADR-067).
- **Nightly live regression** — `node scripts/nightly/run.mjs` builds, edits and compares pages in a real workspace,
  then trashes what it made.

### 🛡️ Data safety

- **Edits made in Notion while a push is running are kept.** The body is replaced only if it is still what was read
  (ADR-070). Properties have no such check in the API.
- **Edits by another device within the minute a note was created** are pulled, not overwritten.
- **A vault that lost its sync state** recognises notes by their `title:` too. Before, pull received a second copy of
  such notes and push could create the pages again (ADR-078).
- **One refused property no longer blocks the row** — a "one entry only" property that gets more is left out and
  reported; the rest is sent (ADR-068).
- **Error logs no longer contain the text of the note** — a note with broken YAML printed its whole content.

### 🐛 Fixed

- **Dates** — a time with seconds and no time zone moved by the UTC offset, and an impossible date became next month
  (ADR-069).
- **Quotes** — an Obsidian quote holding a list, table, code or attachment is one Notion quote with children, not
  pieces (ADR-073).
- **Lists** — images and files inside a list item stay in that item and numbering continues (ADR-077). Empty and
  coloured items, and paragraphs under an item, survive.
- **Code and literal characters** — inline code, `%%`, `==` and list markers that are plain text in Notion stay plain
  text both ways (ADR-072). A toggle heading without children no longer swallows the text after it.
- **Links** — a link to one of several same-named notes goes to the note Obsidian opens (ADR-075). Markdown links and
  images into the vault (`[text](note.md)`, `![](a.png)`) work like wikilinks (ADR-076).
- **Badges, inline images, math, code across lines** keep their link and symbols; a table cell with an image no longer
  makes Notion refuse the note (ADR-074).
- **Pulling back a note you edited** leaves the lines you did not touch as you wrote them (ADR-071), and a sync right
  after a push does not rewrite the note.
- **Database rows with note links** were rewritten and counted as updated on repeated pulls; merging both sides could
  leave `[[notion:…]]` text in the vault.
- Pulling more than 15 minutes after a preview lost comments, folding and table alignment in a new vault.

### Known limits

- Two devices using the same token: a note created beyond the first 50 of one run, edited elsewhere within that same
  minute, is not noticed.
- Files inside table cells stay in the vault (no API). Emphasis arrives as `*` in a new vault: Notion does not keep
  `_` apart from `*`.
- Renaming only the file of a note that has its own `title:` does not rename it in vaults that already have it.

---

## 한국어

### ⚠️ 올리기 전에

- **이미 Notion 에 있는 페이지를 멋대로 다시 쓰지 않습니다.** 이번에 고친 모양(조각난 인용 · 목록 밖으로 나간 그림 · 링크를 잃은 배지 ·
  이름이 같은 다른 노트로 간 링크 · 웹 주소가 된 마크다운 링크 · 파일 이름)은 그 노트를 **다음에 고쳐 올릴 때** 바로잡힙니다.
- 받을 때의 변환이 0.24.0 보다 약 17% 느립니다(노트 118개: 16.7초 → 19.5초, 한 PC 실측). 노트를 만들거나 고칠 때 읽기 요청이 하나 늘었습니다.

### ✨ 더한 것

- **어느 볼트나 같은 파일 이름** — `title:` 이 파일 이름과 다른 노트(`plan.md` · `title: 올해 계획`)를 새 볼트도 `plan.md` 로 받습니다
  (메타 DB `file` 열, ADR-078).
- **보관한 페이지** — Notion 의 보관이 노트의 `notion-archived: true` 로 오고, 볼트에 적으면 보관합니다. 예전에는 보관한 행이 말없이
  빠졌습니다(ADR-067).
- **야간 실 Notion 회귀** — `node scripts/nightly/run.mjs`.

### 🛡️ 데이터 안전

- **push 하는 사이 Notion 에서 고친 글이 남습니다.** 본문은 읽은 그대로일 때만 바꿉니다(ADR-070). 속성은 API 에 그런 견줌이 없습니다.
- 노트를 만든 그 분 안에 다른 기기가 고친 글을 덮지 않고 받습니다.
- **동기화 상태를 잃은 볼트**가 `title:` 로도 제 노트를 알아봅니다. 예전에는 pull 이 한 벌을 더 받고 push 가 페이지를 또 만들 수 있었습니다.
- 「한 개만」 속성이 거절돼도 그 속성만 빼고 보내고 알립니다(ADR-068).
- **오류 로그에 노트의 글이 찍히지 않습니다.** YAML 이 깨진 노트는 글 전체가 찍혔습니다.

### 🐛 고친 것

- **날짜** — 시간대 없는 초 단위 시각이 UTC 차이만큼 밀리고, 없는 날짜가 다음 달이 되던 것(ADR-069).
- **인용** — 목록 · 표 · 코드 · 첨부가 든 인용은 Notion 인용 하나입니다(ADR-073).
- **목록** — 항목 속 그림 · 파일이 그 항목 안에 있고 번호가 이어집니다(ADR-077). 빈 항목 · 색 있는 항목 · 항목에 딸린 문단이 남습니다.
- **코드와 글자인 기호** — 인라인 코드 · `%%` · `==` 가 어느 쪽으로도 바뀌지 않습니다(ADR-072). 자식 없는 토글 제목이 뒤의 글을 삼키지 않습니다.
- **링크** — 이름이 같은 노트가 여럿이면 Obsidian 이 여는 노트로 갑니다(ADR-075). `[글](노트.md)` · `![](그림.png)` 는 위키링크와 같습니다(ADR-076).
- **배지 · 글에 섞인 그림 · 수식 · 줄을 넘는 코드**가 링크와 기호를 지킵니다(ADR-074).
- 고친 노트를 다시 받아도 고치지 않은 줄은 글자 그대로입니다(ADR-071). 올린 직후의 sync 가 노트를 다시 쓰지 않습니다.
- **노트 링크가 든 DB 행**을 받을 때마다 다시 쓰던 것, 합칠 때 `[[notion:…]]` 글자가 남던 것.
- 미리 보기 뒤 15분 넘게 지나 새 볼트가 받으면 주석 · 접힘 · 표 정렬을 잃던 것.

### 알려진 한계

- 같은 토큰을 쓰는 기기 둘: 한 번에 50개를 넘겨 만든 노트를 다른 기기가 그 분 안에 고치면 알아채지 못합니다.
- 표 칸의 첨부 파일은 볼트에만 있습니다(API 없음). 새 볼트는 강조를 `*` 로 받습니다(Notion 은 `_` 와 가르지 않습니다).
- `title:` 을 따로 적은 노트의 파일 이름만 바꾸면, 이미 받은 다른 볼트의 이름은 그대로입니다.

---

## Verification

- **Tests:** 5,803 passed, 9 skipped (core, CLI, plugin, repository) with build, lint, format and type checks. The new
  regression tests of the last fixes were run against the code before each fix and failed there.
- **Real Notion (CLI):** the nightly run passed all five cases — block shapes, two vaults, links, edits racing a push,
  random notes. A vault with `title:` ≠ file name: 24 files identical, 1 test fixture with made-up block ids differs.
  A database vault with note links: identical, later syncs report no changes. A vault pushed by 0.24.0 whose state was
  deleted: push stops, pull relinks all four notes and adds no file.
- **Obsidian 1.12.4 (isolated, plugin):** first pull, an edit and a new note made in Obsidian, sync, then pull with the
  CLI: 8 of 8 files identical, the next sync reports no changes.
- **Real vault copy, offline:** 4,614 notes converted both ways and compared with 0.24.0: no errors. Pulled back
  unchanged, 3 notes lose a spelling that 0.24.0 kept. If a page pushed by 0.24.0 is edited in Notion **before** its
  note is pushed again, 39 of these notes take an older shape on pull (0.24.0 itself kept 20 of them).
- **Not checked:** iOS and Android devices, the Business plan's request limit, a page that is really archived (the test
  workspace lacks the feature), Notion's own error text for one-entry file and person properties, Obsidian 1.14+ with
  this build, and the nightly run over several days.

---

## Upgrading

- The first sync adds a `file` column to an existing `_im-nobsidian` database once. Without permission to do so, notes
  are the same and only file names in new vaults follow the title.
- The local state database needs no migration.

```bash
npm install -g im-nobsidian@0.25.0
npm install @im-nobsidian/core@0.25.0
```

**Obsidian plugin:** download `main.js`, `manifest.json` and `styles.css` from this release into
`<vault>/<config folder>/plugins/im-notion-sync/`, or update through BRAT.

**Full changelog:** [`docs/06-devlog/CHANGELOG.md`](../06-devlog/CHANGELOG.md)
