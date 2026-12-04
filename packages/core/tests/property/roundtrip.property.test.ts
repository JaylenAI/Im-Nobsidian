/**
 * 무작위 노트 왕복(P28) — 손으로 고른 픽스처가 놓치는 조합을 fast-check 가 찾는다.
 *
 * - 정준형 고정점: 한 번 Notion 에 저장됐다 받은 글은 두 번째 왕복에서 바뀌지 않는다 — 바뀌면 pull 마다 노트가 흔들린다
 * - Notion 쪽 고정점: Notion 이 저장한 꼴(v1 → v2 → v1, `storedForm` 과 같다)을 받아 다시 보내 저장하면 같은 꼴 — 다르면
 *   push 마다 Notion 을 다시 쓴다
 * - v2 경계: 저장된 꼴을 다시 v2 로 옮겼다 되돌려도 같은 글(ADR-059) — 다르면 저장할 때마다 글이 흔들린다
 *
 * Notion v1 은 블록 사이 빈 줄을 쓰지 않고 읽을 때도 버린다(2026-12-04 실측: `> a` 빈 줄 `> b` 와 `> a` `> b` 모두 인용 둘).
 * 그래서 Notion 쪽 글은 빈 줄을 빼고 견준다.
 *
 * 실패하면 fast-check 가 가장 작은 노트로 줄여 보여 준다. 시드는 실행마다 다르다 — 재현은 출력의 seed 로.
 */
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";
import { needsCodeBlockTexts } from "../../src/converter/nested-code-fence.js";
import { nfmV1ToV2, nfmV2ToV1 } from "../../src/converter/nfm-v2.js";
import { vaultNote } from "./markdown-arbitrary.js";

const RUNS = 300;
const PAGE = "00000000000000000000000000000000";
const push = (note: string) => obsidianToNotionEnhanced(note);
/** 노트의 코드 블록 글 — Notion 이 저장한 코드 블록의 글과 같다. */
const codeTextsOf = (note: string) =>
  new Set([...note.matchAll(/^```[a-z]*\n([\s\S]*?)\n```$/gm)].map((m) => m[1]!));
/**
 * 실제 pull 처럼 받는다 — 코드 속 ``` 줄 때문에 코드 범위를 글만으로 가를 수 없으면 코드 블록의 글을 읽어 맞춘다
 * (`sync/page-body.ts`). 연달은 코드 블록은 v1 에서 빈 줄 없이 이어져 그렇다.
 */
const pullWith = (nfm: string, note: string) =>
  notionEnhancedToObsidian(nfm, needsCodeBlockTexts(nfm) ? { codeTexts: codeTextsOf(note) } : {});
const trimEnd = (s: string) => s.replace(/\n+$/, "");
/**
 * Notion 이 저장해 돌려줄 꼴 — v2 로 저장하고 v1 으로 읽는다. 언어 없는 코드 블록은 Notion 이 `plain text` 로 적는다
 * (2026-12-04 실측: 연달은 코드 블록도 그래서 v1 에서 갈린다).
 */
const stored = (nfm: string) => {
  let inCode = false;
  return nfmV2ToV1(nfmV1ToV2(nfm), PAGE)
    .nfm.split("\n")
    .map((line) => {
      if (!/^```/.test(line)) return line;
      inCode = !inCode;
      return inCode && line === "```" ? "```plain text" : line;
    })
    .join("\n");
};
const blocksOf = (nfm: string) =>
  nfm
    .split("\n")
    .filter((line) => line.trim() !== "")
    .join("\n");

describe("무작위 노트 왕복(P28)", () => {
  it("정준형 고정점 — 한 번 다녀온 노트는 다시 다녀와도 같다", () => {
    fc.assert(
      fc.property(vaultNote, (note) => {
        const once = pullWith(stored(push(note)), note);
        expect(trimEnd(pullWith(stored(push(once)), note))).toBe(trimEnd(once));
      }),
      { numRuns: RUNS },
    );
  });

  it("Notion 쪽 고정점 — 저장된 꼴을 받아 다시 보내 저장하면 같은 블록", () => {
    fc.assert(
      fc.property(vaultNote, (note) => {
        const saved = stored(push(note));
        expect(blocksOf(stored(push(pullWith(saved, note))))).toBe(blocksOf(saved));
      }),
      { numRuns: RUNS },
    );
  });

  it("v2 경계 — 저장된 꼴은 다시 저장해도 같은 글", () => {
    fc.assert(
      fc.property(vaultNote, (note) => {
        const saved = stored(push(note));
        expect(stored(saved)).toBe(saved);
      }),
      { numRuns: RUNS },
    );
  });
});
