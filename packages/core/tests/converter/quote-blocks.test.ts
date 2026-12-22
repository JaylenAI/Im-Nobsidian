/**
 * Obsidian 인용 하나 = Notion 인용 하나(ADR-073).
 *
 * 2026-12-22 실측: 목록 · 표 · 수식 · 문단 여럿이 든 인용이 Notion 에서 글자뿐인 인용 여럿이 됐다(실볼트 533개 · 352노트).
 * Notion 의 인용은 목록 · 표 · 수식 · 코드 · 제목 · 겹인용을 자식으로 갖는다.
 */
import { describe, it, expect } from "vitest";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";
import { splitQuoteBlocks } from "../../src/converter/quote-blocks.js";
import { nfmToBlocks } from "../../src/converter/nfm-to-blocks.js";
import { nfmV1ToV2, nfmV2ToV1 } from "../../src/converter/nfm-v2.js";
import { createDefaultPipeline } from "../../src/converter/pipeline-factory.js";
import { sentForm } from "../../src/converter/sent-form.js";

const lines = (...l: string[]) => l.join("\n");
const PAGE = "0".repeat(32);
const pipeline = createDefaultPipeline();
const PUSH = { direction: "push", path: "markdown-api", filePath: "a.md" } as const;

/** 볼트 → Notion 이 저장하는 v2 → 노트가 없는 새 볼트. */
const stored = (note: string) =>
  nfmV1ToV2(obsidianToNotionEnhanced(pipeline.convertToNotion(note, PUSH).content));
const freshVault = (note: string) =>
  pipeline
    .convertToMarkdown(
      notionEnhancedToObsidian(nfmV2ToV1(stored(note), PAGE).nfm),
      { ...PUSH, direction: "pull" },
      { notionExportCompact: true },
    )
    .trimEnd();

describe("새 볼트가 같은 인용을 받고, 다시 보내도 같다", () => {
  it.each([
    ["두 줄", lines("> 첫 줄", "> 둘째 줄")],
    ["따로 된 인용 둘", lines("> 하나", "> 줄", "", "> 둘")],
    ["문단 둘", lines("> 첫 문단", ">", "> 둘째 문단")],
    ["목록뿐", lines("> - 가", "> - 나")],
    ["글과 목록", lines("> 앞", ">", "> - 가", "> \t- 나", "> - 다", ">", "> 뒤")],
    [
      "표 · 수식 · 제목",
      lines(
        "> 앞",
        ">",
        "> | a | b |",
        "> | --- | --- |",
        "> | 1 | 2 |",
        ">",
        "> $$",
        "> x",
        "> $$",
        ">",
        "> ### 제목",
      ),
    ],
    [
      "코드 — 빈 줄 · `>` 포함",
      lines("> 앞", ">", "> ```python", "> a > b", ">", "> c", "> ```", ">", "> 뒤"),
    ],
    ["코드로 시작", lines("> ```python", "> x", "> ```")],
    ["겹인용", lines("> 앞", ">", "> > 겹", "> > 둘", ">", "> 뒤")],
    ["겹인용의 목록", lines("> 앞", ">", "> > 겹", "> >", "> > - 목록")],
    ["인용 속 콜아웃", lines("> 앞", ">", "> > [!tip] 제목", "> > 본문")],
    [
      "콜아웃 속 인용",
      lines("> [!note] 제목", "> 본문", ">", "> > 안", "> > 둘", ">", "> > 따로", ">", "> 끝"),
    ],
    ["콜아웃 속 목록이 든 인용", lines("> [!note] 제목", "> > 안", "> >", "> > - 목록")],
    ["글 꾸밈 태그로 시작하는 줄 · 태그", lines("> 앞", "> <u>밑줄</u>", "> #태그")],
    ["글자인 목록 표시", lines("> \\- 글자", "", "- \\- 글자")],
    ["첨부", lines("> 앞", ">", "> ![[a.png]]", ">", "> 뒤")],
    ["목록 항목의 인용", lines("- 가", "  > 안", "  >", "  > - 목록", "- 나")],
    ["깊은 항목의 인용", lines("- 가", "    - 나", "        > 안", "        > 둘", "    - 다")],
    [
      "깊은 항목의 콜아웃",
      lines("- 가", "    - 나", "        > [!info] 제목", "        > 본문", "    - 다"),
    ],
    [
      "깊은 항목의 토글",
      lines("- 가", "    - 나", "        > [!toggle]- 제목", "        > 본문", "    - 다"),
    ],
    ["얕은 항목의 인용 — 깊은 항목 뒤", lines("- 가", "    - 나", "", "  > 가의 인용", "- 다")],
    [
      "콜아웃 속 깊은 항목의 글",
      lines("> [!note] 제목", "> - 가", "> \t- 나", "> \t\t> 안", "> - 다"),
    ],
    [
      "콜아웃 속 얕은 항목의 글",
      lines("> [!note] 제목", "> - 가", "> \t- 나", ">", ">   가의 글", "> - 다"),
    ],
  ])("%s", (_name, note) => {
    const received = freshVault(note);
    expect(received).toBe(note);
    expect(stored(received)).toBe(stored(note));
  });
});

