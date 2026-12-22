/**
 * 무작위 노트 왕복(P28) — 손으로 고른 픽스처가 놓치는 조합을 fast-check 가 찾는다.
 *
 * - 정준형 고정점: 한 번 Notion 에 저장됐다 받은 글은 두 번째 왕복에서 바뀌지 않는다 — 바뀌면 pull 마다 노트가 흔들린다
 * - Notion 쪽 고정점: Notion 이 저장한 꼴(v1 → v2 → v1, `storedForm` 과 같다)을 받아 다시 보내 저장하면 같은 꼴 — 다르면
 *   push 마다 Notion 을 다시 쓴다
 * - v2 경계: 저장된 꼴을 다시 v2 로 옮겼다 되돌려도 같은 글(ADR-059) — 다르면 저장할 때마다 글이 흔들린다
 * - Notion 에서 고친 노트: 고친 글과 새 블록을 모두 받고, 새 블록이 이웃 줄에 붙지 않는다(P30)
 * - 다른 볼트: 노트가 없는 볼트가 받아 그대로 다시 보내도 Notion 의 글이 같다(P30)
 * - 같은 볼트: 보낸 노트를 그대로 다시 받으면 글자까지 같다(P30) — 다르면 한 번 고친 노트가 다음 pull 에 바뀐다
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
import { listedCodeToChildren } from "../../src/converter/listed-code.js";
import { needsCodeBlockTexts } from "../../src/converter/nested-code-fence.js";
import { nfmV1ToV2, nfmV2ToV1 } from "../../src/converter/nfm-v2.js";
import { sentForm } from "../../src/converter/sent-form.js";
import { codeLineMask, scanCodeFences } from "../../src/utils/md-regions.js";
import { createDefaultPipeline } from "../../src/converter/pipeline-factory.js";
import { richNote, vaultNote } from "./markdown-arbitrary.js";

/** 야간 회귀는 `PROPERTY_RUNS` 로 더 많이 돌린다. */
const RUNS = Number(process.env.PROPERTY_RUNS ?? 300);
const TIMEOUT_MS = 5_000 + RUNS * 60;
const PAGE = "00000000000000000000000000000000";
/** 파이프라인이 앞에서 하는 {@link listedCodeToChildren} 까지 — 나머지 전처리는 같은 볼트 성질이 함께 돌린다. */
const push = (note: string) => obsidianToNotionEnhanced(listedCodeToChildren(note));
/** 노트의 코드 블록 글 — Notion 이 저장한 코드 블록의 글과 같다. */
const codeTextsOf = (note: string) =>
  new Set(
    scanCodeFences(note).map(({ lead, code }) =>
      code.map((line) => line.slice(Math.min(lead.length, line.search(/\S|$/)))).join("\n"),
    ),
  );
/**
 * 실제 pull 처럼 받는다 — 코드 속 ``` 줄 때문에 코드 범위를 글만으로 가를 수 없으면 코드 블록의 글을 읽어 맞춘다
 * (`sync/page-body.ts`). 연달은 코드 블록은 v1 에서 빈 줄 없이 이어져 그렇다.
 */
const pullWith = (nfm: string, note: string) =>
  notionEnhancedToObsidian(nfm, needsCodeBlockTexts(nfm) ? { codeTexts: codeTextsOf(note) } : {});
const trimEnd = (s: string) => s.replace(/\n+$/, "");
/**
 * Notion 이 저장해 돌려줄 꼴 — v2 로 저장하고 v1 으로 읽는다. 언어 없는 코드 블록은 Notion 이 `plain text` 로 적는다
 * (2026-12-04 실측: 연달은 코드 블록도 그래서 v1 에서 갈린다). `_강조_` 는 `*강조*` 로 돌려준다(2026-12-22 실측).
 */
const starred = (line: string) =>
  line.replace(
    /(?<![\w\\$가-힣])(_{1,2})([^_\n]+)\1(?![\w가-힣])/g,
    (_m, bar: string, text: string) => {
      const stars = "*".repeat(bar.length);
      return `${stars}${text}${stars}`;
    },
  );
