/**
 * 두 볼트 + Notion 구조 상태기계(P29) — 편집만 보던 P28 모델에 이름 바꾸기 · 지우기 · 되살리기를 더한다.
 *
 * 노트 하나를 두고 명령을 무작위로 섞는다: Notion 제목 바꾸기 · 볼트 A/B 파일 이름 바꾸기 · Notion 휴지통 넣기/꺼내기 ·
 * 볼트 A 에서 지우기 · Notion 본문 줄 고치기 · A/B sync. 지우기가 전파되도록 `deleteSync` 를, 다른 볼트의 이름 바꾸기가
 * 따라오도록 `renameOnTitleChange` 를 켠다(둘 다 기본은 꺼짐 — 끄면 볼트마다 파일 이름이 다를 수 있다). 조용해질 때까지 돌린 뒤:
 *
 * - 충돌이 없다
 * - 두 볼트의 노트 목록과 글이 같다(끝 줄바꿈은 볼트마다 제 것, ADR-061)
 * - 노트가 남았으면 Notion 페이지는 휴지통 밖이고 제목이 파일 이름이다. 노트가 없으면 페이지는 휴지통에 있다
 * - Notion 에서 마지막으로 고친 줄을 잃지 않았다(노트가 남았을 때)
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
import { createConfig } from "../helpers/mock-orchestrator.js";
import { MemoryVault, memoryNotion } from "../helpers/memory-sync.js";

type Command =
  | { readonly kind: "titleNotion"; readonly n: number }
  | { readonly kind: "renameA"; readonly n: number }
  | { readonly kind: "renameB"; readonly n: number }
  | { readonly kind: "editNotion"; readonly n: number }
  | { readonly kind: "trashNotion" }
  | { readonly kind: "restoreNotion" }
  | { readonly kind: "deleteA" }
  | { readonly kind: "syncA" }
  | { readonly kind: "syncB" };

const n = fc.integer({ min: 1, max: 9 });
const command: fc.Arbitrary<Command> = fc.oneof(
  n.map((v) => ({ kind: "titleNotion" as const, n: v })),
  n.map((v) => ({ kind: "renameA" as const, n: v })),
  n.map((v) => ({ kind: "renameB" as const, n: v })),
  n.map((v) => ({ kind: "editNotion" as const, n: v })),
  fc.constant({ kind: "trashNotion" as const }),
  fc.constant({ kind: "restoreNotion" as const }),
  fc.constant({ kind: "deleteA" as const }),
  fc.constant({ kind: "syncA" as const }),
  fc.constant({ kind: "syncB" as const }),
);

const notes = (vault: MemoryVault) =>
  [...vault.files.keys()].filter((path) => path.endsWith(".md")).sort();

async function runScenario(commands: readonly Command[], dirs: string[]): Promise<void> {
  vi.useFakeTimers({ toFake: ["Date"] });
  let minute = 0;
  const tick = () => vi.setSystemTime(new Date(Date.UTC(2026, 11, 4, 10, ++minute, 5)));
  tick();
  const dir = await mkdtemp(join(tmpdir(), "im-nobsidian-structure-"));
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
        sync: {
          ...DEFAULT_CONFIG.sync,
          conflictStrategy: "merge",
          deleteSync: true,
          renameOnTitleChange: true,
        },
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
    a.vault.write("Note.md", "첫 줄\n\nN 0\n");
    await a.orchestrator.sync();
    tick();
    await b.orchestrator.sync();
    tick();
    const pageId = a.db.getByPath("Note.md")!.notionPageId!;
    const page = () => notion.pages.get(pageId)!;
    let lastN = "0";

    for (const c of commands) {
      const pathA = notes(a.vault)[0];
      const pathB = notes(b.vault)[0];
      if (c.kind === "titleNotion") {
        notion.edit(pageId, (p) => {
          p.title = `제목${c.n}`;
        });
      } else if (c.kind === "renameA" && pathA && pathA !== `이름${c.n}.md`) {
        a.vault.rename(pathA, `이름${c.n}.md`);
      } else if (c.kind === "renameB" && pathB && pathB !== `다른${c.n}.md`) {
        b.vault.rename(pathB, `다른${c.n}.md`);
      } else if (c.kind === "editNotion" && !page().archived) {
        notion.edit(pageId, (p) => {
          p.body = p.body.replace(/^N .*$/m, `N n${c.n}`);
        });
        lastN = `n${c.n}`;
      } else if (c.kind === "trashNotion" && !page().archived) {
        notion.edit(pageId, (p) => {
          p.archived = true;
        });
      } else if (c.kind === "restoreNotion" && page().archived) {
        notion.edit(pageId, (p) => {
          p.archived = false;
        });
      } else if (c.kind === "deleteA" && pathA) {
        a.vault.files.delete(pathA);
      } else if (c.kind === "syncA") {
        await a.orchestrator.sync();
      } else if (c.kind === "syncB") {
        await b.orchestrator.sync();
      }
      tick();
    }

    for (let round = 0; round < 3; round++) {
      for (const v of [a, b]) {
        const result = await v.orchestrator.sync();
        if (process.env.DBG)
          console.log(
            "DBG",
            v === a ? "A" : "B",
            JSON.stringify({ pull: result.pull, push: result.push }).slice(0, 900),
            notes(v.vault),
            page().title,
          );
        expect(result.conflicts).toEqual([]);
        tick();
      }
    }

    const trimEnd = (text: string) => text.replace(/\n+$/, "");
    expect(notes(b.vault)).toEqual(notes(a.vault));
    for (const path of notes(a.vault)) {
      expect(trimEnd(b.vault.read(path)!)).toBe(trimEnd(a.vault.read(path)!));
    }
    const live = [...notion.pages.values()].filter(
      (p) => !p.archived && p.parent === "root-page-id",
    );
    expect(live.map((p) => `${p.title}.md`).sort()).toEqual(notes(a.vault));
    if (notes(a.vault).length > 0 && !page().archived) {
      expect(a.vault.read(notes(a.vault)[0]!)).toContain(`N ${lastN}`);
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
}

describe("두 볼트 + Notion 구조 상태기계(P29)", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    vi.useRealTimers();
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  it("이름 바꾸기 · 지우기 · 되살리기를 섞어도 조용해지면 셋이 같다", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 8 }), (commands) =>
        runScenario(commands, dirs),
      ),
      { numRuns: 60 },
    );
  }, 300_000);

  it.each<[string, Command[]]>([
    [
      "볼트에서 지운 뒤 Notion 에서 제목을 바꿈",
      [{ kind: "deleteA" }, { kind: "titleNotion", n: 1 }],
    ],
    [
      "두 볼트가 따로 이름을 바꿈",
      [
        { kind: "renameA", n: 1 },
        { kind: "renameB", n: 1 },
      ],
    ],
  ])("찾은 반례 — %s", async (_name, commands) => {
    await runScenario(commands, dirs);
  });
});