describe("push", () => {
  it("인용 블록 하나 — 첫 문단이 글이고 나머지가 자식이다", () => {
    const blocks = nfmToBlocks(
      obsidianToNotionEnhanced(lines("> 앞", "> 둘째", "> - 가", "> - 나", ">", "> 뒤")),
    ) as Array<{
      type: string;
      quote: { rich_text: unknown[]; children: Array<{ type: string }> };
    }>;
    expect(blocks.map((b) => b.type)).toEqual(["quote"]);
    expect(blocks[0]!.quote.children.map((c) => c.type)).toEqual([
      "bulleted_list_item",
      "bulleted_list_item",
      "paragraph",
    ]);
  });

  it.each([
    ["빈 줄 없이 이은 목록", lines("> 앞", "> - 가"), lines("> 앞", ">", "> - 가")],
    [
      "옛 볼트가 받은 꼴 — 인용 아래 두 칸 들인 자식(ADR-022)",
      lines("> 앞", "", "  - 가"),
      lines("> 앞", ">", "> - 가"),
    ],
    ["`>` 뒤 공백 없음", lines(">앞", ">둘"), lines("> 앞", "> 둘")],
    ["앞뒤의 빈 인용 줄", lines(">", "> 앞", ">"), "> 앞"],
    [
      "닫히지 않은 코드",
      lines("> ```javascript", "> x", "", "뒤"),
      lines("> ```javascript", "> x", "> ```", "", "뒤"),
    ],
    [
      "옛 깊이 마커",
      lines("- 가", "    - 나", "  > [!info] 제목 %%im-nobsidian:callout-indent:2%%"),
      lines("- 가", "    - 나", "        > [!info] 제목"),
    ],
  ])("%s 는 같은 꼴로 간다 — pull 이 로컬 표기를 남긴다", (_name, a, b) => {
    const ctx = { ...PUSH, direction: "pull" } as const;
    expect(sentForm(pipeline, a, ctx)).toBe(sentForm(pipeline, b, ctx));
  });

  it("코드 블록 · 들여쓴 코드 안의 `>` 줄은 글이다", () => {
    const fenced = lines("```", "> a", "> - b", "> [!note]", "```");
    expect(obsidianToNotionEnhanced(fenced)).toBe(fenced);
    const indented = lines("글", "", "    > [!info] 코드");
    expect(obsidianToNotionEnhanced(indented)).toBe(indented);
  });

  it("변환 중에만 쓰는 종류는 밖으로 나가지 않는다", () => {
    const note = lines(
      "- 가",
      "\t- 나",
      "\t\t> - 안",
      "\t\t> > - 겹",
      "",
      "> [!note] 콜",
      "> > - 안",
    );
    expect(stored(note)).not.toMatch(/imnquote|quote="true"/);
    expect(freshVault(note)).not.toMatch(/imnquote|quote="true"/);
  });
});

describe("pull", () => {
  it("잇단 인용 블록은 빈 줄로 띄우고 `<br>` 은 `>` 줄로", () => {
    expect(notionEnhancedToObsidian("> 첫 줄<br>둘째 줄\n> 따로\n끝")).toBe(
      "> 첫 줄\n> 둘째 줄\n\n> 따로\n끝",
    );
  });

  it("나눈 줄이 다른 블록으로 읽히면 `<br>` 로 둔다", () => {
    for (const text of ["글<br>- 목록 같은 글", "글<br><br>빈 줄 뒤", "글<br># 제목 같은 글"]) {
      expect(notionEnhancedToObsidian(`> ${text}`)).toBe(`> ${text}`);
    }
  });

  it("글이 빈 인용의 첫 자식 문단은 인용의 글이 되지 않는다", () => {
    const nfm = ">\n\t자식 문단\n\t둘째";
    const vault = notionEnhancedToObsidian(nfm);
    expect(vault).toBe("> <br>\n>\n> 자식 문단\n>\n> 둘째");
    expect(obsidianToNotionEnhanced(vault).replace(/\n+/g, "\n")).toBe(nfm);
  });

  it("코드 블록 안의 `>` 줄은 둔다", () => {
    const note = "```\n> a\n> b\n```";
    expect(splitQuoteBlocks(note)).toBe(note);
  });
});
