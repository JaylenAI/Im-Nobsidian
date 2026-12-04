/**
 * 휴지통 검색 · DB 한꺼번에 찾기 · 블록 → 페이지 표(ADR-058, 0.23).
 *
 * 예전에는 Notion 에서 지운 페이지를 하나씩 물어서만 찾았고(deleteSync 꺼짐이면 아예 몰랐다), 전체 대조마다 페이지마다
 * 자식 블록을 읽어 DB 를 찾고 블록 부모를 처음부터 다시 물었다. 이 시험은 그 대신 쓰는 search 세 갈래를 지킨다.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NotionClient } from "../../src/notion/client.js";
import { normalizeNotionId } from "../../src/utils/id.js";
import { OperationAbortedError } from "../../src/utils/abort.js";
import { PARALLEL_READS } from "../../src/constants/notion-api.js";

type SearchArgs = {
  filter?: Record<string, unknown>;
  sort?: unknown;
  start_cursor?: string;
};

const id = (n: number): string => n.toString(16).padStart(32, "0");

describe("search 로 휴지통 · DB 찾기 (ADR-058)", () => {
  let client: NotionClient;
  let internal: {
    search: (args: SearchArgs) => Promise<unknown>;
    blocks: { retrieve: (args: { block_id: string }) => Promise<unknown> };
  };

  beforeEach(() => {
    client = new NotionClient({ token: "offline-test", rateLimitIntervalMs: 0, maxRetries: 0 });
    internal = client.getInternalClient() as unknown as typeof internal;
  });

  describe("searchTrashedPages", () => {
    it("휴지통만 최신순으로 묻고, 지난 검색 시각보다 오래된 것을 만나면 멈춘다", async () => {
      const search = vi.spyOn(internal, "search").mockResolvedValueOnce({
        results: [
          { id: id(1), last_edited_time: "2026-12-04T10:05:00.000Z" },
          { id: id(2), last_edited_time: "2026-12-04T10:01:00.000Z" },
          { id: id(3), last_edited_time: "2026-12-04T09:00:00.000Z" },
        ],
        has_more: true,
        next_cursor: "c2",
      } as never);

      const result = await client.searchTrashedPages("2026-12-04T10:00:00.000Z", 5);

      expect([...result.ids]).toEqual([normalizeNotionId(id(1)), normalizeNotionId(id(2))]);
      expect(result.complete).toBe(true);
      // 다음 쪽은 묻지 않는다 — 기준 시각 앞은 지난 검색이 이미 보았다.
      expect(search).toHaveBeenCalledTimes(1);
      expect(search.mock.calls[0]![0]).toMatchObject({
        filter: { in_trash: true },
        sort: { direction: "descending", timestamp: "last_edited_time" },
      });
    });

    it("처음이면(기준 시각 없음) 끝까지 받는다", async () => {
      vi.spyOn(internal, "search")
        .mockResolvedValueOnce({
          results: [{ id: id(1), last_edited_time: "2026-01-01T00:00:00.000Z" }],
          has_more: true,
          next_cursor: "c2",
        } as never)
        .mockResolvedValueOnce({
          results: [{ id: id(2), last_edited_time: "2025-01-01T00:00:00.000Z" }],
          has_more: false,
          next_cursor: null,
        } as never);

      const result = await client.searchTrashedPages(null, 5);

      expect(result.ids.size).toBe(2);
      expect(result.complete).toBe(true);
    });

    it("요청 상한에 닿으면 다 받지 못했다고 알린다 — 부른 쪽이 기준 시각을 옮기지 않는다", async () => {
      vi.spyOn(internal, "search").mockResolvedValue({
        results: [{ id: id(1), last_edited_time: "2026-12-04T10:05:00.000Z" }],
        has_more: true,
        next_cursor: "again",
      } as never);

      const result = await client.searchTrashedPages(null, 2);

      expect(result.complete).toBe(false);
      expect(internal.search).toHaveBeenCalledTimes(2);
    });

    it("취소하면 다음 요청 전에 멈춘다", async () => {
      vi.spyOn(internal, "search").mockResolvedValue({ results: [], has_more: false } as never);
      await expect(client.searchTrashedPages(null, 5, { aborted: true })).rejects.toBeInstanceOf(
        OperationAbortedError,
      );
      expect(internal.search).not.toHaveBeenCalled();
    });
  });

  describe("searchAllDatabases", () => {
    it("data source 를 DB 하나씩으로 모으고, 휴지통의 것은 뺀다", async () => {
      vi.spyOn(internal, "search")
        .mockResolvedValueOnce({
          results: [
            {
              id: "ds-a1",
              parent: { type: "database_id", database_id: id(10) },
              database_parent: { type: "page_id", page_id: id(1) },
            },
            {
              // 같은 DB 의 두 번째 data source — DB 는 하나다.
              id: "ds-a2",
              parent: { type: "database_id", database_id: id(10) },
              database_parent: { type: "page_id", page_id: id(1) },
            },
          ],
          has_more: true,
          next_cursor: "c2",
        } as never)
        .mockResolvedValueOnce({
          results: [
            {
              id: "ds-b",
              parent: { type: "database_id", database_id: id(11) },
              database_parent: { type: "block_id", block_id: id(50) },
            },
            {
              id: "ds-trashed",
              in_trash: true,
              parent: { type: "database_id", database_id: id(12) },
              database_parent: { type: "page_id", page_id: id(1) },
            },
          ],
          has_more: false,
          next_cursor: null,
        } as never);

      const found = await client.searchAllDatabases();

      expect(found).toEqual([
        { databaseId: normalizeNotionId(id(10)), parent: { type: "page_id", page_id: id(1) } },
        { databaseId: normalizeNotionId(id(11)), parent: { type: "block_id", block_id: id(50) } },
      ]);
      expect(
        (internal.search as unknown as { mock: { calls: [SearchArgs][] } }).mock.calls[0]![0],
      ).toMatchObject({ filter: { property: "object", value: "data_source" } });
    });
  });

  describe("블록 → 페이지 표", () => {
    it("블록 사슬을 한 번 오르면 지난 블록을 모두 적어 두고, 다시 묻지 않는다", async () => {
      const retrieve = vi
        .spyOn(internal.blocks, "retrieve")
        .mockImplementation(async ({ block_id }) => {
          const parents: Record<string, unknown> = {
            [normalizeNotionId(id(50))]: { type: "block_id", block_id: id(51) },
            [normalizeNotionId(id(51))]: { type: "page_id", page_id: id(1) },
          };
          return { id: block_id, parent: parents[normalizeNotionId(block_id)] } as never;
        });

      expect(await client.resolveBlockOwnerPage(id(50))).toBe(id(1));
      expect(await client.resolveBlockOwnerPage(id(51))).toBe(id(1));
      expect(retrieve).toHaveBeenCalledTimes(2);
    });

    it("표를 내보내 다음 실행이 들여오면 요청 없이 답한다", async () => {
      vi.spyOn(internal.blocks, "retrieve").mockResolvedValue({
        id: id(50),
        parent: { type: "page_id", page_id: id(1) },
      } as never);
      await client.resolveBlockOwnerPage(id(50));
      const saved = JSON.parse(JSON.stringify(client.exportBlockOwners())) as unknown;

      const next = new NotionClient({ token: "offline-test", rateLimitIntervalMs: 0 });
      const nextRetrieve = vi.spyOn(
        (next.getInternalClient() as unknown as typeof internal).blocks,
        "retrieve",
      );
      next.importBlockOwners(saved);

      expect(await next.resolveBlockOwnerPage(id(50))).toBe(id(1));
      expect(nextRetrieve).not.toHaveBeenCalled();
    });

    it("부모를 읽지 못한 블록은 적어 두지 않는다 — 다음에 다시 묻는다", async () => {
      const retrieve = vi
        .spyOn(internal.blocks, "retrieve")
        .mockRejectedValueOnce(new Error("일시 장애"))
        .mockResolvedValueOnce({
          id: id(50),
          parent: { type: "page_id", page_id: id(1) },
        } as never);

      expect(await client.resolveBlockOwnerPage(id(50))).toBeNull();
      expect(client.exportBlockOwners()).toEqual({});
      expect(await client.resolveBlockOwnerPage(id(50))).toBe(id(1));
      expect(retrieve).toHaveBeenCalledTimes(2);
    });

    it("여러 블록은 한꺼번에 알아 둔다 — 동시에 PARALLEL_READS 개까지", async () => {
      let inFlight = 0;
      let peak = 0;
      vi.spyOn(internal.blocks, "retrieve").mockImplementation(async ({ block_id }) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return { id: block_id, parent: { type: "page_id", page_id: id(1) } } as never;
      });
      const blocks = Array.from({ length: 20 }, (_, i) => id(100 + i));

      await client.prefetchBlockOwners([...blocks, blocks[0]!]);

      expect(internal.blocks.retrieve).toHaveBeenCalledTimes(20);
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(PARALLEL_READS);
      expect(Object.keys(client.exportBlockOwners())).toHaveLength(20);
    });

    it("들여온 값이 모양이 틀리면 버린다", () => {
      client.importBlockOwners({ a: 3, b: null, c: "page" });
      client.importBlockOwners(["x"]);
      client.importBlockOwners(null);
      expect(client.exportBlockOwners()).toEqual({ b: null, c: "page" });
    });
  });
});
