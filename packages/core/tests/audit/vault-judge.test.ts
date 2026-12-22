/**
 * 두 볼트 판정(P29) — 「API 한계를 빼면 새 볼트도 원래 볼트와 같다」 를 기계로 가른다. 한계 규칙이 너무 넓으면 진짜 차이를
 * 덮으므로, 규칙마다 «그 부분만 다를 때» 만 설명하는지 잠근다.
 */
import { describe, it, expect } from "vitest";
import { judgeVaults } from "../../src/audit/vault-judge.js";

const enc = new TextEncoder();
const vault = (files: Record<string, string>) =>
  new Map(Object.entries(files).map(([k, v]) => [k, enc.encode(v)]));
const MEETING =
  "> [!meeting] 회의 %%im-nobsidian:meeting-notes:url=https%3A%2F%2Fapp.notion.com%2Fp%2Fa%%";

describe("두 볼트 판정", () => {
  it("같은 볼트는 통과", () => {
    const r = judgeVaults(vault({ "a.md": "글\n" }), vault({ "a.md": "글\n" }));
    expect(r).toMatchObject({ same: 1, unexplained: [], pass: true });
  });

  it("다른 글 · 한쪽에만 있는 파일은 실패", () => {
    const r = judgeVaults(
      vault({ "a.md": "글\n", "only.md": "x" }),
      vault({ "a.md": "글 바뀜\n", "new.md": "y" }),
    );
    expect(r).toMatchObject({
      unexplained: ["a.md"],
      onlyInOriginal: ["only.md"],
      onlyInFresh: ["new.md"],
      pass: false,
    });
  });

  it("회의록 콜아웃 안만 다르면 API 한계로 설명한다", () => {
    const r = judgeVaults(
      vault({ "m.md": `앞\n\n${MEETING}\n> 볼트에서 적은 글\n\n뒤\n` }),
      vault({ "m.md": `앞\n\n${MEETING}\n\n뒤\n` }),
    );
    expect(r).toMatchObject({ explained: { "meeting-notes-body": ["m.md"] }, pass: true });
  });

  it("회의록 밖도 다르면 설명하지 않는다", () => {
    const r = judgeVaults(
      vault({ "m.md": `앞\n\n${MEETING}\n> 볼트에서 적은 글\n\n뒤\n` }),
      vault({ "m.md": `앞\n\n${MEETING}\n\n뒤 바뀜\n` }),
    );
    expect(r).toMatchObject({ unexplained: ["m.md"], pass: false });
  });

  it("강조의 표기(`_` · `*`)만 다르면 설명하고, 낱말 속 밑줄 · 코드 · 다른 글은 설명하지 않는다", () => {
    const judge = (a: string, b: string) => judgeVaults(vault({ "a.md": a }), vault({ "a.md": b }));
    expect(judge("가 _나_ 다 __라__\n", "가 *나* 다 **라**\n")).toMatchObject({
      explained: { "emphasis-mark": ["a.md"] },
      pass: true,
    });
    expect(judge("a_b_c\n", "a*b*c\n").pass).toBe(false);
    expect(judge("`_나_`\n", "`*나*`\n").pass).toBe(false);
    expect(judge("_나_ 다\n", "*나* 라\n").pass).toBe(false);
  });

  it("`.base` 의 줄 차례만 다르면 설명하고, `.md` 는 설명하지 않는다", () => {
    const a = "properties:\n  a: 1\n  b: 2\n";
    const b = "properties:\n  b: 2\n  a: 1\n";
    expect(judgeVaults(vault({ "x.base": a }), vault({ "x.base": b })).pass).toBe(true);
    expect(judgeVaults(vault({ "x.md": a }), vault({ "x.md": b })).pass).toBe(false);
  });
});
