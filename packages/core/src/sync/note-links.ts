import type { IStateDB } from "../state/state-db-interface.js";
import type { WikilinkEntry } from "../types/convert.js";
import {
  certainLinkTarget,
  linkNameKey,
  noteLinkPath,
  rankLinkTargets,
} from "../utils/link-target.js";
import { wikilinkTitleFromPath } from "../utils/wikilink-title.js";
import { sanitizeFileName } from "../utils/sanitize.js";

/**
 * 노트 링크를 Obsidian 이 여는 그 노트로 — push 는 링크를 페이지로, pull 은 페이지를 링크로(ADR-075).
 *
 * 상태 DB 는 Notion 에 있는 노트만 안다. 같은 이름의 노트가 이번 실행에서 생기면 링크의 대상이 달라지므로 올 노트를 함께
 * 본다 — 이번 push 가 만들 노트({@link expectNotes})가 링크의 대상이면 아직 없는 것으로 둔다(push 뒤 링크 패스가 다시
 * 보낸다). 이번 pull 이 받을 페이지와 이름이 겹치면({@link expectTitles}) 링크를 미뤄 둔다(pull 끝의 링크 패스가 푼다).
 *
 * @param folder 이 연결의 폴더(볼트 맨 위 기준) — 상태 DB 의 경로는 이 폴더 기준이고, 노트의 링크는 볼트 맨 위 기준이다.
 */
export class NoteLinks {
  /** 이름 → 이번 push 가 만들 노트(볼트 맨 위 기준). */
  private readonly coming = new Map<string, string[]>();
  /** 이번 pull 이 받으면 둘 이상이 되는 이름. */
  private readonly crowded = new Set<string>();
  private readonly prefix: string;

  constructor(
    private readonly stateDb: IStateDB,
    folder = "",
  ) {
    this.prefix = folder === "" ? "" : `${folder}/`;
  }

  /** 이번 push 가 만들 노트 — 끝나면 {@link settle}. */
  expectNotes(paths: readonly string[]): void {
    for (const path of paths) {
      const key = linkNameKey(path);
      this.coming.set(key, [...(this.coming.get(key) ?? []), this.prefix + path]);
    }
  }

  /** 이번 pull 이 새로 받을 페이지의 제목 — 링크 패스 전에 {@link settle}. */
  expectTitles(titles: readonly string[]): void {
    const seen = new Set<string>();
    for (const title of titles) {
      const key = linkNameKey(`${sanitizeFileName(title)}.md`);
      if (seen.has(key) || this.stateDb.notesNamed(key).length > 0) this.crowded.add(key);
      seen.add(key);
    }
  }

  settle(): void {
    this.coming.clear();
    this.crowded.clear();
  }

  /** 링크 글자(제목 · 별칭 꼬리를 뗀)가 가리키는 페이지. 아직 Notion 에 없는 노트를 가리키면 null. */
  resolve(link: string, sourcePath?: string): WikilinkEntry | null {
    const path = noteLinkPath(link);
    const key = linkNameKey(path);
    const known = new Map(
      this.stateDb.notesNamed(key).map((entry) => [this.prefix + entry.obsidianPath, entry]),
    );
    const paths = [...new Set([...known.keys(), ...(this.coming.get(key) ?? [])])];
    const source = sourcePath === undefined ? undefined : this.prefix + sourcePath;
    const [target] = rankLinkTargets(paths, path, source);
    if (target !== undefined) return known.get(target) ?? null;
    return this.stateDb.resolveWikilink(link);
  }

  /**
   * 노트로 가는 링크에 적을 글자 — 이름만 적어도 그 노트가 열리면 이름, 아니면 볼트 경로. 아직 정할 수 없으면 null.
   *
   * @param sourcePath 링크를 쓰는 노트. 자리를 아직 모르면 null.
   */
  linkTo(path: string, sourcePath: string | null): string | null {
    const name = wikilinkTitleFromPath(path);
    const key = linkNameKey(path);
    if (this.crowded.has(key)) return null;
    if (this.stateDb.notesNamed(key).length <= 1) return name;
    if (sourcePath === null) return null;
    const named = this.stateDb.notesNamed(key).map((entry) => this.prefix + entry.obsidianPath);
    const own = this.prefix + path;
    const opened = certainLinkTarget(named, noteLinkPath(name), this.prefix + sourcePath);
    if (opened === own) return name;
    return own.replace(/\.md$/i, "");
  }
}
