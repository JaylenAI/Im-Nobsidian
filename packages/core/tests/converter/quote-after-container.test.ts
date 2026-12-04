/**
 * 콜아웃 · 토글 바로 뒤의 인용 블록은 콜아웃 본문이 아니다(P28 무작위 왕복이 찾음).
 *
 * Notion v1 은 블록을 빈 줄 없이 잇는다(`</callout>` 다음 줄이 `> 인용`). 예전 pull 은 그 인용을 콜아웃 본문으로 이어 붙였다 —
 * 새 볼트가 Notion 의 인용을 콜아웃 안으로 받고, 그 노트를 올리면 Notion 에서도 인용이 콜아웃에 들어갔다(2026-12-04 실 Notion:
 * 블록은 callout · quote · paragraph 로 따로였다).
 */
import { describe, it, expect } from "vitest";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";

describe("콜아웃 · 토글 뒤의 인용", () => {
  it("콜아웃 뒤 인용은 빈 줄로 띄운 따로 된 인용으로 받는다 — 다시 보내도 콜아웃 밖", () => {
    const pulled = notionEnhancedToObsidian(
      '<callout icon="📝">\n\t제목\n\t본문\n</callout>\n> 뒤 인용',
    );
    expect(pulled).toBe("> [!note] 제목\n> 본문\n\n> 뒤 인용");
    expect(obsidianToNotionEnhanced(pulled)).toBe(
      '<callout icon="📝">\n\t제목\n\t본문\n</callout>\n\n> 뒤 인용',
    );
  });

  it("토글 뒤 인용도 따로", () => {
    expect(
      notionEnhancedToObsidian("<details>\n<summary>토글</summary>\n\t속\n</details>\n> 인용"),
    ).toBe("> [!toggle]- 토글\n> 속\n\n> 인용");
  });

  it("목록 안에서도 같은 깊이의 인용은 따로", () => {
    expect(
      notionEnhancedToObsidian(
        '- 목록\n\t<callout icon="📝">\n\t\t제목\n\t</callout>\n\t> 안 인용',
      ),
    ).toBe("- 목록\n  > [!note] 제목\n\n  > 안 인용");
  });

  it("콜아웃 본문의 여러 문단은 예전처럼 한 콜아웃으로 잇는다", () => {
    expect(
      notionEnhancedToObsidian('<callout icon="📝">\n\t제목\n\t첫 문단\n\n\t둘째 문단\n</callout>'),
    ).not.toContain("\n\n> 둘째");
  });
});
