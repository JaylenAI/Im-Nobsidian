/**
 * 두 볼트 + Notion 상태기계 시험(P28) — 무작위 차례의 편집 · 동기화 뒤에도 셋이 같은 글로 모이고, 마지막 편집을 잃지
 * 않는다.
 *
 * 모델: 노트 하나의 다섯 줄. 볼트 A 는 1번 줄, Notion 은 3번 줄, 볼트 B 는 5번 줄만 고친다 — 서로 다른 줄이라 merge 전략이
 * 모두 합쳐야 한다. 명령을 무작위로 섞은 뒤 조용해질 때까지(A · B 를 번갈아 sync) 돌리고 본다:
 *
 * - 세 곳의 노트가 같다(A == B, Notion 본문이 그 글) — 끝 줄바꿈은 볼트마다 제 것을 둔다(ADR-061 의 알려진 차이)
 * - 각 줄은 그 줄을 고친 쪽의 마지막 글이다 — 잃은 편집이 없다
 * - 한 번 더 sync 하면 할 일이 없다
 *
 * 시계는 명령마다 1분 간다 — Notion 의 수정 시각은 분 단위다(memoryNotion minuteClock).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import fc from "fast-check";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { SyncOrchestrator } from "../../src/sync/orchestrator.js";
import { StateDB } from "../../src/state/state-db.js";
import { DEFAULT_CONFIG } from "../../src/types/config.js";
import { createConfig } from "../helpers/mock-orchestrator.js";
import { MemoryVault, memoryNotion } from "../helpers/memory-sync.js";

type Command =
  | { readonly kind: "editA"; readonly n: number }
  | { readonly kind: "editB"; readonly n: number }
  | { readonly kind: "editNotion"; readonly n: number }
  | { readonly kind: "syncA" }
  | { readonly kind: "syncB" };

const command: fc.Arbitrary<Command> = fc.oneof(
  fc.integer({ min: 1, max: 99 }).map((n) => ({ kind: "editA" as const, n })),
  fc.integer({ min: 1, max: 99 }).map((n) => ({ kind: "editB" as const, n })),
  fc.integer({ min: 1, max: 99 }).map((n) => ({ kind: "editNotion" as const, n })),
  fc.constant({ kind: "syncA" as const }),
  fc.constant({ kind: "syncB" as const }),
);

const lines = (a: string, n: string, b: string) => `A ${a}\n\n가운데\n\nN ${n}\n\n끝\n\nB ${b}\n`;

describe("두 볼트 + Notion 상태기계(P28)", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    vi.useRealTimers();
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  it("무작위 편집 · 동기화 뒤 조용해지면 셋이 같고 마지막 편집을 잃지 않는다", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 8 }), async (commands) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        let minute = 0;
        const tick = () => vi.setSystemTime(new Date(Date.UTC(2026, 11, 4, 10, ++minute, 5)));
        tick();
        const dir = await mkdtemp(join(tmpdir(), "im-nobsidian-model-"));
        dirs.push(dir);
        const notion = memoryNotion({ minuteClock: true });
        const opened: StateDB[] = [];
        const vaultOf = (name: string) => {
          const db = StateDB.open(join(dir, `${name}.db`));
          opened.push(db);
          const vault = new MemoryVault();
          const orchestrator = new SyncOrchestrator(
            createConfig({
              notion: { token: "ntn_test_token", rootPageId: "root-page-id", databases: [] },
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
          const a = vaultOf("a");
          const b = vaultOf("b");
          // 처음: A 가 만들고 B 가 받는다.
          a.vault.write("Note.md", lines("0", "0", "0"));
          await a.orchestrator.sync();
          tick();
          await b.orchestrator.sync();
          tick();
          const pageId = a.db.getByPath("Note.md")!.notionPageId!;
          const last = { a: "0", n: "0", b: "0" };

          const replaceLine = (text: string, prefix: string, value: string) =>
            text.replace(new RegExp(`^${prefix} .*$`, "m"), `${prefix} ${value}`);

          for (const c of commands) {
            if (c.kind === "editA") {
              a.vault.write("Note.md", replaceLine(a.vault.read("Note.md")!, "A", `a${c.n}`));
              last.a = `a${c.n}`;
            } else if (c.kind === "editB") {
              b.vault.write("Note.md", replaceLine(b.vault.read("Note.md")!, "B", `b${c.n}`));
              last.b = `b${c.n}`;
            } else if (c.kind === "editNotion") {
              notion.edit(pageId, (page) => {
                page.body = replaceLine(page.body, "N", `n${c.n}`);
              });
              last.n = `n${c.n}`;
            } else if (c.kind === "syncA") {
              await a.orchestrator.sync();
            } else {
              await b.orchestrator.sync();
            }
            tick();
          }

          // 조용해질 때까지.
          for (let round = 0; round < 3; round++) {
            for (const v of [a, b]) {
              const result = await v.orchestrator.sync();
              expect(result.conflicts).toEqual([]);
              tick();
            }
          }

          const trimEnd = (text: string) => text.replace(/\n+$/, "");
          const note = a.vault.read("Note.md")!;
          expect(trimEnd(b.vault.read("Note.md")!)).toBe(trimEnd(note));
          expect(note).toContain(`A ${last.a}\n`);
          expect(note).toContain(`N ${last.n}\n`);
          expect(`${note}\n`).toContain(`B ${last.b}\n`);
          const body = notion.pages.get(pageId)!.body;
          for (const line of [`A ${last.a}`, `N ${last.n}`, `B ${last.b}`]) {
            expect(body).toContain(line);
          }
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
      }),
      { numRuns: 40 },
    );
  }, 120_000);
});
