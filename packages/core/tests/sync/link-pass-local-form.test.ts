import { describe, expect, it } from "vitest";
import { createDefaultPipeline } from "../../src/converter/pipeline-factory.js";
import { resolveNotionBlockLinks } from "../../src/converter/notion-id-links.js";
import { LocalForms } from "../../src/sync/local-forms.js";
import type { ConversionContext, WikilinkEntry } from "../../src/types/convert.js";

const PAGE = "11111111111111111111111111111111";
const TARGET = "22222222222222222222222222222222";
const BLOCK = "33333333333333333333333333333333";
const entry: WikilinkEntry = {
  obsidianPath: "A/회의.md",
  notionPageId: TARGET,
  title: "회의",
  aliases: [],
};
const context: ConversionContext = {
  direction: "pull",
  path: "markdown-api",
  filePath: "A/노트.md",
  parentMode: "page",
};

/** 링크의 대상을 이제 아는 볼트 — 처음 받을 때는 몰랐다. */
const forms = () =>
  new LocalForms(
    createDefaultPipeline({
      wikilinkResolver: (text) => (text.endsWith("회의") ? entry : null),
    }),
  );

describe("링크를 푼 뒤 원본의 표기를 되살린다(ADR-075)", () => {
  it("경로로 적은 링크와 그 블록의 콜아웃 접힘", () => {
    const local = "> [!faq]- 접은 콜아웃\n> [[./회의]] 를 본다\n";
    const own = forms();
    own.remember(PAGE, `> [!question] 접은 콜아웃\n> [[notion:${TARGET}]] 를 본다\n`, context, {
      localContent: local,
    });

    expect(own.restore(PAGE, "> [!question] 접은 콜아웃\n> [[A/회의|회의]] 를 본다\n")).toBe(local);
  });

  it("Notion 에서 다른 노트로 바뀐 링크는 받은 글", () => {
    const own = forms();
    own.remember(PAGE, `[[notion:${TARGET}]]\n`, context, { localContent: "[[./회의]]\n" });
    expect(own.restore(PAGE, "[[다른 노트]]\n")).toBe("[[다른 노트]]\n");
  });

  it("풀 링크가 없던 노트 · 비운 뒤에는 그대로", () => {
    const own = forms();
    own.remember(PAGE, "글\n", context, { localContent: "[[./회의]]\n" });
    expect(own.restore(PAGE, "[[A/회의|회의]]\n")).toBe("[[A/회의|회의]]\n");
    own.remember(PAGE, `[[notion:${TARGET}]]\n`, context, { localContent: "[[./회의]]\n" });
    own.clear();
    expect(own.restore(PAGE, "[[A/회의|회의]]\n")).toBe("[[A/회의|회의]]\n");
  });

  it("이름만으로 다른 노트가 열리는 제목 링크는 경로로 — 글자가 그 경로면 별칭이 없다", () => {
    const back = (label: string) =>
      resolveNotionBlockLinks(
        `[${label}](https://www.notion.so/${TARGET}#${BLOCK})`,
        () => "A/회의.md",
        () => "제목",
        null,
        () => "A/회의",
      ).markdown;

    expect(back("A/회의 > 제목")).toBe("[[A/회의#제목]]");
    expect(back("회의 > 제목")).toBe("[[A/회의#제목|회의 > 제목]]");
  });
});
