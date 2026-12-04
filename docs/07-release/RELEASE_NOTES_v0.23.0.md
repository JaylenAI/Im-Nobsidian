# Im-Nobsidian v0.23.0 — Sync Without Starting Over

> **Release date:** 2026-12-04
> **Focus:** large first pushes and fresh-vault pulls no longer redo work (first push of 150 notes 195 s → 63 s, fresh
> vault first pull about 62 s → 20.8 s), a second vault receives the same note as the first, Notion's new API version
> and Markdown v2 are used by default, Notion boards arrive as Bases kanban, and notes in the Notion trash are reported
> even with delete sync off (ADR-058 – ADR-065).

---

## English

### ✨ Added

- **A second vault receives the same note.** Forms Notion cannot hold — `%%comments%%`, folded callouts, table
  alignment, one-line lists, flow lists in frontmatter — are kept in a `_im-nobsidian` database under the sync root
  and applied when another vault or device first pulls the note. Only notes whose pull would differ are written
  (`sync.metaStore`, on by default; plugin setting 「다른 볼트에도 같은 꼴로 받기」).
- **Notion boards become Bases kanban** with the board's manual column order (`groupOrder`, empty column first).
  A vault kanban pushed to Notion is created as a gallery and reported.
- **Choose whether a row moved to another database adds its columns there** — `sync.rowMoveColumns: "add" | "omit"`
  (plugin setting 「행을 옮길 때 대상 DB 에 열 더하기」).
- **Notion trash notice** — with `sync.deleteSync` off, notes whose page is in the Notion trash are listed by pull,
  sync, status, `--json` (`remoteTrashed`) and the plugin. Before, they looked up to date until the next push failed.
- **`advanced.notionPlan`** (`standard` · `business`) — requests are sent up to 95 % of the plan's per-minute limit.
- **`conversion.markdownVersion`** (`v2` default · `v1`).
- **Randomised tests** — fast-check round trips of random notes and a two-vault + Notion state machine run in
  `pnpm test`.

### ⚡ Faster

- **Requests are paced by a 60-second window** instead of 350 ms per request. `advanced.rateLimitIntervalMs` is no
  longer read (a warning names it); the floor is `advanced.minRequestIntervalMs` (default 50).
- **First push creates link targets first**, so notes are not sent twice to fix links (150 notes: 576 → 182 requests,
  195 s → 63 s).
- **Databases are found with one search** instead of reading every page's children (157 → 13 requests), and the
  block → page table survives between runs (periodic full check about 130 s → 64 s).
- **A fresh vault's first pull** looks for databases inside blocks only under the pages it scans, instead of climbing
  every block owner in the workspace (about 62 s → 20.8 s, 190 → 51 requests).
- **Deletions are found with one trash search** per pull instead of retrieving tracked pages 15 at a time.

### 🐛 Fixed

- **A page title was written into the properties block** at the top of the Notion page when a note renamed in Notion
  was edited and pushed. Later renames in Notion were then ignored and the next push renamed the page back. The title
  now travels only as the page title, and a `title` left in an old block is ignored (the next push removes the block).
- **A quote right after a callout or toggle was received inside the callout**, and pushing the note moved it into the
  callout in Notion too.
- **Merge left a conflict when both sides only appended lines** at the same place (for example the end of a note).
  Both additions are kept, local first.
