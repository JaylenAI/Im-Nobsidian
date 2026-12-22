import { describe, it, expect } from "vitest";
import { CalloutRestorer } from "../../src/converter/post-processors/callout-restorer.js";

describe("CalloutRestorer", () => {
  const restorer = new CalloutRestorer();
  const meta = { direction: "pull" as const, path: "markdown-api" as const, filePath: "test.md" };

  it("preserve marker에서 callout 복원 (open)", () => {
    const input = "%% im-nobsidian:callout:type=warning&foldable=open %%\nContent here";

    const result = restorer.process({ content: input, metadata: meta });

    expect(result.content).toContain("[!warning]+");
  });

  it("preserve marker에서 callout 복원 (closed)", () => {
    const input = "%% im-nobsidian:callout:type=tip&foldable=closed %%";

    const result = restorer.process({ content: input, metadata: meta });

    expect(result.content).toContain("[!tip]-");
  });

  it.each([
    "> \u{26A0}\u{FE0F} **가 나** 다\n> **라**",
    "> \u{1F4DD} **note**\n> 글",
    "> \u{1F4CC} **요약**",
  ])("이모지로 시작하는 인용은 인용이다 — %j", (input) => {
    expect(restorer.process({ content: input, metadata: meta }).content).toBe(input);
  });

  it("callout 없는 콘텐츠는 그대로", () => {
    const input = "# Normal content\n\nNo callouts here";

    const result = restorer.process({ content: input, metadata: meta });

    expect(result.content).toBe(input);
  });
});
