/**
 * 두 볼트 + Notion DB 행 속성 상태기계(P29) — 같은 행의 서로 다른 속성을 볼트 A · Notion · 볼트 B 가 무작위 차례로
 * 고치고 sync 한다. 조용해지면:
 *
 * - 충돌이 없다
 * - 두 볼트의 행 노트가 같다(끝 줄바꿈은 볼트마다 제 것, ADR-061)
 * - 각 속성은 그것을 고친 쪽의 마지막 값이다 — 볼트에도 Notion 에도
 * - 한 번 더 sync 하면 할 일이 없다
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import fc from "fast-check";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { SyncOrchestrator } from "../../src/sync/orchestrator.js";
import { StateDB } from "../../src/state/state-db.js";
import { DEFAULT_CONFIG } from "../../src/types/config.js";
import { parseFrontmatter } from "../../src/utils/frontmatter.js";
import { createConfig } from "../helpers/mock-orchestrator.js";
import { MemoryVault, memoryNotion } from "../helpers/memory-sync.js";

const ROW_DB_ID = "db000000-0000-4000-8000-0000000000f2";

type Command =
  | { readonly kind: "editA"; readonly n: number }
  | { readonly kind: "editB"; readonly n: number }
  | { readonly kind: "editNotion"; readonly n: number }
  | { readonly kind: "archiveNotion"; readonly on: boolean }
  | { readonly kind: "syncA" }
  | { readonly kind: "syncB" };

const command: fc.Arbitrary<Command> = fc.oneof(
  fc.integer({ min: 1, max: 99 }).map((n) => ({ kind: "editA" as const, n })),
  fc.integer({ min: 1, max: 99 }).map((n) => ({ kind: "editB" as const, n })),
  fc.integer({ min: 1, max: 99 }).map((n) => ({ kind: "editNotion" as const, n })),
  fc.boolean().map((on) => ({ kind: "archiveNotion" as const, on })),
  fc.constant({ kind: "syncA" as const }),
  fc.constant({ kind: "syncB" as const }),
);

async function runScenario(commands: readonly Command[], dirs: string[]): Promise<void> {
  vi.useFakeTimers({ toFake: ["Date"] });
  let minute = 0;
  const tick = () => vi.setSystemTime(new Date(Date.UTC(2026, 11, 4, 10, ++minute, 5)));
  tick();
  const dir = await mkdtemp(join(tmpdir(), "im-nobsidian-rows-"));
  dirs.push(dir);
  const notion = memoryNotion({ minuteClock: true });
  notion.client.getDatabaseSchema.mockResolvedValue({
    Name: { id: "title", type: "title" },
    선택: { id: "sel", type: "select" },
    점수: { id: "num", type: "number" },
    메모: { id: "txt", type: "rich_text" },
  });
  notion.client.getDatabaseViewsConfig.mockResolvedValue({
    databaseId: ROW_DB_ID,
    lastSynced: "",
    views: [],
  });
  const opened: StateDB[] = [];
  const vaultOf = (name: string) => {
    const db = StateDB.open(join(dir, `${name}.db`));
    opened.push(db);
    const vault = new MemoryVault();
    const orchestrator = new SyncOrchestrator(
      createConfig({
        notion: {
          token: "ntn_test_token",
          rootPageId: "root-page-id",
          databases: [{ databaseId: ROW_DB_ID, localFolder: "Tasks", titleProperty: "Name" }],
        },
        sync: { ...DEFAULT_CONFIG.sync, conflictStrategy: "merge" },
        advanced: { ...DEFAULT_CONFIG.advanced, retryWaitMs: 0, maxRetries: 0 },
      }),
      db,
      notion.client as never,
      vault.fs(),
    );
    return { db, vault, orchestrator };
  };
  try {
    const row = notion.add(ROW_DB_ID, "Task", "행 본문", {
      properties: {
        선택: { select: { name: "s0" } },
        점수: { number: 0 },
        메모: { rich_text: [{ text: { content: "m0" } }] },
      },
    });
    notion.edit(row.id, () => {});
    tick();
    const a = vaultOf("a");
    const b = vaultOf("b");
    await a.orchestrator.sync();
    tick();
    await b.orchestrator.sync();
    tick();
    const path = a.db.getByNotionId(row.id)!.obsidianPath;
    expect(b.vault.read(path)).toBeDefined();
    const last = { 선택: "s0", 점수: 0, 메모: "m0" };
    let archived = false;
    const setKey = (text: string, key: string, value: string) =>
      text.replace(new RegExp(`^${key}: .*$`, "m"), `${key}: ${value}`);

    for (const c of commands) {
      if (c.kind === "editA") {
        a.vault.write(path, setKey(a.vault.read(path)!, "선택", `s${c.n}`));
        last.선택 = `s${c.n}`;
      } else if (c.kind === "editB") {
        b.vault.write(path, setKey(b.vault.read(path)!, "메모", `m${c.n}`));
        last.메모 = `m${c.n}`;
      } else if (c.kind === "editNotion") {
        notion.edit(row.id, (page) => {
          page.properties.점수 = { type: "number", number: c.n };
        });
        last.점수 = c.n;
      } else if (c.kind === "archiveNotion") {
        notion.edit(row.id, (page) => (page.isArchived = c.on));
        archived = c.on;
      } else if (c.kind === "syncA") {
        await a.orchestrator.sync();
      } else {
        await b.orchestrator.sync();
      }
      tick();
    }

    for (let round = 0; round < 3; round++) {
      for (const v of [a, b]) {
        const result = await v.orchestrator.sync();
        expect(result.conflicts).toEqual([]);
        tick();
      }
    }

    const trimEnd = (text: string) => text.replace(/\n+$/, "");
    expect(trimEnd(b.vault.read(path)!)).toBe(trimEnd(a.vault.read(path)!));
    expect(parseFrontmatter(a.vault.read(path)!).data).toMatchObject(last);
    expect(parseFrontmatter(a.vault.read(path)!).data["notion-archived"]).toBe(
      archived ? true : undefined,
    );
    expect(notion.pages.get(row.id)!.isArchived ?? false).toBe(archived);
    const props = notion.pages.get(row.id)!.properties as Record<string, any>;
    expect(props.선택?.select?.name).toBe(last.선택);
    expect(props.점수?.number).toBe(last.점수);
    expect(
      (props.메모?.rich_text ?? []).map((t: any) => t.plain_text ?? t.text?.content).join(""),
    ).toBe(last.메모);
    for (const v of [a, b]) {
      const again = await v.orchestrator.sync();
      expect(again.pull).toMatchObject({ created: 0, updated: 0 });
      expect(again.push).toMatchObject({ created: 0, updated: 0 });
      tick();
    }
  } finally {
    for (const db of opened) db.close();
    vi.useRealTimers();
  }
}

describe("두 볼트 + Notion DB 행 속성 상태기계(P29)", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    vi.useRealTimers();
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  it("세 곳이 서로 다른 속성을 고쳐도 조용해지면 같고 마지막 값을 잃지 않는다", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 8 }), (commands) =>
        runScenario(commands, dirs),
      ),
      { numRuns: 40 },
    );
  }, 300_000);
});
