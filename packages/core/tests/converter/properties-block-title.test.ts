/**
 * 페이지 제목은 Notion 페이지 제목이 정본이다 — 본문 첫머리 속성 블록에 `title` 을 적지 않고, 예전에 적힌 것은 받지 않는다.
 *
 * 2026-12-04 실측: Notion 에서 제목을 바꿔 pull 하면 파일 이름은 그대로라 노트에 `title:` 이 생긴다. 그 노트를 고쳐 push 하면
 * `title` 이 속성 블록으로 Notion 본문에 들어갔고, 그 뒤 Notion 에서 제목을 또 바꿔도 pull 은 블록의 옛 제목을 받았다(「no
 * changes」). 다음 push 는 그 옛 제목으로 Notion 제목을 되돌렸다.
 */
import { describe, expect, it } from "vitest";
import { PropertiesTableInjector } from "../../src/converter/pre-processors/properties-table.js";
import { PropertiesTableRestorer } from "../../src/converter/post-processors/properties-table-restorer.js";

const context = (direction: "push" | "pull") => ({
  direction,
  path: "markdown-api",
  filePath: "a.md",
  parentMode: "page",
});

describe("속성 블록의 제목", () => {
  it("push — `title` 은 블록에 넣지 않는다. 제목만 있으면 블록이 없다", () => {
    const inject = (properties: Record<string, unknown>) =>
      new PropertiesTableInjector().process({
        content: "본문",
        context: context("push"),
        metadata: { properties },
      } as never).content;
    expect(inject({ title: "바뀐 제목" })).toBe("본문");
    const out = inject({ title: "바뀐 제목", 분류: "글" });
    expect(out).toContain("분류: 글");
    expect(out).not.toContain("title");
  });

  it("pull — 예전 블록의 `title` 대신 페이지 제목을 받는다", () => {
    const restore = (properties: Record<string, unknown>) =>
      new PropertiesTableRestorer().process({
        content: "```yaml\n# im-nobsidian:properties\ntitle: 옛 제목\n분류: 글\n```\n---\n본문",
        context: context("pull"),
        metadata: { properties },
      } as never);
    const renamed = restore({ title: "새 제목" });
    expect(renamed.metadata.properties).toEqual({ title: "새 제목", 분류: "글" });
    expect(renamed.content).toBe("본문");
    // 파일 이름이 새 제목을 따르면(받은 속성에 title 이 없으면) 옛 제목을 되살리지 않는다.
    expect(restore({}).metadata.properties).toEqual({ 분류: "글" });
  });
});
