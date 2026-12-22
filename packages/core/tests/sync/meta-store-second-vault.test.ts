/**
 * ADR-061 — 두 번째 볼트도 로컬 표기를 받는다. 볼트 A 가 올린 노트의 주석 · 콜아웃 접힘 · 별칭 · 표 정렬이
 * 새 볼트 B 의 첫 pull 에 같은 꼴로 온다(2026-12-04 감사 F4). 메타 DB 는 로컬에만 있는 것이 든 노트만 적고,
 * 볼트로 받지 않는다.
 *
 * 볼트마다 따로 StateDB · 메모리 볼트를 두고 메모리 Notion 하나를 함께 쓴다.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { SyncOrchestrator } from "../../src/sync/orchestrator.js";
import { StateDB } from "../../src/state/state-db.js";
import { DEFAULT_CONFIG } from "../../src/types/config.js";
import { hasLocalOnlyForm, META_DB_TITLE } from "../../src/sync/notion-meta-store.js";
import { createConfig } from "../helpers/mock-orchestrator.js";
import { MemoryVault, memoryNotion } from "../helpers/memory-sync.js";

const ROOT = "root-page-id";

const RICH = [
  "첫 문단 %%문장 속 메모%% 이어서.",
  "",
  "> [!faq]- 접힌 별칭",
  "> 콜아웃 본문.",
  "",
  "| 왼쪽 | 오른쪽 |",
  "|:--|--:|",
  "| 1 | 2 |",
  "",
  "<!-- 끝 메모 -->",
  "",
  "뒤 문단",
  "",
].join("\n");

const PLAIN = ["그냥 문단.", "", "- 항목", ""].join("\n");

/** 메모리 Notion 에 메타 DB 를 만들고 찾는 길을 단다 — DB 의 data source 는 DB 와 같은 id 다. */
function withMetaDatabases(notion: ReturnType<typeof memoryNotion>) {
  const dbs = new Map<string, { parent: string; title: string }>();
  const client = notion.client as unknown as Record<string, unknown>;
  let n = 0;
  client.createDatabase = async (params: { parentPageId: string; title: string }) => {
    const databaseId = `dbmeta00-0000-4000-8000-${String(++n).padStart(12, "0")}`;
    dbs.set(databaseId, { parent: params.parentPageId, title: params.title });
    return { databaseId, dataSourceId: databaseId };
  };
  client.getDatabaseMeta = async (id: string) => ({
    databaseId: id,
    title: dbs.get(id)?.title ?? "",
    dataSources: [{ id, name: "" }],
    properties: {},
    isInline: false,
    parentPageId: dbs.get(id)?.parent ?? null,
  });
  client.findChildDatabase = async (parent: string, title: string) => {
    const found = [...dbs].find(([, db]) => db.parent === parent && db.title === title);
    return found ? { databaseId: found[0], dataSourceId: found[0] } : null;
  };
  return dbs;
}

