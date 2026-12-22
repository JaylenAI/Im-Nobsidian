/**
 * P30 — 한 번 고친 노트를 다시 받으면 고치지 않은 줄의 표기가 바뀌던 것들. 실 Notion 에서 v0.24.0 으로 만들기 → 고치기 →
 * push → sync 를 돌려 볼트의 글이 바뀐 자리를 찾았다(2026-12-22). 무작위 노트는 `tests/property` 가 돌린다.
 */
import { describe, it, expect } from "vitest";
import { createDefaultPipeline } from "../../src/converter/pipeline-factory.js";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";
import { sentForm } from "../../src/converter/sent-form.js";

const pipeline = createDefaultPipeline();
const PULL = { direction: "pull", path: "markdown-api", filePath: "note.md" } as const;
const send = (note: string) =>
  obsidianToNotionEnhanced(pipeline.convertToNotion(note, { ...PULL, direction: "push" }).content);
const same = (a: string, b: string) => sentForm(pipeline, a, PULL) === sentForm(pipeline, b, PULL);

describe("목록 표시와 같은 줄에서 시작하는 코드", () => {
  it("빈 항목의 자식 코드로 보내고, 뒤 글은 코드 밖이다", () => {
    expect(send("- ```python\n  a()\n  ```\n\n뒤 ==글==")).toBe(
      '-\n  ```python\n  a()\n  ```\n\n뒤 <span color="yellow_bg">글</span>',
    );
  });

  it("번호 · 인용 속 항목도 같다", () => {
    expect(send("1. ```python\n   a()\n   ```\n2. 둘")).toContain(
      "1.\n   ```python\n   a()\n   ```\n2. 둘",
    );
    expect(same("> - ```js\n>   a()\n>   ```", "> -\n>   ```js\n>   a()\n>   ```")).toBe(true);
  });

  it("닫히지 않은 코드는 그대로 둔다", () => {
    expect(send("- ```js\n  a()")).toContain("- ```js");
  });
});

describe("줄 끝의 `\\`", () => {
  it("줄바꿈으로 적은 `\\` 는 보내지 않는다 — Obsidian 도 그리지 않는다", () => {
    expect(send("하나\\\n둘")).toBe("하나\n둘");
    expect(send("> 하나\\\n> 둘")).toBe("> 하나<br>둘");
  });

  it("줄바꿈이 아닌 자리의 `\\` 는 글자다", () => {
    for (const note of [
      "끝\\",
      "하나\\\n\n둘",
      "하나\\\n- 둘",
      "# 제목\\\n둘",
      "```\na\\\nb\n```",
    ]) {
      expect(send(note), note).toContain("\\");
    }
    expect(send("짝수\\\\\n둘")).toContain("짝수\\\\");
  });
});

describe("Notion 에서 같은 표기 — 로컬 표기를 남긴다", () => {
  it("`_기울임_` · `__굵게__` 는 `*` 와 같다", () => {
    expect(same("_가_ 와 __나__ 와 __다 _라_ 마__", "*가* 와 **나** 와 **다 *라* 마**")).toBe(true);
    expect(same("_`코드` 와 [링크](https://a.b/c_d)_", "*`코드` 와 [링크](https://a.b/c_d)*")).toBe(
      true,
    );
  });

  it("낱말 속 밑줄 · 코드 · 수식의 밑줄은 강조가 아니다", () => {
    expect(same("a_b_c", "a*b*c")).toBe(false);
    expect(same("`_a_`", "`*a*`")).toBe(false);
    expect(same("$x_1 + y_2$", "$x*1 + y*2$")).toBe(false);
  });

  it("줄 끝 글자 `\\` 는 `\\\\` 와 같다", () => {
    expect(same("C:\\Users\\", "C:\\Users\\\\")).toBe(true);
  });
});

describe("콜아웃 속 코드 뒤의 본문", () => {
  const nfm = '<callout icon="💡">\n\t제목\n\t```js\n\ta()\n\t```\n\t하나\n\t둘\n</callout>';

  it("push — 줄마다 블록으로 보낸다(한 문단으로 붙이지 않는다)", () => {
    const sent = send("> [!tip] 제목\n> ```js\n> a()\n> ```\n> 하나\n> 둘");
    expect(sent).toContain("\n\t하나\n\t둘\n");
    expect(sent).not.toContain("<br>");
  });

  it("빈 목록 항목 둘도 붙이지 않는다", () => {
    expect(send("> [!tip] 제목\n> ```js\n> a()\n> ```\n> -\n> -")).not.toContain("<br>");
    expect(send("> -\n> -")).not.toContain("<br>");
  });

  it("받아서 다시 보내도 같은 블록이다", () => {
    const received = pipeline.convertToMarkdown(notionEnhancedToObsidian(nfm), PULL, {
      notionExportCompact: true,
    });
    expect(send(received).replace(/\n+/g, "\n")).toContain("\n\t하나\n\t둘\n");
  });
});

describe("Notion 에서 문단을 고치고 새 블록을 더한 노트", () => {
  const pull = (nfm: string, local: string) =>
    pipeline.convertToMarkdown(notionEnhancedToObsidian(nfm), PULL, {
      notionExportCompact: true,
      localContent: local,
    });

  it("새 블록 앞뒤에 빈 줄을 둔다 — 고친 문단에 붙지 않는다", () => {
    expect(pull("문단 둘\n새 문단\n---\n끝", "문단 하나\n")).toBe(
      "문단 둘\n\n새 문단\n\n---\n\n끝\n",
    );
    expect(pull("가\n나 고침\n|a|b|\n끝", "가\n\n나\n\n끝\n")).toBe(
      "가\n\n나 고침\n\n|a|b|\n\n끝\n",
    );
  });

  it("로컬에서 붙여 쓴 줄은 하나를 고쳐도 붙어 있다", () => {
    expect(pull("첫 줄 고침\n둘째 줄", "첫 줄\n둘째 줄\n")).toBe("첫 줄 고침\n둘째 줄\n");
  });
});

describe("주석이 있는 노트", () => {
  const pullBack = (note: string) =>
    pipeline.convertToMarkdown(notionEnhancedToObsidian(send(note).replace(/\n+/g, "\n")), PULL, {
      notionExportCompact: true,
      localContent: note,
    });

  it("목록 첫 줄의 코드 · `*` 글머리표 옆 주석도 제자리다", () => {
    for (const note of [
      "> %%메모%%\n\n- ```python\n  가\n  ```\n\n- b\n",
      "- [ ] 할 일\n\n%%메모%%\n\n* ```python\n  가\n  ```\n\n# 제목\n",
    ]) {
      expect(pullBack(note)).toBe(note);
    }
  });

  it("주석 뒤 구분선 사이의 글이 속성으로 읽혀 사라지지 않는다", () => {
    const note = "%%메모%%\n\n---\n\n중요: 글\n\n---\n\n# 제목\n";
    expect(pullBack(note)).toBe(note);
  });
});
