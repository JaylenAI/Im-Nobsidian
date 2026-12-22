/**
 * v0.24 가 조각내 올린 인용을 받아도 로컬 인용은 그대로다(ADR-073).
 *
 * 둘째 값은 v0.24.0 변환기가 그 노트로 만든 Notion Markdown 그대로다 — 다시 만들지 말 것.
 */
import { describe, it, expect } from "vitest";
import { notionEnhancedToObsidian } from "../../src/converter/enhanced-md-converter.js";
import { nfmV2ToV1 } from "../../src/converter/nfm-v2.js";
import { createDefaultPipeline } from "../../src/converter/pipeline-factory.js";

const lines = (...l: string[]) => l.join("\n");
const pipeline = createDefaultPipeline();
const CTX = { direction: "pull", path: "markdown-api", filePath: "a.md" } as const;
const pull = (v2: string, localContent: string) =>
  pipeline
    .convertToMarkdown(notionEnhancedToObsidian(nfmV2ToV1(v2, "0".repeat(32)).nfm), CTX, {
      notionExportCompact: true,
      localContent,
    })
    .trimEnd();

describe("v0.24 가 올린 페이지 — Notion 에서 다른 곳만 고쳤다", () => {
  it.each([
    ["문단 둘", lines("> 앞", ">", "> 뒤"), lines("> 앞", "", ">", "", "> 뒤")],
    [
      "목록 — 앞뒤에 다른 인용",
      lines("> 먼저", "", "> 앞", "> - 가", "> - 나", "", "> 나중"),
      lines("> 먼저", "", "> 앞", "", "> \\- 가", "", "> \\- 나", "", "> 나중"),
    ],
    [
      "제목으로 시작",
      lines("> # 제목", ">", "> **굵게** 글", "> 둘째 줄"),
      lines("> \\# 제목", "", ">", "", "> **굵게** 글<br />둘째 줄"),
    ],
    [
      "표",
      lines("> 앞", ">", "> | 가 | 나 |", "> |---|---|", "> | 1 | `a` |", "> | | 2 |", ">", "> 뒤"),
      lines(
        "> 앞",
        "",
        ">",
        "",
        "> | 가 | 나 |",
        "",
        "> |---|---|",
        "",
        "> | 1 | `a` |",
        "",
        "> | | 2 |",
        "",
        ">",
        "",
        "> 뒤",
      ),
    ],
    [
      "한 줄 수식",
      lines("> 글", "> $$a_1 + b_1$$"),
      lines("> 글", "", "> \\$\\$", "", "> a_1 + b_1", "", "> \\$\\$"),
    ],
    [
      "코드 뒤 목록",
      lines("> 앞", "> ```js", "> a()", ">", "> b", "> ```", "> 뒤", "> - 목"),
      lines(
        "<quote>",
        "앞",
        "",
        "```javascript",
        "a()",
        "",
        "b",
        "```",
        "</quote>",
        "",
        "> 뒤",
        "",
        "> \\- 목",
      ),
    ],
    [
      "겹인용",
      lines("> 앞", ">", "> > 겹", "> > 둘"),
      lines("> 앞", "", ">", "", "> \\> 겹", "", "> \\> 둘"),
    ],
    [
      "태그로 시작하는 줄",
      lines("> 글", "> <small>작게</small>"),
      lines("> 글", "", "> \\<small>작게\\</small>"),
    ],
    [
      "콜아웃 속 인용",
      lines("> [!note] 제목", "> 글", ">", "> > 안", "> > - 목록"),
      lines('<callout icon="📝">', "제목", "", "글", "", "> 안", "", "> \\- 목록", "</callout>"),
    ],
    [
      "깊은 목록의 콜아웃",
      lines("- 가", "    - 나", "        > [!info] 제목", "        > 본문"),
      lines("- 가", "  - 나", "    > [!info] 제목", "", "    > 본문"),
    ],
  ])("%s", (_name, local, stored) => {
    expect(pull(`${stored}\n\nNotion 에서 더한 문단`, local)).toBe(
      `${local}\n\nNotion 에서 더한 문단`,
    );
  });
});

it("깊은 목록 속 콜아웃 — Notion 이 실제로 돌려준 글(2026-12-22)", () => {
  const stored = lines(
    "- 가",
    "  - 나",
    "    > \\[!info\\] 제목",
    "",
    "    > 본문",
    "",
    "    > \\- 목록",
    "",
    "    > \\[!tip\\] 둘",
    "  - 다",
    "    > 인용",
    "",
    "    > \\- 목",
    "",
    "끝 고침",
  );
  const local = lines(
    "- 가",
    "    - 나",
    "        > [!info] 제목",
    "        > 본문",
    "        > - 목록",
    "",
    "        > [!tip] 둘",
    "    - 다",
    "        > 인용",
    "        > - 목",
    "",
    "끝",
  );
  expect(pull(stored, local)).toBe(`${local} 고침`);
});

describe("Notion 에서 인용을 고쳤으면 받은 글을 쓴다", () => {
  it("조각 하나의 글을 고쳤다", () => {
    const out = pull("> 앞\n\n> \\- 가 고침\n\n> \\- 나", "> 앞\n> - 가\n> - 나");
    expect(out).toContain("가 고침");
  });

  it("두 줄 인용을 사람이 둘로 나눴다 — 조각낸 흔적이 없다", () => {
    expect(pull("> 앞\n\n> 뒤", "> 앞\n> 뒤")).toBe("> 앞\n\n> 뒤");
  });

  it("같은 인용이 둘이면 차례대로 짝짓는다", () => {
    const local = "> 앞\n>\n> 뒤  \n\n글\n\n> 앞\n>\n> 뒤";
    expect(pull("> 앞\n\n>\n\n> 뒤\n\n글\n\n> 앞\n\n>\n\n> 뒤\n\n끝", local)).toBe(
      `${local}\n\n끝`,
    );
  });
});
