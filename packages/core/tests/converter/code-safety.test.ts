/**
 * 코드의 글은 어느 쪽으로도 바뀌지 않는다 — 변환기가 아는 태그 · 마커 · escape 를 하나씩 코드에 넣어 본다.
 * 새 변환을 더하면 그 기호를 여기에 더한다.
 */
import { describe, expect, it } from "vitest";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";
import { nfmV1ToV2, nfmV2ToV1 } from "../../src/converter/nfm-v2.js";
import { createDefaultPipeline } from "../../src/converter/pipeline-factory.js";

const PAGE = "00000000000000000000000000000001";
const context = { path: "markdown-api", filePath: "노트.md" } as const;
const pipeline = createDefaultPipeline();

const pull = (v2: string) =>
  pipeline.convertToMarkdown(
    notionEnhancedToObsidian(nfmV2ToV1(v2, PAGE).nfm),
    { ...context, direction: "pull" },
    { properties: {}, notionExportCompact: true },
  );
const push = (note: string) =>
  nfmV1ToV2(
    obsidianToNotionEnhanced(
      pipeline.convertToNotion(note, { ...context, direction: "push" }).content,
    ),
  );

const INLINE = [
  '{color="red"}',
  'a {color="red"}',
  '{toggle="true"}',
  "<br>",
  "<empty-block/>",
  "%%im-nobsidian:toggle-heading%%",
  "%%주석%%",
  "<!-- 주석 -->",
  "a\\|b",
  "\\~ \\^",
  "\\[x\\]",
  "\\$a\\$",
  "\\<b\\>",
  "\\_a\\_",
  "\\\\n",
  "C:\\Users",
  "<details>",
  "<summary>x</summary>",
  "<columns>",
  '<callout icon="x">',
  "==x==",
  "**x** _y_ ~~z~~",
  "[[x]]",
  "![[x.png]]",
  "![a](b.png)",
  "[a](b.md)",
  "[🎵 a](https://example.com/a.mp3)",
  "$x$",
  "$$",
  '<span color="red">x</span>',
  '<mention-page url="https://www.notion.so/00000000000000000000000000000002"/>',
  '<mention-date start="2026-01-01"/>',
  '<date start="2026-01-01" />',
  '<unknown url="https://example.com" alt="bookmark"/>',
  '<page url="x">y</page>',
  "> [!note] x",
  "> q",
  "- [ ] x",
  "[^1]",
  "[^1]: x",
  "^abc",
  "#tag",
  "---",
  "# h",
  "&amp;",
  "<p />",
  "<li></li>",
  '<image source="x" />',
  ":::note",
];
const FENCED = [
  ...INLINE,
  "| a | b |\n| --- | --- |",
  "<table>\n<tr>\n<td>x</td>\n</tr>\n</table>",
  "> [!note] x\n> 본문",
  "---\nk: v\n---",
  "\t탭",
  "    네 칸",
  "$`x`$",
  "`백틱`",
  "\\`",
  "\n\n빈 줄 둘",
];

describe.each([
  ["본문", (block: string) => `앞\n\n${block}\n\n뒤`, (block: string) => `앞\n\n${block}\n\n뒤\n`],
  [
    "콜아웃 속",
    (block: string) => `<callout icon="💡">\n제목\n\n${block}\n\n뒤\n</callout>`,
    (block: string) =>
      `> [!tip] 제목\n${`${block}\n\n뒤`.replace(/^/gm, "> ").replace(/^> $/gm, ">")}\n`,
  ],
])("코드 블록 — %s", (_where, inNotion, inVault) => {
  it.each(FENCED)("%j", (code) => {
    const fence = `\`\`\`javascript\n가\n${code}\n나\n\`\`\``;
    expect(pull(inNotion(fence))).toBe(inVault(fence));
    expect(push(inVault(fence))).toBe(inNotion(fence));
  });
});

describe("인라인 코드", () => {
  it.each(INLINE)("%j", (code) => {
    const note = `앞 \`${code}\` 뒤\n`;
    expect(pull(`앞 <code>${code}</code> 뒤`)).toBe(note);
    expect(push(note)).toBe(`앞 \`${code}\` 뒤`);
  });

  it("백틱이 든 코드는 더 긴 백틱으로 감싼다", () => {
    expect(pull("앞 <code>`x`</code> 뒤")).toBe("앞 `` `x` `` 뒤\n");
  });

  it("줄이 나뉜 코드는 줄마다 코드다", () => {
    expect(pull("앞 <code>가\n나</code> 뒤")).toBe("앞 `가`<br>`나` 뒤\n");
  });
});
