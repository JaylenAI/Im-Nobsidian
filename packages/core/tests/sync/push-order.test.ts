/**
 * 새 노트를 가리키는 대상부터 만드는 차례(0.23) — 같은 push 에서 뒤에 만들 노트로 가는 위키링크는 모두 올린 뒤 노트를
 * 한 번 더 보내야 멘션이 된다(N8). 노트마다 요청 3번이다 — 서로 이어진 새 노트 150개의 첫 push 에서 576번 중 408번.
 */
import { describe, it, expect } from "vitest";
import { orderByLinkTargets, wikilinkTargetsIn } from "../../src/sync/push-order.js";
import type { LocalChange } from "../../src/types/sync.js";

const change = (path: string, type: LocalChange["type"] = "created") => ({ path, type });

describe("새 노트를 만드는 차례", () => {
  it("링크 대상 이름 — 별칭 · 제목 · 임베드", () => {
    expect(
      wikilinkTargetsIn("[[A]] [[B|별칭]] [[C#제목]] ![[D.md]] [[#자기 제목]] [[폴더/E^블록]]"),
    ).toEqual(["A", "B", "C", "D.md", "폴더/E^블록"]);
  });

  it("사슬은 끝에서부터 — 앞 노트는 바로 앞 대상만 기다린다", () => {
    const changes = ["F/n1.md", "F/n2.md", "F/n3.md"].map((p) => change(p));
    const contents = new Map([
      ["F/n1.md", "[[n2]]"],
      ["F/n2.md", "[[n3]]"],
      ["F/n3.md", "끝"],
    ]);

    const { ordered, waitsFor } = orderByLinkTargets(changes, contents);

    expect(ordered.map((c) => c.path)).toEqual(["F/n3.md", "F/n2.md", "F/n1.md"]);
    expect(Object.fromEntries(waitsFor)).toEqual({
      "F/n2.md": ["F/n3.md"],
      "F/n1.md": ["F/n2.md"],
    });
  });

  it("서로 가리키는 고리는 한쪽을 끊는다 — 기다림이 돌지 않는다", () => {
    const changes = [change("a.md"), change("b.md")];
    const contents = new Map([
      ["a.md", "[[b]]"],
      ["b.md", "[[a]]"],
    ]);

    const { ordered, waitsFor } = orderByLinkTargets(changes, contents);

    expect(ordered.map((c) => c.path)).toEqual(["b.md", "a.md"]);
    expect(Object.fromEntries(waitsFor)).toEqual({ "a.md": ["b.md"] });
  });

  it("다른 변경은 제자리 — 새 노트끼리만 바꾼다", () => {
    const changes = [
      change("x.md", "deleted"),
      change("a.md"),
      change("m.md", "modified"),
      change("b.md"),
    ];
    const contents = new Map([["a.md", "[[b]]"]]);

    const { ordered } = orderByLinkTargets(changes, contents);

    expect(ordered.map((c) => `${c.type}:${c.path}`)).toEqual([
      "deleted:x.md",
      "created:b.md",
      "modified:m.md",
      "created:a.md",
    ]);
  });

  it("경로로 가리키면 그 노트, 같은 파일 이름이 둘이면 Obsidian 이 여는 노트", () => {
    const changes = [change("p.md"), change("A/same.md"), change("B/same.md"), change("B/q.md")];
    const contents = new Map([
      ["p.md", "[[B/same]]"],
      ["B/q.md", "[[same]]"],
    ]);

    const { waitsFor } = orderByLinkTargets(changes, contents);

    expect(waitsFor.get("p.md")).toEqual(["B/same.md"]);
    expect(waitsFor.get("B/q.md")).toEqual(["B/same.md"]);
  });

  it("이미 있는 노트 · 자기 링크는 기다리지 않는다", () => {
    const changes = [change("a.md"), change("b.md")];
    const contents = new Map([
      ["a.md", "[[a]] [[옛 노트]]"],
      ["b.md", ""],
    ]);

    expect(orderByLinkTargets(changes, contents).waitsFor.size).toBe(0);
  });
});
