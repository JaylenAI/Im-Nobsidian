/** 목록 항목 속 첨부(ADR-077) — 항목의 자식으로 보내고, 글이 없는 항목이면 한 줄로 받는다. */
import { describe, expect, it } from "vitest";
import { createDefaultPipeline } from "../../src/converter/pipeline-factory.js";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";
import { isCompactExport } from "../../src/converter/post-processors/block-spacer.js";
import { sentForm } from "../../src/converter/sent-form.js";

const pipeline = createDefaultPipeline();
const PUSH = { direction: "push", path: "markdown-api", filePath: "a.md" } as const;
const PULL = { ...PUSH, direction: "pull" } as const;

const convert = (note: string) =>
  obsidianToNotionEnhanced(pipeline.convertToNotion(note, PUSH).content);
/** 보낼 글 — 마커는 줄여 본다. */
const sent = (note: string) => convert(note).replace(/ %%.*?%%/g, "");
/** 자리표시자가 그림이 된 뒤 Notion 이 압축형으로 돌려준 글을 받는다. */
const received = (note: string) => {
  const exported = convert(note)
    .replace(/> 📎 (\S+) %%.*?%%/g, "![](https://x.y/$1)")
    .replace(/\n{2,}/g, "\n")
    .replace(/ {4}/g, "\t");
  return pipeline.convertToMarkdown(notionEnhancedToObsidian(exported), PULL, {
    notionExportCompact: isCompactExport(exported),
  });
};

describe("보낼 때 — 항목의 자식으로", () => {
  it.each([
    ["글 없는 항목", "- ![[a.png]]\n- 둘\n", "- \n    > 📎 a.png\n- 둘"],
    ["글 뒤", "- 글 ![[a.png]]\n- 둘\n", "- 글\n    > 📎 a.png\n- 둘"],
    ["앞뒤 글", "1. 글 ![[a.pdf]] 뒤\n2. 둘\n", "1. 글\n    > 📎 a.pdf\n    뒤\n2. 둘"],
    ["할 일", "- [ ] ![[a.png]]\n", "- [ ] \n    > 📎 a.png"],
    ["자식이 있는 항목", "- ![[a.png]] 뒤\n\t- 자식\n", "- \n\t> 📎 a.png\n\t뒤\n\t- 자식"],
    ["딸린 줄", "- 글\n    앞 ![[a.png]] 뒤\n", "- 글\n    앞\n    > 📎 a.png\n    뒤"],
    ["넓은 번호", "1000. ![[a.png]]\n", "1000. \n      > 📎 a.png"],
    ["목록 뒤의 맨 바깥 줄", "- 글\n\n앞 ![[a.png]] 뒤\n", "- 글\n앞\n> 📎 a.png\n뒤"],
  ])("%s", (_name, note, expected) => {
    expect(
      sent(note)
        .replace(/\n{2,}/g, "\n")
        .replace(/\n[ \t]+\n/g, "\n")
        .trimEnd(),
    ).toBe(expected);
  });

  it("콜아웃 속 목록도 항목 안에 둔다", () => {
    expect(sent("> [!note] 제목\n> - 글 ![[a.png]]\n> - 둘\n")).toMatch(
      /\n\t- 글\n\t\t {0,2}> 📎 a\.png\n\t- 둘/,
    );
  });
});

describe("받을 때", () => {
  it.each([
    ["글 없는 항목", "- ![[a.png]]\n- 둘\n", "- ![](https://x.y/a.png)\n- 둘\n"],
    ["번호", "1. ![[a.png]]\n2. 둘\n", "1. ![](https://x.y/a.png)\n2. 둘\n"],
    ["할 일", "- [ ] ![[a.png]]\n- [x] 둘\n", "- [ ] ![](https://x.y/a.png)\n- [x] 둘\n"],
    ["인용", "> - ![[a.png]]\n> - 둘\n", "> - ![](https://x.y/a.png)\n> - 둘\n"],
    ["글이 있는 항목", "- 글 ![[a.png]]\n", "- 글\n    ![](https://x.y/a.png)\n"],
  ])("%s", (_name, note, expected) => {
    expect(received(note)).toBe(expected);
  });

  it("코드 속 글은 그대로 둔다", () => {
    const note = "```\n-\n    ![x](https://a.b/c.png)\n```\n";
    expect(pipeline.convertToMarkdown(note, PULL)).toBe(note);
  });

  it.each([
    ["첨부", "- ![[a.png]]\n- 둘\n", "-\n    ![[a.png]]\n- 둘\n"],
    ["외부 그림", "- ![x](https://a.b/c.png)\n", "-\n    ![x](https://a.b/c.png)\n"],
    ["할 일", "- [ ] ![[a.png]]\n", "- [ ]\n    ![[a.png]]\n"],
  ])("두 모양은 보낼 꼴이 같다 — %s", (_name, one, two) => {
    expect(sentForm(pipeline, one, PULL)).toBe(sentForm(pipeline, two, PULL));
  });
});
