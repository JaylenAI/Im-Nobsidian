/**
 * 하위 DB 블록 스캔은 처음 한 번만 — DB 가 하나도 없는 볼트도 pull 마다 다시 훑지 않는다.
 *
 * 블록 스캔은 추적 페이지마다 요청 1회다(초당 3회 — 페이지 300개면 100초). 예전에는 «발견한 DB 캐시가
 * 비었는가» 로 스캔을 가려, DB 가 없는 볼트는 원격이 그대로여도 pull 마다 모든 페이지를 다시 훑었다.
 * 스캔 뒤에 생긴 DB 는 받은 페이지의 본문(`<database>` 태그)으로 찾고, `--force` 는 다시 훑는다.
 *
 * 실제 StateDB(임시 파일) · 메모리 볼트 · 메모리 Notion 으로 끝까지 돌린다.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { SyncOrchestrator } from "../../src/sync/orchestrator.js";
import { StateDB } from "../../src/state/state-db.js";
import { DEFAULT_CONFIG } from "../../src/types/config.js";
import { createConfig } from "../helpers/mock-orchestrator.js";
import { MemoryVault, memoryNotion } from "../helpers/memory-sync.js";

const DAY = "2026-09-28";
const ROOT = "root-page-id";
const FOUND = "db000000-0000-4000-8000-0000000000c3";

function at(hms: string): void {
  vi.setSystemTime(new Date(`${DAY}T${hms}.000Z`));
}

describe("하위 DB 블록 스캔은 처음 한 번만", () => {
  let tempDir: string;
  let db: StateDB;
  let vault: MemoryVault;
  let notion: ReturnType<typeof memoryNotion>;
  let orchestrator: SyncOrchestrator;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at("10:00:05");
    tempDir = await mkdtemp(join(tmpdir(), "im-nobsidian-block-scan-"));
    db = StateDB.open(join(tempDir, "state.db"));
    vault = new MemoryVault();
    notion = memoryNotion({ minuteClock: true });
    notion.client.getDatabaseSchema.mockResolvedValue({ Name: { id: "title", type: "title" } });
    notion.client.getDatabaseViewsConfig.mockImplementation(async (databaseId: string) => ({
      databaseId,
      lastSynced: "",
      views: [],
    }));
    orchestrator = new SyncOrchestrator(
      createConfig({
        notion: { token: "ntn_test_token", rootPageId: ROOT, parentMode: "page", databases: [] },
        sync: { ...DEFAULT_CONFIG.sync, deleteSync: true },
        advanced: { ...DEFAULT_CONFIG.advanced, retryWaitMs: 0 },
      }),
      db,
      notion.client as never,
      vault.fs(),
    );
    notion.add(ROOT, "A", "a 본문");
    notion.add(ROOT, "B", "b 본문");
  });

  afterEach(async () => {
    vi.useRealTimers();
    db.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  const scanned = () => notion.client.getChildDatabaseIds.mock.calls.length;

  it("DB 가 하나도 없어도 처음 한 번만 훑는다 — 본문을 받은 페이지는 훑지 않는다", async () => {
    at("10:05:00");
    expect(await orchestrator.pull()).toMatchObject({ created: 2, failed: [] });
    // 두 페이지는 이번 pull 이 본문을 받았다 — 본문의 `<database>` 태그가 자식 DB 를 모두 싣는다.
    expect(scanned()).toBe(1);

    vi.clearAllMocks();
    at("10:10:00");
    expect(await orchestrator.pull()).toMatchObject({ failed: [] });
    expect(scanned()).toBe(0);
  });

  it("--force 는 다시 훑는다", async () => {
    at("10:05:00");
    await orchestrator.pull();

    vi.clearAllMocks();
    at("10:10:00");
    await orchestrator.pull({ force: true });
    expect(scanned()).toBe(3);
  });

  it("취소해서 훑지 못했으면 다음 pull 이 훑는다", async () => {
    const controller = new AbortController();
    const read = notion.client.getPageMarkdown.getMockImplementation()!;
    notion.client.getPageMarkdown.mockImplementation(async (id: string) => {
      controller.abort();
      return read(id);
    });
    at("10:05:00");
    await orchestrator.pull({ signal: controller.signal });
    expect(scanned()).toBe(0);

    notion.client.getPageMarkdown.mockImplementation(read);
    at("10:10:00");
    await orchestrator.pull();
    expect(notion.client.getChildDatabaseIds).toHaveBeenCalledWith(ROOT);
  });

  it("훑은 뒤에 생긴 DB 는 받은 페이지의 본문으로 찾는다 — 다시 훑지 않고", async () => {
    at("10:05:00");
    await orchestrator.pull();

    at("10:20:00");
    notion.add(FOUND, "F1", "", {});
    notion.add(
      ROOT,
      "Hub",
      `<database url="https://www.notion.so/${FOUND.replace(/-/g, "")}" inline="true">Found</database>`,
    );
    notion.client.getDatabaseSyncability.mockResolvedValue({ title: "Found", queryable: true });
    vi.clearAllMocks();
    at("10:21:00");

    const result = await orchestrator.pull();

    expect(result).toMatchObject({ failed: [] });
    expect(scanned()).toBe(0);
    expect([...vault.files.keys()].some((path) => path.endsWith("/F1.md"))).toBe(true);
  });

  // 루트는 받는 노트가 아니라 본문을 읽지 않는다 — 루트 바로 아래 새 DB 는 `--force` 만 찾았다(2026-10-29 실측).
  it("루트가 바뀌면 루트만 훑어 그 아래 새 DB 를 찾는다 — 다른 페이지는 훑지 않고", async () => {
    at("10:05:00");
    await orchestrator.pull();

    at("10:20:00");
    notion.add(FOUND, "F1", "", {});
    const search = notion.client.searchRecentPages.getMockImplementation()!;
    notion.client.searchRecentPages.mockImplementation(async (...args: unknown[]) => [
      ...(await (search as (...a: unknown[]) => Promise<unknown[]>)(...args)),
      {
        id: ROOT,
        last_edited_time: `${DAY}T10:20:00.000Z`,
        last_edited_by: { id: "user" },
        parentDatabaseId: null,
        parent: { type: "workspace", workspace: true },
        title: "Root",
      },
    ]);
    notion.client.getChildDatabaseIds.mockImplementation(async (id: string) =>
      id === ROOT ? [FOUND] : [],
    );
    notion.client.getDatabaseSyncability.mockResolvedValue({ title: "Found", queryable: true });
    notion.client.getChildDatabaseIds.mockClear();
    at("10:21:00");

    const result = await orchestrator.pull();

    expect(result).toMatchObject({ failed: [] });
    expect(notion.client.getChildDatabaseIds.mock.calls).toEqual([[ROOT]]);
    expect([...vault.files.keys()].some((path) => path.endsWith("/F1.md"))).toBe(true);
  });

  // 0.23 — 페이지마다 자식 블록을 읽던 것을 DB search 한 번(워크스페이스 DB 100개당 1번)으로 바꿨다(ADR-058).
  describe("DB 를 search 로 한꺼번에 찾는다", () => {
    const OTHER = "db000000-0000-4000-8000-0000000000d4";
    const BLOCK = "b1000000-0000-4000-8000-0000000000e5";

    it("--force 는 페이지를 하나씩 훑지 않고, 추적 페이지 · 블록 안에 든 DB 만 받는다", async () => {
      at("10:05:00");
      await orchestrator.pull();
      const a = db.getAll().find((r) => r.obsidianPath === "A.md")!.notionPageId!;
      notion.add(FOUND, "F1", "", {});
      notion.add(OTHER, "O1", "", {});
      notion.client.getDatabaseSyncability.mockResolvedValue({ title: "Found", queryable: true });
      notion.client.searchAllDatabases.mockResolvedValue([
        // A 의 콜아웃 안에 둔 DB — 블록을 품은 페이지까지 오른다.
        { databaseId: FOUND, parent: { type: "block_id", block_id: BLOCK } },
        // 볼트 밖 페이지의 DB — 받지 않는다.
        {
          databaseId: OTHER,
          parent: { type: "page_id", page_id: "11111111-2222-4333-8444-555555555555" },
        },
      ]);
      notion.client.resolveBlockOwnerPage.mockImplementation(async (blockId: string) =>
        blockId === BLOCK ? a : null,
      );
      vi.clearAllMocks();
      at("10:10:00");

      const result = await orchestrator.pull({ force: true });

      expect(result).toMatchObject({ failed: [] });
      expect(notion.client.searchAllDatabases).toHaveBeenCalledTimes(1);
      expect(scanned()).toBe(0);
      expect([...vault.files.keys()].some((path) => path.endsWith("/F1.md"))).toBe(true);
      expect([...vault.files.keys()].some((path) => path.endsWith("/O1.md"))).toBe(false);
    });

    it("블록 속 DB 가 훑을 페이지보다 많으면(새 볼트의 첫 pull) 블록 부모를 오르지 않고 그 페이지의 블록을 내려가 찾는다", async () => {
      notion.add(FOUND, "F1", "", {});
      notion.add(OTHER, "O1", "", {});
      notion.client.getDatabaseSyncability.mockResolvedValue({ title: "Found", queryable: true });
      // 워크스페이스에 블록 속 DB 가 셋 — 루트의 콜아웃 안에 든 것은 FOUND 하나.
      notion.client.searchAllDatabases.mockResolvedValue([
        { databaseId: FOUND, parent: { type: "block_id", block_id: BLOCK } },
        {
          databaseId: OTHER,
          parent: { type: "block_id", block_id: "b2000000-0000-4000-8000-0000000000e6" },
        },
        {
          databaseId: "db000000-0000-4000-8000-0000000000d5",
          parent: { type: "block_id", block_id: "b3000000-0000-4000-8000-0000000000e7" },
        },
      ]);
      const tree = notion.client.getBlockTree.getMockImplementation()!;
      notion.client.getBlockTree.mockImplementation(async (id: string) =>
        id === ROOT
          ? [
              ...(await tree(id)),
              { id: BLOCK, type: "callout", children: [{ id: FOUND, type: "child_database" }] },
            ]
          : tree(id),
      );

      expect(await orchestrator.pull()).toMatchObject({ failed: [] });

      expect(notion.client.resolveBlockOwnerPage).not.toHaveBeenCalled();
      expect(notion.client.prefetchBlockOwners).not.toHaveBeenCalled();
      expect(notion.client.getNestedChildDatabaseIds.mock.calls).toEqual([[ROOT]]);
      expect([...vault.files.keys()].some((path) => path.endsWith("/F1.md"))).toBe(true);
      expect([...vault.files.keys()].some((path) => path.endsWith("/O1.md"))).toBe(false);
    });

    it("search 가 실패하면 예전처럼 페이지마다 훑는다", async () => {
      at("10:05:00");
      await orchestrator.pull();
      notion.client.searchAllDatabases.mockRejectedValue(new Error("일시 장애"));
      vi.clearAllMocks();
      at("10:10:00");

      expect(await orchestrator.pull({ force: true })).toMatchObject({ failed: [] });
      expect(scanned()).toBe(3);
    });
  });

  it("루트가 그대로면 훑지 않는다", async () => {
    at("10:05:00");
    await orchestrator.pull();
    vi.clearAllMocks();
    at("10:21:00");
    await orchestrator.pull();
    expect(scanned()).toBe(0);
  });
});
