/**
 * 목록 항목 · 빈 글 블록의 v2 모양 — 모두 2026-12-22 실 Notion 에서 만들고 내보내 확인한 짝이다.
 * 어긋나면 Notion 에서 항목이 사라지거나(빈 항목), 자식이 항목의 글에 붙거나(첫 자식 문단), push 가 400 이 된다(색 할 일).
 */
import { describe, expect, it } from "vitest";
import { nfmV1ToV2, nfmV2ToV1 } from "../../src/converter/nfm-v2.js";

const PAGE = "00000000000000000000000000000001";
const toV1 = (v2: string) => nfmV2ToV1(v2, PAGE).nfm;

const PAIRS: ReadonlyArray<readonly [name: string, v1: string, v2: string]> = [
  ["빈 글머리표", "-", "<ul>\n<li></li>\n</ul>"],
  ["빈 번호 — 이어지는 번호", "1. 가\n2.", '1. 가\n\n<ol start="2">\n<li></li>\n</ol>'],
  ["빈 할 일", "- [ ]", '<todo checked="false"></todo>'],
  ["색 있는 할 일", '- [x] 끝 {color="red"}', '<todo checked="true" color="red">\n끝\n</todo>'],
  ["색 있는 빈 항목", '- {color="red"}', '<ul>\n<li color="red"></li>\n</ul>'],
  ["첫 자식이 문단", "- 가\n\t자식\n\t- 항목", "- 가\n\n  자식\n\n  - 항목"],
  ["번호의 첫 자식이 문단", "1. 가\n\t자식", "1. 가\n\n   자식"],
  ["첫 자식이 목록", "- 가\n\t- 나", "- 가\n  - 나"],
  ["글 없이 자식만 — 항목", "-\n\t자식", "<ul>\n<li>\n<p />\n\n자식\n</li>\n</ul>"],
  ["글 없이 자식만 — 할 일", "- [ ]\n\t자식", '<todo checked="false">\n<p />\n\n자식\n</todo>'],
];

describe("목록 항목 v1 ↔ v2", () => {
  it.each(PAIRS)("%s — 보내기", (_name, v1, v2) => {
    expect(nfmV1ToV2(v1)).toBe(v2);
  });

  it.each(PAIRS)("%s — 받기", (_name, v1, v2) => {
    expect(toV1(v2)).toBe(v1);
  });

  it("Notion 이 내보내는 자식 문단(`<p>`)도 자식이다", () => {
    expect(toV1("- 가\n  <p>\n  자식\n  </p>\n\n  - 항목")).toBe("- 가\n\t자식\n\t- 항목");
  });
});

describe("글이 빈 블록", () => {
  it("글 없이 자식만 있는 문단 — `<p>` 글자가 새지 않는다", () => {
    const v2 = "<p>\n<p />\n\n자식\n</p>";
    expect(toV1(v2)).not.toContain("<p>");
    expect(toV1(v2)).toContain("\t자식");
  });
});
