/**
 * 여러 줄 인용 하나와 인용 여럿(P29) — 볼트의 「빈 줄 없이 이은 `>` 줄」 은 인용 하나, Notion 의 「잇단 인용 블록」 은 인용 여럿이다.
 * 2026-12-04 실측: 볼트의 두 줄 인용 하나가 Notion 에서 인용 블록 둘이 되고, Notion 의 인용 블록 둘이 새 볼트에서 두 줄 인용
 * 하나로 보였다.
 */
import { describe, it, expect } from "vitest";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";
import { joinQuoteLines, splitQuoteBlocks } from "../../src/converter/quote-lines.js";

describe("인용의 줄과 블록(P29)", () => {
  it("push — 빈 줄 없이 이은 인용 줄은 `<br>` 로 한 인용 블록", () => {
    expect(obsidianToNotionEnhanced("> 첫 줄\n> 둘째 줄\n\n> 따로\n")).toBe(
      "> 첫 줄<br>둘째 줄\n\n> 따로\n",
    );
  });

  it("pull — 잇단 인용 블록은 빈 줄로 띄우고 `<br>` 은 `>` 줄로", () => {
    expect(notionEnhancedToObsidian("> 첫 줄<br>둘째 줄\n> 따로\n끝")).toBe(
      "> 첫 줄\n> 둘째 줄\n\n> 따로\n끝",
    );
  });

  it("왕복 — 두 줄 인용 하나와 인용 둘이 그대로", () => {
    const note = "> 한 인용 첫 줄\n> 한 인용 둘째 줄\n\n> 따로 하나\n\n> 따로 둘";
    expect(notionEnhancedToObsidian(obsidianToNotionEnhanced(note))).toBe(note);
  });

  it("목록 안 인용도 같다", () => {
    const note = "- 항목\n  > 안 a\n  > 안 b";
    const sent = obsidianToNotionEnhanced(note);
    expect(sent).toContain("> 안 a<br>안 b");
    expect(notionEnhancedToObsidian(sent)).toBe(note);
  });

  it("콜아웃 본문 · 콜아웃 안 인용은 둔다", () => {
    const note = "> [!note] 제목\n> 본문 하나\n> 본문 둘";
    expect(joinQuoteLines(note)).toBe(note);
    const nfm = '<callout icon="📝">\n\t제목\n\t> 안 a\n\t> 안 b\n</callout>';
    expect(splitQuoteBlocks(nfm)).toBe(nfm);
  });

  it("목록 · 제목 · 임베드 · 마커 · 겹인용 줄은 잇지 않는다", () => {
    for (const second of [
      "- 목록 글",
      "1. 번호",
      "# 제목",
      "![[a.png]]",
      "%%im-nobsidian:x%%",
      "> 겹",
      "| 표 |",
    ]) {
      expect(joinQuoteLines(`> 글\n> ${second}`)).toBe(`> 글\n> ${second}`);
    }
  });

  it("코드 블록 안의 `>` 줄은 둔다", () => {
    const note = "```\n> a\n> b\n```";
    expect(joinQuoteLines(note)).toBe(note);
    expect(splitQuoteBlocks(note)).toBe(note);
  });
});
