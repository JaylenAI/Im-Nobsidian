import { describe, expect, it } from "vitest";
import { certainLinkTarget, noteLinkPath, rankLinkTargets } from "../../src/utils/link-target.js";

/** 2026-12-22 Obsidian 1.12.4 에서 `getFirstLinkpathDest(링크, "lp/A/n.md")` 가 돌려준 것. */
const VAULT = [
  "lp/n.md",
  "lp/A/n.md",
  "lp/A/t.md",
  "t.md",
  "lp/t.md",
  "img/a.png",
  "lp/A/img/a.png",
  "sub/b.md",
  "lp/A/sub/b.md",
  "lp/B/only.md",
  "lp/B/deep/t.md",
  "lp/A/x y.md",
  "lp/A/note.v1.md",
];
const SOURCE = "lp/A/n.md";

describe("링크가 가리키는 파일 — Obsidian 과 같다(ADR-075)", () => {
  it.each([
    ["t", "t.md"],
    ["t.md", "t.md"],
    ["T", "t.md"],
    ["sub/b", "sub/b.md"],
    ["./t.md", "lp/A/t.md"],
    ["../t", "lp/t.md"],
    ["../../t.md", "t.md"],
    ["/t", "t.md"],
    ["only", "lp/B/only.md"],
    ["B/only", "lp/B/only.md"],
    ["../B/only.md", "lp/B/only.md"],
    ["./x y.md", "lp/A/x y.md"],
    ["note.v1", "lp/A/note.v1.md"],
    ["lp/t.md", "lp/t.md"],
    ["deep/t", "lp/B/deep/t.md"],
  ])("노트 %s → %s", (link, target) => {
    expect(rankLinkTargets(VAULT, noteLinkPath(link), SOURCE)[0]).toBe(target);
  });

  it.each([
    ["img/a.png", "img/a.png"],
    ["./img/a.png", "lp/A/img/a.png"],
    ["../img/a.png", undefined],
    ["../../../a.png", undefined],
  ])("첨부 %s → %s", (link, target) => {
    expect(rankLinkTargets(VAULT, link, SOURCE)[0]).toBe(target);
  });

  it("볼트 맨 위에 없으면 노트의 폴더 안, 그다음 짧은 경로", () => {
    const paths = ["Z/회의.md", "A/deep/er/회의.md", "B/회의.md"];
    expect(rankLinkTargets(paths, "회의.md", "A/노트.md")[0]).toBe("A/deep/er/회의.md");
    expect(rankLinkTargets(paths, "회의.md", "C/노트.md")).toEqual([
      "B/회의.md",
      "Z/회의.md",
      "A/deep/er/회의.md",
    ]);
  });

  it("자리도 길이도 같은 둘이면 정하지 않는다", () => {
    const paths = ["A/회의.md", "B/회의.md", "긴 폴더/회의.md"];
    expect(certainLinkTarget(paths, "회의.md", "C/노트.md")).toBeNull();
    expect(certainLinkTarget(paths, "회의.md", "B/노트.md")).toBe("B/회의.md");
    expect(certainLinkTarget(paths.slice(1), "회의.md", "C/노트.md")).toBe("B/회의.md");
  });

  it("대소문자만 다른 두 파일이면 글자가 같은 것", () => {
    expect(rankLinkTargets(["Note.md", "note.md"], "note.md")[0]).toBe("note.md");
    expect(rankLinkTargets(["Note.md", "note.md"], "Note.md")[0]).toBe("Note.md");
  });

  it("자모로 풀어 쓴(NFD) 링크도 찾는다", () => {
    expect(rankLinkTargets(["A/회의.md"], "회의.md".normalize("NFD"))).toEqual(["A/회의.md"]);
  });
});