- **One changed key in a page's properties block rewrote every key**, turning `tags: [a, b]` into a block list.
- **Markdown v2 fixes:** inline math sent as text, `<details>` written as text not restored, a bookmark after a code
  block containing ` ``` ` pointing at a Notion block.
- **Database rows got `title:` only in the receiving vault** — it is now written only when the file name differs from
  the title.

### 🔁 Changed

- **Notion-Version `2026-12-01`** is sent as a code constant (`2025-09-03` with `markdownVersion: "v1"`). SDK
  `@notionhq/client` 5.34.
- **Databases under the root** go to the top of a new vault (`Tasks/`) like in Notion. Vaults that already use
  `databases/` keep it.
- **People without a name** (people properties, created-by, user mentions) are written as their email; push also
  matches by email.
- Row queries ask only for the properties they need (`filter_properties`).
- `pnpm test` runs once (`test:watch` to watch).

## 한국어

### ✨ 더한 것

- **두 번째 볼트도 같은 노트를 받습니다.** `%%주석%%` · 접힌 콜아웃 · 표 정렬 · 한 줄 목록 · frontmatter 의 한 줄 목록처럼 Notion 에
  담기지 않는 표기를 동기화 루트 아래 `_im-nobsidian` DB 에 두고, 다른 볼트 · 기기가 처음 받을 때 되살립니다. 받으면 달라지는 노트만
  적습니다(`sync.metaStore`, 기본 켬 · 설정 「다른 볼트에도 같은 꼴로 받기」).
- **Notion 보드 → Bases 칸반** — 보드의 열 차례(`groupOrder`, 값 없는 열이 맨 앞)도 옮깁니다. 볼트의 칸반은 Notion 에 갤러리로 만들고
  알립니다.
- **행을 다른 DB 로 옮길 때 열을 더할지** — `sync.rowMoveColumns: "add" | "omit"`(설정 「행을 옮길 때 대상 DB 에 열 더하기」).
- **Notion 휴지통 알림** — 삭제 동기화가 꺼져 있어도 Notion 휴지통에 든 노트를 pull · sync · status · `--json`(`remoteTrashed`) · 플러그인이
  알립니다.
- **`advanced.notionPlan`** — 요금제 분당 한도의 95% 까지 보냅니다. **`conversion.markdownVersion`**(`v2` 기본).
- **무작위 시험** — 무작위 노트 왕복과 두 볼트 + Notion 상태기계가 `pnpm test` 에서 돕니다.

### ⚡ 빨라진 것

- 요청 간격 350ms → 60초 창의 요청 수(`advanced.minRequestIntervalMs`, 기본 50). `advanced.rateLimitIntervalMs` 는 읽지 않습니다(경고).
- 첫 push 는 링크 대상부터 만듭니다 — 노트 150개 195초 → 63초(요청 576 → 182).
- DB 찾기 157 → 13 요청 · 주기 전체 대조 약 130초 → 64초 · 새 볼트 첫 pull 약 62초 → 20.8초 · 삭제 찾기는 휴지통 검색 1회.

### 🐛 고친 것

- **페이지 제목이 속성 블록에 들어갔습니다** — Notion 에서 제목을 바꾼 노트를 고쳐 올리면 제목이 본문 맨 위 YAML 블록에 들어가, 그 뒤
  Notion 의 제목 변경을 받지 못하고 다음 push 가 제목을 되돌렸습니다. 이제 제목은 페이지 제목으로만 오가고, 예전 블록의 `title` 은
  받지 않습니다(다음 push 가 블록을 걷습니다).
- **콜아웃 · 토글 바로 뒤의 인용이 콜아웃 안으로 들어갔습니다.**
- **양쪽이 덧붙이기만 했는데 merge 가 충돌로 남겼습니다** — 둘 다 둡니다(로컬 먼저).
- **페이지 속성 블록의 키 하나가 바뀌면 모든 키를 다시 적었습니다**(`tags: [a, b]` 가 줄 목록으로).
- **Markdown v2** — 인라인 수식이 글자로 · `<details>` 되살리기 · 코드 뒤 북마크.
- **DB 행의 `title:` 이 받은 볼트에만 생겼습니다** — 파일 이름이 제목과 다를 때만 적습니다.

### 🔁 바뀐 것

- **Notion-Version `2026-12-01`** 을 코드에서 정합니다(`v1` 이면 `2025-09-03`). SDK 5.34.
- **루트 아래 DB 는 새 볼트에서 맨 위**(`Tasks/`)에 받습니다. 이미 `databases/` 를 쓰는 볼트는 그대로입니다.
- **이름 없는 사람은 이메일로** 적고, push 도 이메일로 찾습니다.

### 알려진 한계

- Notion API 로 지운 블록은 페이지 수정 시각이 바뀌지 않을 때가 있어 다음 pull 이 늘 잡는다고 보장하지 못합니다(`pull --rerender`).
- Notion 에서 새로 만들거나 휴지통에 넣은 페이지는 Notion 검색 색인 때문에 40~50초쯤 뒤의 pull 부터 보입니다.
- 같은 줄을 양쪽에서 고치면 merge 도 충돌로 남깁니다. 본문 구간 교체(`update_content`)는 쓰지 않습니다(ADR-062).
- 새 볼트와의 표기 차이(내용은 같음): 폴더 노트 자리(`X/X.md` · `X.md`) · 끝 줄바꿈 · 빈 줄로 띄운 연달은 인용.
- Notion 「보관」은 이 개발 환경에서 재현하지 못해 확인하지 않았습니다.

---

## Verification

- **Tests:** core 4,578 · cli 185 · plugin 512 (5,275 passed, 9 skipped) with build, lint, format, typecheck and the
  release check, and CI on Linux (Node 22, 24), macOS, Windows and the newest dependencies in range. New regression
  tests failed on the code before their fixes.
- **Real Notion (CLI):** the 20 scenarios of the 2026-12-04 audit were run again on a new probe with the dev build —
  19 passed (first push 17.4 s, fresh vault 23.1 s, every second push and pull without changes, manual conflict kept
  the file, merge joined edits on different lines, trash notice, database property and rows both ways, page move and
  rename); Notion «archive» could not be created in the test workspace. Each phase also had its own real-Notion run
  (see ADR-058 – ADR-065).
- **Obsidian 1.15.1 (isolated profile):** a fresh vault shows the folded callout, table alignment, `Tasks/` at the top
  and the `%%comment%%` like the original vault; a Notion board opens as kanban in Notion's column order.

---

## Upgrading

- **The Obsidian plugin now needs Obsidian 1.14.0 or newer** (Bases kanban). Older Obsidian keeps 0.22.0.
- **The first push creates a `_im-nobsidian` database under the sync root.** Set `sync.metaStore: false` (plugin
  setting 「다른 볼트에도 같은 꼴로 받기」) before upgrading if you do not want it.
- **Markdown v2 and Notion-Version `2026-12-01` are the default.** To stay on the old format set
  `conversion.markdownVersion: "v1"`.
- `advanced.rateLimitIntervalMs` is ignored — use `advanced.minRequestIntervalMs` and `advanced.notionPlan`.
- The local state database is unchanged; going back to 0.22.0 needs no migration (the `_im-nobsidian` database stays
  in Notion until you delete it).

```bash
npm install -g im-nobsidian@0.23.0
npm install @im-nobsidian/core@0.23.0
```

**Obsidian plugin:** download `main.js`, `manifest.json` and `styles.css` from this release into
`<vault>/<config folder>/plugins/im-notion-sync/`, or update through BRAT.

**Full changelog:** [`docs/06-devlog/CHANGELOG.md`](../06-devlog/CHANGELOG.md)