describe("두 번째 볼트의 로컬 표기(ADR-061)", () => {
  let tempDir: string;
  let notion: ReturnType<typeof memoryNotion>;
  let metaDbs: Map<string, { parent: string; title: string }>;
  const opened: StateDB[] = [];

  const vaultOf = (name: string) => {
    const db = StateDB.open(join(tempDir, `${name}.db`));
    opened.push(db);
    const vault = new MemoryVault();
    const orchestrator = new SyncOrchestrator(
      createConfig({
        notion: { token: "ntn_test_token", rootPageId: ROOT, databases: [] },
        advanced: { ...DEFAULT_CONFIG.advanced, retryWaitMs: 0 },
      }),
      db,
      notion.client as never,
      vault.fs(),
    );
    return { db, vault, orchestrator };
  };

  const metaRows = () =>
    [...notion.pages.values()].filter(
      (page) => page.parentType === "database" && metaDbs.has(page.parent) && !page.archived,
    );

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "im-nobsidian-meta-"));
    notion = memoryNotion();
    metaDbs = withMetaDatabases(notion);
  });

  afterEach(async () => {
    for (const db of opened.splice(0)) db.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("볼트 A 가 올린 주석 · 접힘 · 별칭 · 표 정렬이 새 볼트 B 의 첫 pull 에 그대로 온다", async () => {
    const a = vaultOf("a");
    a.vault.write("Rich.md", RICH);
    a.vault.write("Plain.md", PLAIN);
    expect(await a.orchestrator.push()).toMatchObject({ created: 2, failed: [] });

    // 메타 DB 는 루트 아래 하나, 행은 로컬에만 있는 것이 든 노트 하나뿐.
    expect([...metaDbs.values()]).toEqual([{ parent: ROOT, title: META_DB_TITLE }]);
    expect(metaRows()).toHaveLength(1);
    const body = notion.pages.get(a.db.getByPath("Rich.md")!.notionPageId!)!.body;
    expect(body).not.toContain("문장 속 메모");

    const b = vaultOf("b");
    expect(await b.orchestrator.pull()).toMatchObject({ failed: [] });
    expect(b.vault.read("Rich.md")).toBe(RICH);
    expect(b.vault.read("Plain.md")).toBe(PLAIN);
    // 메타 DB 는 볼트로 오지 않는다.
    expect([...b.vault.files.keys()].some((path) => path.includes(META_DB_TITLE))).toBe(false);
  });

  it("눈에 띄는 표기가 없어도 받으면 달라지는 노트(두 칸 들여쓴 목록 · 코드 언어 별칭 · 빈 줄 배치 · 끝 줄바꿈)는 적는다 — 새 볼트가 같은 바이트로 받는다(P29)", async () => {
    const a = vaultOf("a");
    const indented = ["- 위", "  - 두 칸 아래", "", "", "문단", ""].join("\n");
    a.vault.write("Indented.md", indented);
    a.vault.write("Code.md", "본문\n\n```js\nx\n```\n");
    a.vault.write("Plain.md", PLAIN);
    a.vault.write("Heading.md", "# 제목\n본문\n");
    a.vault.write("NoNewline.md", "# 제목\n\n본문");
    a.vault.write("Standard.md", "# 제목\n\n본문\n");
    await a.orchestrator.push();
    // 받으면 같은 노트(Plain · Standard)만 적지 않는다.
    expect(metaRows()).toHaveLength(4);

    const b = vaultOf("b");
    await b.orchestrator.pull();
    for (const path of [
      "Indented.md",
      "Code.md",
      "Plain.md",
      "Heading.md",
      "NoNewline.md",
      "Standard.md",
    ]) {
      expect(b.vault.read(path)).toBe(a.vault.read(path));
    }
  });

  it("Notion 에서 본문을 고쳐도 B 는 고친 글과 A 의 표기를 함께 받는다", async () => {
    const a = vaultOf("a");
    a.vault.write("Rich.md", RICH);
    await a.orchestrator.push();
    const pageId = a.db.getByPath("Rich.md")!.notionPageId!;
    notion.edit(pageId, (page) => {
      page.body = page.body.replace("뒤 문단", "뒤 문단 — Notion 에서 고침");
    });

    const b = vaultOf("b");
    await b.orchestrator.pull();
    expect(b.vault.read("Rich.md")?.trimEnd()).toBe(
      RICH.replace("뒤 문단", "뒤 문단 — Notion 에서 고침").trimEnd(),
    );
  });

  it("A 가 로컬 표기를 모두 지우면 행을 비운다 — 다음 볼트는 지운 꼴로 받는다", async () => {
    const a = vaultOf("a");
    a.vault.write("Rich.md", RICH);
    await a.orchestrator.push();
    const stripped = RICH.replace(" %%문장 속 메모%%", "")
      .replace("[!faq]- ", "[!question] ")
      .replace("|:--|--:|", "| --- | --- |")
      .replace("<!-- 끝 메모 -->\n\n", "");
    a.vault.write("Rich.md", stripped);
    expect(await a.orchestrator.push()).toMatchObject({ updated: 1, failed: [] });
    expect(metaRows()).toHaveLength(1);

    const c = vaultOf("c");
    await c.orchestrator.pull();
    expect(c.vault.read("Rich.md")?.trimEnd()).toBe(stripped.trimEnd());
  });

  it("B 에서 고친 노트는 B 의 글로 되살린다 — 메타 노트가 덮지 않는다", async () => {
    const a = vaultOf("a");
    a.vault.write("Rich.md", RICH);
    await a.orchestrator.push();
    const b = vaultOf("b");
    await b.orchestrator.pull();
    const mine = b.vault.read("Rich.md")!.replace("%%문장 속 메모%%", "%%B 의 메모%%");
    b.vault.write("Rich.md", mine);
    expect(await b.orchestrator.push()).toMatchObject({ failed: [] });

    // B 가 올린 노트가 메타 노트가 된다 — 다음 새 볼트는 B 의 메모를 받는다.
    const c = vaultOf("c");
    await c.orchestrator.pull();
    expect(c.vault.read("Rich.md")).toContain("%%B 의 메모%%");
  });

  it("하위 페이지를 둔 노트 — 새 볼트도 링크 줄 없이, 폴더 노트 · 폴더 옆 노트를 같은 자리에 받는다(P29)", async () => {
    const a = vaultOf("a");
    a.vault.write("X/X.md", "폴더 노트 글\n");
    a.vault.write("X/Y.md", "하위\n");
    a.vault.write("N.md", "노트 글\n");
    a.vault.write("N/M.md", "노트의 하위\n");
    a.vault.write("N/M/K.md", "손자\n");
    expect((await a.orchestrator.push()).failed).toEqual([]);

    const b = vaultOf("b");
    expect((await b.orchestrator.pull()).failed).toEqual([]);
    const notes = (vault: MemoryVault) =>
      Object.fromEntries(
        [...vault.files.entries()]
          .filter(([path]) => path.endsWith(".md"))
          .map(([path, file]) => [path, file.content])
          .sort(),
      );
    expect(notes(b.vault)).toEqual(notes(a.vault));
    for (const v of [a, b]) {
      const again = await v.orchestrator.sync();
      expect(again.push).toMatchObject({ created: 0, updated: 0 });
      expect(again.pull).toMatchObject({ created: 0, updated: 0 });
    }
  });

  it("Notion 에서 만들거나 옮겨 온 하위 페이지 — 볼트 A 와 새 볼트가 같게 받는다(P29)", async () => {
    const a = vaultOf("a");
    a.vault.write("N.md", "노트 글\n");
    a.vault.write("M.md", "엠\n");
    a.vault.write("F/F.md", "폴더 노트\n");
    a.vault.write("F/G.md", "지\n");
    a.vault.write("K.md", "케이\n");
    expect((await a.orchestrator.push()).failed).toEqual([]);
    const id = (path: string) => a.db.getByPath(path)!.notionPageId!;
    // Notion 에서 옮긴다 — 수정 시각은 그대로(ADR-039 실측).
    notion.pages.get(id("M.md"))!.parent = id("N.md");
    notion.pages.get(id("K.md"))!.parent = id("F/F.md");
    expect((await a.orchestrator.pull({ force: true })).failed).toEqual([]);

    const b = vaultOf("b");
    expect((await b.orchestrator.pull()).failed).toEqual([]);
    const notes = (vault: MemoryVault) =>
      Object.fromEntries(
        [...vault.files.entries()]
          .filter(([path]) => path.endsWith(".md"))
          .map(([path, file]) => [path, file.content])
          .sort(),
      );
    expect(notes(b.vault)).toEqual(notes(a.vault));
  });

  describe("제목과 다른 파일 이름(ADR-078)", () => {
    const titled = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`;
    const notes = (vault: MemoryVault) =>
      Object.fromEntries(
        [...vault.files.entries()]
          .filter(([path]) => path.endsWith(".md"))
          .map(([path, file]) => [path, file.content])
          .sort(),
      );
    const settled = async (...vaults: Array<ReturnType<typeof vaultOf>>) => {
      for (const v of vaults) {
        const again = await v.orchestrator.sync();
        expect(again.push).toMatchObject({ created: 0, updated: 0, failed: [] });
        expect(again.pull).toMatchObject({ created: 0, updated: 0, failed: [] });
      }
    };

    it("노트 · 폴더 노트 · 폴더 옆 노트를 새 볼트가 같은 이름으로 받는다 — 링크도 같다", async () => {
      const a = vaultOf("a");
      a.vault.write("plan.md", titled("올해 계획", "[[meeting]] · [[A/same]] · [[B/same]]"));
      a.vault.write("meeting.md", titled("회의록", "[[plan]]"));
      a.vault.write("X/X.md", titled("폴더 제목", "폴더 노트"));
      a.vault.write("X/child.md", titled("하위", "글"));
      a.vault.write("side.md", titled("옆 제목", "옆 노트"));
      a.vault.write("side/deep.md", titled("깊은 글", "글"));
      a.vault.write("A/same.md", titled("하나", "가"));
      a.vault.write("B/same.md", titled("둘", "나"));
      a.vault.write("natural.md", PLAIN);
      expect((await a.orchestrator.push()).failed).toEqual([]);
      expect(notion.pages.get(a.db.getByPath("plan.md")!.notionPageId!)!.title).toBe("올해 계획");

      const b = vaultOf("b");
      expect((await b.orchestrator.pull()).failed).toEqual([]);
      expect(notes(b.vault)).toEqual(notes(a.vault));
      await settled(a, b);
    });

    it("파일 이름을 바꾸면 다음 새 볼트는 새 이름으로, 제목과 같게 바꾸면 제목으로 받는다", async () => {
      const a = vaultOf("a");
      a.vault.write("one.md", titled("첫째", "가"));
      a.vault.write("two.md", titled("둘째", "나"));
      await a.orchestrator.push();
      a.vault.write("uno.md", a.vault.read("one.md")!);
      a.vault.files.delete("one.md");
      a.vault.write("둘째.md", a.vault.read("two.md")!);
      a.vault.files.delete("two.md");
      expect(await a.orchestrator.push()).toMatchObject({ failed: [] });

      const b = vaultOf("b");
      await b.orchestrator.pull();
      expect(Object.keys(notes(b.vault))).toEqual(["uno.md", "둘째.md"].sort());
    });

    it("너무 커서 글을 두지 않는 노트도 이름은 전한다", async () => {
      const a = vaultOf("a");
      a.vault.write("big.md", titled("큰 노트", "가".repeat(210_000)));
      await a.orchestrator.push();
      const b = vaultOf("b");
      await b.orchestrator.pull();
      expect(Object.keys(notes(b.vault))).toEqual(["big.md"]);
    });

    it("행에 적힌 이름은 이름으로만 쓴다 — 볼트 밖이나 다른 폴더를 가리키지 않는다", async () => {
      const a = vaultOf("a");
      a.vault.write("plan.md", titled("계획", "글"));
      await a.orchestrator.push();
      const row = metaRows()[0]!;
      (row.properties as Record<string, unknown>).file = {
        type: "rich_text",
        rich_text: [{ plain_text: "../../밖", text: { content: "../../밖" } }],
      };
      const b = vaultOf("b");
      await b.orchestrator.pull();
      expect(Object.keys(notes(b.vault))).toHaveLength(1);
      expect(Object.keys(notes(b.vault))[0]).not.toContain("/");
    });

    it("미리 보기로 행을 이미 읽은 뒤 한참 지나 받아도 이름과 표기가 온다", async () => {
      const a = vaultOf("a");
      a.vault.write("rich.md", `---\ntitle: 풍부\n---\n\n${RICH}`);
      await a.orchestrator.push();
      const b = vaultOf("b");
      await b.orchestrator.sync({ dryRun: true });
      expect(b.vault.files.size).toBe(0);
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60 * 60_000 });
      try {
        await b.orchestrator.pull({ dryRun: true });
        vi.setSystemTime(Date.now() + 60 * 60_000);
        await b.orchestrator.pull();
      } finally {
        vi.useRealTimers();
      }
      expect(notes(b.vault)).toEqual(notes(a.vault));
    });
  });

  it("끄면 메타 DB 를 만들지도 읽지도 않는다", async () => {
    const db = StateDB.open(join(tempDir, "off.db"));
    opened.push(db);
    const vault = new MemoryVault();
    const off = new SyncOrchestrator(
      createConfig({
        notion: { token: "ntn_test_token", rootPageId: ROOT, databases: [] },
        sync: { ...DEFAULT_CONFIG.sync, metaStore: false },
        advanced: { ...DEFAULT_CONFIG.advanced, retryWaitMs: 0 },
      }),
      db,
      notion.client as never,
      vault.fs(),
    );
    vault.write("Rich.md", RICH);
    await off.push();
    expect(metaDbs.size).toBe(0);
  });
});

describe("hasLocalOnlyForm", () => {
  it.each([
    ["주석", "a %%b%% c"],
    ["HTML 주석", "a <!-- b --> c"],
    ["접힌 콜아웃", "> [!note]- 제목\n> 본문"],
    ["펼친 콜아웃", "> [!tip]+ 제목"],
    ["별칭", "> [!faq] 제목"],
    ["details", "<details><summary>a</summary>b</details>"],
    ["mark", "<mark>a</mark>"],
    ["한 줄 목록", "---\ntags: [a, b]\n---\n본문"],
  ])("%s 는 적는다", (_, note) => expect(hasLocalOnlyForm(note)).toBe(true));

  it.each([
    ["맨 글", "그냥 문단"],
    ["첫 이름 콜아웃", "> [!question] 제목"],
    ["코드 속 주석", "```\n%% 코드 %%\n```"],
    ["줄마다 쓴 목록", "---\ntags:\n  - a\n---\n본문"],
  ])("%s 는 적지 않는다", (_, note) => expect(hasLocalOnlyForm(note)).toBe(false));
});
