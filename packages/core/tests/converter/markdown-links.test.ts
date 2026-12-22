/** 볼트 안을 가리키는 표준 마크다운 링크(ADR-076) — 기대값은 Obsidian 1.12.4 · Notion 실측(2026-12-22)이다. */
import { describe, expect, it } from "vitest";
import {
  localTarget,
  markdownEmbedsToWiki,
  markdownNoteTargets,
  portableUrl,
  restoreSpelledLinks,
} from "../../src/converter/markdown-links.js";
import { anchoredWikilinkTargets } from "../../src/converter/anchor-links.js";
import { createDefaultPipeline } from "../../src/converter/pipeline-factory.js";
import { sentForm } from "../../src/converter/sent-form.js";
import type { AnchorLookup } from "../../src/converter/anchor-links.js";
import { richTextToNfm } from "../../src/converter/blocks-to-nfm.js";
import { nfmInlineToRichText } from "../../src/converter/nfm-inline.js";
import { restoreLocalForm } from "../../src/converter/local-form.js";
import { resolveNotionIdWikilinks } from "../../src/converter/notion-id-links.js";
import { orderByLinkTargets } from "../../src/sync/push-order.js";

const ID = "11111111-2222-3333-4444-555555555555";
const URL = `https://www.notion.so/${ID.replaceAll("-", "")}`;
const NOTES: Record<string, string> = {
  노트: "노트.md",
  "a/노트 둘": "a/노트 둘.md",
  only: "only.md",
  "v1.2": "v1.2.md",
};
const pipeline = createDefaultPipeline({
  wikilinkResolver: (text) =>
    NOTES[text] ? { notionPageId: ID, obsidianPath: NOTES[text], title: text } : null,
});
const convert = (note: string, anchors?: AnchorLookup) =>
  pipeline.convertToNotion(note, {
    direction: "push",
    path: "markdown-api",
    filePath: "f/글.md",
    anchors,
  });
const sent = (note: string) => convert(note).content.trim();

describe("노트로 가는 마크다운 링크", () => {
  it.each([
    ["[글](노트.md)", `[글](${URL})`],
    ["[글](%EB%85%B8%ED%8A%B8.md)", `[글](${URL})`],
    ["[글](<a/노트 둘.md>)", `[글](${URL})`],
    ["[글](a/노트%20둘.md)", `[글](${URL})`],
    ['[글](노트.md "설명")', `[글](${URL})`],
    ["[글](only)", `[글](${URL})`],
    ["[글](v1.2)", `[글](${URL})`],
    ["[`코드` 글](노트.md)", `[\`코드\` 글](${URL})`],
    ["[노트](노트.md)", `<mention-page id="${ID}">노트</mention-page>`],
  ])("%s", (note, expected) => {
    expect(sent(note)).toBe(expected);
  });

  it("제목 · 블록 링크는 그 블록으로 간다", () => {
    const anchors: AnchorLookup = {
      selfPageId: ID,
      blockOf: (_page, anchor) => (anchor === "첫 제목" || anchor === "^b1" ? ID : null),
    };
    const block = `${URL}#${ID.replaceAll("-", "")}`;
    expect(convert("[글](노트.md#첫%20제목)", anchors).content.trim()).toBe(`[글](${block})`);
    expect(convert("[글](노트.md#%5Eb1)", anchors).content.trim()).toBe(`[글](${block})`);
    expect(convert("[글](#첫%20제목)", anchors).content.trim()).toBe(`[글](${block})`);
  });

  it("아직 없는 노트는 상대 주소로 두고, 생기면 다시 보내도록 적는다", () => {
    const { content, preserveMarkers } = convert("[글](나중.md)");
    expect(content.trim()).toBe("[글](./나중.md)");
    expect(preserveMarkers).toMatchObject([{ type: "wikilink", params: { text: "나중" } }]);
  });

  it("push 의 차례 · 앵커 조회가 마크다운 링크도 본다", () => {
    const note = "[a](나.md) [b](다#제목) `[c](라.md)` ![d](그림.png) [e](https://x.md)";
    expect(markdownNoteTargets(note)).toEqual(["나", "다#제목"]);
    expect(anchoredWikilinkTargets(note)).toEqual(["다#제목"]);
    const changes = ["가.md", "나.md"].map((path) => ({ path, type: "created" as const }));
    const contents = new Map([
      ["가.md", "[글](나.md)"],
      ["나.md", ""],
    ]);
    expect(orderByLinkTargets(changes, contents).ordered.map((c) => c.path)).toEqual([
      "나.md",
      "가.md",
    ]);
  });
});

describe("노트가 아닌 것으로 가는 링크 — Notion 이 웹 주소로 바꾸지 않는 꼴", () => {
  it.each([
    ["setup.sh", "./setup.sh"],
    ["docs/setup.sh", "docs/setup.sh"],
    ["./setup.sh", "./setup.sh"],
    ["../b/setup.sh", "../b/setup.sh"],
    ["/setup.sh", "../setup.sh"],
    ["a(1).pdf", "./a%281%29.pdf"],
    ["file.pdf#page=3", "./file.pdf#page=3"],
  ])("%s → %s", (url, expected) => {
    expect(portableUrl(localTarget(url)!, "f/글.md")).toBe(expected);
    expect(sent(`[글](${url})`)).toBe(`[글](${expected})`);
  });

  it.each(["https://a.com", "mailto:a@b.c", "obsidian://open", "//a.com/b", `/${"a".repeat(32)}`])(
    "볼트 밖은 그대로 — %s",
    (url) => {
      expect(localTarget(url)).toBeNull();
      expect(sent(`[글](${url})`)).toBe(`[글](${url})`);
    },
  );

  it("코드 · escape 속은 글자다", () => {
    for (const note of ["`[a](b.md)`", "```\n[a](b.sh)\n```", "\\[a](b.sh)"]) {
      expect(sent(note)).toContain("b.");
      expect(sent(note)).not.toContain("./b");
    }
  });
});