const stored = (nfm: string) => {
  let inCode = false;
  return nfmV2ToV1(nfmV1ToV2(nfm), PAGE)
    .nfm.split("\n")
    .map((line) => {
      if (!/^[\t ]*```/.test(line)) return inCode ? line : starred(line);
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

/** Notion 에서 고친 문단 끝에 더한 글. */
const EDIT = " 고침";
/** 빈 줄 없이 이어진 두 줄들 — Obsidian 은 같은 문단으로 잇거나 뒤 줄을 앞 줄의 일부로 읽는다. 코드 · 주석은 빼고, 줄 끝 `\` 는 보지 않는다. */
const joinsOf = (note: string) => {
  const lines = note.replaceAll(EDIT, "").replace(/\\$/gm, "").split("\n");
  const inCode = codeLineMask(note);
  const text = (i: number) => lines[i]!.trim() !== "" && !inCode[i] && !lines[i]!.includes("%%");
  return lines.flatMap((line, i) =>
    i > 0 && text(i) && text(i - 1) ? [`${lines[i - 1]!}\n${line}`] : [],
  );
};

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

  it(
    "같은 볼트 — 보낸 노트를 다시 받으면 글자까지 같다",
    () => {
      const pipeline = createDefaultPipeline();
      const context = { path: "markdown-api", filePath: "노트.md", parentMode: "page" } as const;
      fc.assert(
        fc.property(richNote, (note) => {
          const sent = pipeline.convertToNotion(note, { ...context, direction: "push" });
          const saved = stored(push(sent.content));
          const received = pipeline.convertToMarkdown(
            pullWith(saved, note),
            { ...context, direction: "pull" },
            {
              properties: {},
              notionExportCompact: true,
              localContent: note,
              preserveMarkers: sent.preserveMarkers,
            },
          );
          expect(received).toBe(note);
        }),
        { numRuns: RUNS },
      );
    },
    TIMEOUT_MS,
  );

  it(
    "다른 볼트 — 노트가 없는 볼트가 받아 다시 보내도 Notion 의 글이 같다",
    () => {
      const pipeline = createDefaultPipeline();
      const context = { path: "markdown-api", filePath: "노트.md", parentMode: "page" } as const;
      const send = (note: string) => {
        const sent = pipeline.convertToNotion(note, { ...context, direction: "push" });
        return stored(push(sent.content));
      };
      fc.assert(
        fc.property(richNote, (note) => {
          const saved = send(note);
          const received = pipeline.convertToMarkdown(
            pullWith(saved, note),
            { ...context, direction: "pull" },
            { properties: {}, notionExportCompact: true },
          );
          expect(send(received)).toBe(saved);
        }),
        { numRuns: RUNS },
      );
    },
    TIMEOUT_MS,
  );

  it(
    "Notion 에서 고친 노트 — 고친 글 · 새 블록을 받고, 붙어 있지 않던 줄을 붙이지 않는다",
    () => {
      const pipeline = createDefaultPipeline();
      const context = { path: "markdown-api", filePath: "노트.md", parentMode: "page" } as const;
      const pull = { ...context, direction: "pull" } as const;
      fc.assert(
        fc.property(richNote, fc.nat(), fc.boolean(), (note, at, edit) => {
          const sent = pipeline.convertToNotion(note, { ...context, direction: "push" });
          const saved = stored(push(sent.content)).split("\n");
          const inCode = codeLineMask(saved.join("\n"));
          const paragraphs = saved.flatMap((line, i) =>
            !inCode[i] && /^[가나다]/.test(line) ? [i] : [],
          );
          fc.pre(paragraphs.length > 0);
          const target = paragraphs[at % paragraphs.length]!;
          const added = ["새 문단", "---", "끝 문단"];
          const changed = saved.flatMap((line, i) =>
            i === target ? [edit ? `${line}${EDIT}` : line, ...added] : [line],
          );
          const pulled = pullWith(changed.join("\n"), note);
          const metadata = { properties: {}, notionExportCompact: true };
          const fresh = pipeline.convertToMarkdown(pulled, pull, metadata);
          const received = pipeline.convertToMarkdown(pulled, pull, {
            ...metadata,
            localContent: note,
            preserveMarkers: sent.preserveMarkers,
          });
          expect(sentForm(pipeline, received, pull)).toBe(sentForm(pipeline, fresh, pull));
          const known = new Set([...joinsOf(note), ...joinsOf(fresh)]);
          expect(joinsOf(received).filter((join) => !known.has(join))).toEqual([]);
        }),
        { numRuns: RUNS },
      );
    },
    TIMEOUT_MS,
  );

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
