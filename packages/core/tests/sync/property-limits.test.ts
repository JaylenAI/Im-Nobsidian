/**
 * 「한 개만」 으로 둔 속성에 둘을 적으면 Notion 은 행 요청 전체를 거절한다(2026-12-22 실측). 파일 · 사람의 한도는
 * 스키마에 없어 미리 알 수 없다 — 그 속성만 빼고 나머지를 보내고, 볼트의 값은 남긴다.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { SyncOrchestrator } from "../../src/sync/orchestrator.js";
import { StateDB } from "../../src/state/state-db.js";
import { DEFAULT_CONFIG } from "../../src/types/config.js";
import { parseFrontmatter } from "../../src/utils/frontmatter.js";
import { createConfig } from "../helpers/mock-orchestrator.js";
import { MemoryVault, memoryNotion } from "../helpers/memory-sync.js";

const ROW_DB_ID = "db000000-0000-4000-8000-0000000000f7";
const USERS = ["가", "나", "다"].map((name, i) => ({
  id: `11111111-0000-4000-8000-00000000000${i}`,
  name,
}));

type Request = Record<string, { people?: unknown[] }>;

describe("개수 한도가 있는 속성", () => {
  let tempDir: string;
  let db: StateDB;
  let vault: MemoryVault;
  let notion: ReturnType<typeof memoryNotion>;
  let orchestrator: SyncOrchestrator;

  const refuseTwoPeople = (properties: Request | undefined): void => {
    const given = properties?.담당?.people?.length ?? 0;
    if (given <= 1) return;
    throw Object.assign(
      new Error(`People property aB%3F has a limit of 1, but ${given} values were provided.`),
      { code: "validation_error", status: 400 },
    );
  };
  const peopleOf = (id: string) =>
    (notion.pages.get(id)!.properties.담당 as { people: Array<{ id: string }> } | undefined)
      ?.people;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "im-nobsidian-limits-"));
    db = StateDB.open(join(tempDir, "state.db"));
    vault = new MemoryVault();
    notion = memoryNotion();
    notion.client.getDatabaseSchema.mockResolvedValue({
      Name: { id: "title", type: "title" },
      점수: { id: "num", type: "number" },
      담당: { id: "aB%3F", type: "people" },
    });
    Object.assign(notion.client, { listUsers: async () => USERS });
    const update = notion.client.updatePageProperties.getMockImplementation()!;
    notion.client.updatePageProperties.mockImplementation(async (id, properties) => {
      refuseTwoPeople(properties as Request);
      return update(id, properties);
    });
    const create = notion.client.createPageWithMarkdown.getMockImplementation()!;
    notion.client.createPageWithMarkdown.mockImplementation(async (params) => {
      refuseTwoPeople((params as { properties?: Request }).properties);
      return create(params);
    });
    orchestrator = new SyncOrchestrator(
      createConfig({
        notion: {
          token: "ntn_test_token",
          rootPageId: "root-page-id",
          databases: [{ databaseId: ROW_DB_ID, localFolder: "Tasks", titleProperty: "Name" }],
        },
        advanced: { ...DEFAULT_CONFIG.advanced, retryWaitMs: 0, maxRetries: 0 },
      }),
      db,
      notion.client as never,
      vault.fs(),
    );
  });

  afterEach(async () => {
    db.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  const pulledRow = async () => {
    const row = notion.add(ROW_DB_ID, "Task", "행 본문", {
      properties: { 점수: { number: 1 }, 담당: { people: [USERS[0]] } },
    });
    await orchestrator.pull();
    return { id: row.id, path: db.getByNotionId(row.id)!.obsidianPath };
  };
  const OVER = [{ name: "담당", limit: 1, given: 2 }];

  it("나머지 속성은 보내고, 한도를 넘은 속성은 알리고 볼트에 남긴다 — 줄이면 보낸다", async () => {
    const { id, path } = await pulledRow();
    vault.write(
      path,
      vault
        .read(path)!
        .replace("점수: 1", "점수: 7")
        .replace(/담당:\n {2}- 가/, "담당:\n  - 가\n  - 나"),
    );

    expect(await orchestrator.push()).toMatchObject({
      updated: 1,
      failed: [],
      overLimitSkipped: [{ path, properties: OVER }],
    });
    expect(notion.pages.get(id)!.properties.점수).toMatchObject({ number: 7 });
    expect(peopleOf(id)).toHaveLength(1);

    // 다시 돌려도 볼트의 값을 잃지 않고 고침으로 세지 않는다.
    const again = await orchestrator.sync();
    expect(again.push).toMatchObject({ updated: 0, failed: [], overLimitSkipped: [{ path }] });
    expect(parseFrontmatter(vault.read(path)!).data.담당).toEqual(["가", "나"]);

    vault.write(path, vault.read(path)!.replace("  - 가\n", ""));
    const fixed = await orchestrator.push();
    expect(fixed).toMatchObject({ updated: 1, failed: [] });
    expect(fixed.overLimitSkipped).toBeUndefined();
    expect(peopleOf(id)).toMatchObject([{ id: USERS[1]!.id }]);
  });

  it("새 행도 만들고 한도를 넘은 속성만 뺀다", async () => {
    await pulledRow();
    vault.write("Tasks/새.md", "---\n점수: 3\n담당:\n  - 가\n  - 다\n---\n본문\n");

    expect(await orchestrator.push()).toMatchObject({
      created: 1,
      failed: [],
      overLimitSkipped: [{ path: "Tasks/새.md", properties: OVER }],
    });
    const page = notion.pages.get(db.getByPath("Tasks/새.md")!.notionPageId!)!;
    expect(page.properties.점수).toMatchObject({ number: 3 });
    expect(page.properties.담당).toBeUndefined();
    expect(parseFrontmatter(vault.read("Tasks/새.md")!).data.담당).toEqual(["가", "다"]);
  });

  it("한도가 아닌 거절은 예전처럼 실패다", async () => {
    const { path } = await pulledRow();
    notion.client.updatePageProperties.mockRejectedValue(
      Object.assign(new Error("점수 is expected to be number."), {
        code: "validation_error",
        status: 400,
      }),
    );
    vault.write(path, vault.read(path)!.replace("점수: 1", "점수: 7"));
    expect((await orchestrator.push()).failed).toHaveLength(1);
  });
});
