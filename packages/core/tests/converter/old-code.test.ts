import { describe, expect, it } from "vitest";
import { keepLocalCode } from "../../src/converter/old-code.js";

describe("예전 push 가 바꿔 올린 인라인 코드를 받을 때(ADR-074)", () => {
  it.each([
    ["대괄호 앞 escape", "식 `[^>]*?` 끝", "식 `\\[^>]*?` 끝"],
    ["부등호 앞 escape", "태그 `<b>` 끝", "태그 `\\<b>` 끝"],
    ["미디어 표시", "| `[📄 a](b)` 칸 |", '| `<pdf src="b">a</pdf>` 칸 |'],
    ["글자로 남은 ==", "### ==a_b = c==", "### =\\=a_b = c=\\="],
  ])("%s 는 로컬 표기로 되돌린다", (_name, local, pulled) => {
    expect(keepLocalCode(pulled, local)).toBe(local);
  });

  it("같은 줄의 다른 글을 Notion 에서 고쳤어도 코드는 로컬 것이다", () => {
    expect(keepLocalCode("고친 글 `\\[^>]` 끝", "글 `[^>]` 끝")).toBe("고친 글 `[^>]` 끝");
  });

  it("로컬의 escape 를 Notion 에서 지운 것은 사람이 고친 것이다", () => {
    expect(keepLocalCode("글 `[a]`", "글 `\\[a]`")).toBe("글 `[a]`");
  });

  it("로컬에 바뀐 꼴의 코드가 따로 있으면 그대로 둔다", () => {
    const local = "`[a]` 와 `\\[a]`";
    expect(keepLocalCode(local, local)).toBe(local);
  });

  it("코드 블록 안은 보지 않는다", () => {
    const pulled = "```\n`\\[a]`\n```";
    expect(keepLocalCode(pulled, "`[a]`")).toBe(pulled);
  });

  it("로컬에 없는 코드는 받은 그대로다", () => {
    expect(keepLocalCode("`\\[b]`", "`[a]`")).toBe("`\\[b]`");
  });
});
