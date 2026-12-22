import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StateDB } from "../../src/state/state-db.js";
import { NoteLinks } from "../../src/sync/note-links.js";
import { wikilinkTitleFromPath } from "../../src/utils/wikilink-title.js";

describe("이름이 같은 노트로 가는 링크(ADR-075)", () => {
  let dir: string;
  let db: StateDB;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "im-nobsidian-links-"));
    db = StateDB.open(join(dir, "s.db"));
  });
  afterEach(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  const add = (...paths: string[]) => {
    for (const obsidianPath of paths) {
      db.upsertWikilink({
        obsidianPath,
        notionPageId: `id:${obsidianPath}`,
        title: wikilinkTitleFromPath(obsidianPath),
        aliases: [],
      });
    }
  };
  const target = (links: NoteLinks, link: string, source: string) =>
    links.resolve(link, source)?.obsidianPath ?? null;

  it("링크를 쓴 노트에서 Obsidian 이 여는 노트로 간다", () => {
    add("B/회의.md", "A/회의.md");
    const links = new NoteLinks(db);

    expect(target(links, "회의", "A/노트.md")).toBe("A/회의.md");
    expect(target(links, "회의", "B/노트.md")).toBe("B/회의.md");
    expect(target(links, "../B/회의", "A/노트.md")).toBe("B/회의.md");
  });

  it("제목이 같은 다른 노트보다 파일 이름이 먼저다", () => {
    add("회의.md");
    db.upsertWikilink({
      obsidianPath: "A/회의 (a1b2).md",
      notionPageId: "id:other",
      title: "회의",
      aliases: [],
    });
    expect(target(new NoteLinks(db), "회의", "A/노트.md")).toBe("회의.md");
  });

  it("이번 push 가 만들 노트를 가리키면 이름이 같은 다른 페이지로 보내지 않는다", () => {
    add("B/회의.md");
    const links = new NoteLinks(db);
    links.expectNotes(["A/회의.md"]);

    expect(target(links, "회의", "A/노트.md")).toBeNull();
    expect(target(links, "회의", "B/노트.md")).toBe("B/회의.md");

    add("A/회의.md");
    expect(target(links, "회의", "A/노트.md")).toBe("A/회의.md");
  });

  it("받을 때는 이름만으로 열리면 이름, 다른 노트가 열리면 경로로 적는다", () => {
    add("회의.md", "A/회의.md", "하나뿐.md");
    const links = new NoteLinks(db);

    expect(links.linkTo("회의.md", "A/노트.md")).toBe("회의");
    expect(links.linkTo("A/회의.md", "A/노트.md")).toBe("A/회의");
    expect(links.linkTo("하나뿐.md", null)).toBe("하나뿐");
    // 링크를 쓰는 노트의 자리를 모르면 미룬다.
    expect(links.linkTo("A/회의.md", null)).toBeNull();
  });

  it("이번 pull 이 같은 이름의 페이지를 더 받으면 끝날 때까지 미룬다", () => {
    add("회의.md");
    const links = new NoteLinks(db);
    links.expectTitles(["회의", "처음", "둘", "둘"]);

    expect(links.linkTo("회의.md", "A/노트.md")).toBeNull();
    expect(links.linkTo("처음.md", "A/노트.md")).toBe("처음");
    expect(links.linkTo("둘.md", "A/노트.md")).toBeNull();
    links.settle();
    expect(links.linkTo("회의.md", "A/노트.md")).toBe("회의");
  });

  it("볼트의 하위 폴더를 이은 연결은 볼트 맨 위 기준으로 적은 링크를 알아본다", () => {
    add("회의.md", "A/회의.md");
    const links = new NoteLinks(db, "업무");

    expect(target(links, "업무/A/회의", "노트.md")).toBe("A/회의.md");
    expect(links.linkTo("A/회의.md", "노트.md")).toBe("업무/A/회의");
  });

  it("되돌린 트랜잭션의 노트는 남지 않는다", () => {
    add("회의.md");
    expect(db.resolveWikilink("회의")).not.toBeNull();
    expect(() =>
      db.transaction(() => {
        add("새.md");
        throw new Error("되돌림");
      }),
    ).toThrow("되돌림");
    expect(db.resolveWikilink("새")).toBeNull();
    expect(db.resolveWikilink("회의")).not.toBeNull();
  });
});