describe("볼트의 그림을 가리키는 마크다운 임베드", () => {
  it.each([
    ["![](img/a.png)", "![[img/a.png]]"],
    ["![설명](../img/a%20b.png)", "![[../img/a b.png|설명]]"],
    ["![설명|300](a.png)", "![[a.png|설명|300]]"],
    ["![300](a.png)", "![[a.png|300]]"],
    ["![글](노트.md#제목)", "![[노트#제목|글]]"],
    ["| ![설명](a.png) |", "| ![[a.png\\|설명]] |"],
    ["[![설명](a.png)](https://x.com)", "[![[a.png|설명]]](https://x.com)"],
    ["[![설명](a.png)](노트.md)", "![[a.png|설명]] [노트](노트.md)"],
    ["![설명](https://x.com/a.png)", "![설명](https://x.com/a.png)"],
    ["`![설명](a.png)`", "`![설명](a.png)`"],
    ["![설명](a[1].png)", "\\![설명](./a%5B1%5D.png)"],
  ])("%s → %s", (note, expected) => {
    expect(markdownEmbedsToWiki(note, "글.md")).toBe(expected);
  });

  it("위키 임베드와 같은 자리표시자로 올라간다", () => {
    expect(sent("앞 ![설명](a.png) 뒤")).toBe(sent("앞 ![[a.png|설명]] 뒤"));
  });
});

describe("같은 볼트는 적은 표기를 지킨다 — 받은 글과 보낼 꼴이 같다", () => {
  const form = (note: string) =>
    sentForm(pipeline, note, { direction: "pull", path: "markdown-api", filePath: "f/글.md" });
  it.each([
    ["[글](노트.md)", "[[노트|글]]"],
    ["[글](setup.sh)", "[글](./setup.sh)"],
    ["[글](나중.md)", "[글](./나중.md)"],
    ["![설명](a.png)", "![[a.png|설명]]"],
    ["[글](노트.md#첫%20제목)", "[[노트#첫 제목|글]]"],
    ["[글](#첫%20제목)", "[[#첫 제목|글]]"],
    ["[**굵게**](노트.md)", "[[노트|**굵게**]]"],
  ])("%s · %s", (local, received) => {
    expect(form(local)).toBe(form(received));
  });
});

describe("받을 때", () => {
  const lookup = () => "a/노트 둘.md";
  const page = "1".repeat(32);
  it.each([
    [`[[notion:${page}|별칭]]`, "[[노트 둘|별칭]]"],
    [`[[notion:${page}|**굵게** 글]]`, "[**굵게** 글](노트%20둘.md)"],
    [`[[notion:${page}|\`코드\`]]`, "[`코드`](노트%20둘.md)"],
    [`[[notion:${page}|a\\*b]]`, "[a\\*b](노트%20둘.md)"],
    [`| [[notion:${page}\\|==강조==]] |`, "| [==강조==](노트%20둘.md) |"],
  ])("서식이 든 링크 글자는 마크다운 링크로 — %s", (received, expected) => {
    expect(resolveNotionIdWikilinks(received, lookup).markdown).toBe(expected);
  });

  it("블록 수가 달라진 노트도 그대로인 블록의 표기를 지킨다", () => {
    const local = "하나 [글](노트.md)\n\n지울 문단\n\n둘 [글](only.md)\n\n셋 [글](노트.md)\n";
    const received = "하나 [[노트|글]]\n\n둘 [[only|글]]\n\n셋 [[노트|글]]\n";
    const form = (note: string) =>
      sentForm(pipeline, note, { direction: "pull", path: "markdown-api", filePath: "f/글.md" });
    expect(restoreLocalForm(received, local, form)).toBe(
      "하나 [글](노트.md)\n\n둘 [글](only.md)\n\n셋 [글](노트.md)\n",
    );
  });
});

describe("블록 API — 거절하는 주소의 링크는 글자로 보내고 링크로 받는다", () => {
  it.each(["obsidian://open?vault=a", "docs/none.pdf", "#제목", "./setup.sh"])("%s", (url) => {
    const items = nfmInlineToRichText(`앞 [**굵** 글](${url}) 뒤`);
    expect(JSON.stringify(items)).not.toContain('"link"');
    expect(richTextToNfm(items as never)).toBe(`앞 [**굵** 글](${url}) 뒤`);
  });
  it.each(["./노트.md", "https://a.com/b", "mailto:a@b.c"])("받는 주소는 링크다 — %s", (url) => {
    expect(JSON.stringify(nfmInlineToRichText(`[글](${url})`))).toContain('"link"');
  });
  it("주소가 아닌 글은 글자로 둔다", () => {
    expect(restoreSpelledLinks("\\[x\\](y) \\[x\\](https://a.com)")).toBe(
      "\\[x\\](y) \\[x\\](https://a.com)",
    );
  });
});
