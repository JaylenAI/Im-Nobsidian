import type { WikilinkEntry } from "../types/convert.js";
import { linkNameKey, noteLinkPath, rankLinkTargets } from "../utils/link-target.js";

/**
 * 파일 이름 → 그 이름의 노트들. 링크마다 표를 훑지 않게 기억에 둔다 — CLI 의 better-sqlite3 와 플러그인의 sql.js 가
 * 같은 것을 쓴다. 이름이 같은 노트가 여럿이면 Obsidian 이 여는 노트를 고른다({@link rankLinkTargets}). 예전에는 표에서
 * 먼저 나온 행을 골라, Obsidian 에서 여는 노트와 Notion 에서 여는 페이지가 달랐다(실볼트 링크 329개).
 */
export class NoteLinkIndex {
  private byName: Map<string, Map<string, WikilinkEntry>> | null = null;

  constructor(private readonly all: () => readonly WikilinkEntry[]) {}

  /** 이름({@link linkNameKey})이 같은 노트들. */
  named(key: string): readonly WikilinkEntry[] {
    return [...(this.entries().get(key)?.values() ?? [])];
  }

  /** 링크 글자가 가리키는 노트 — 링크를 쓴 노트를 모를 때. */
  find(link: string): WikilinkEntry | null {
    const path = noteLinkPath(link);
    const named = this.entries().get(linkNameKey(path));
    if (!named) return null;
    const [target] = rankLinkTargets([...named.keys()], path);
    return target === undefined ? null : named.get(target)!;
  }

  put(entry: WikilinkEntry): void {
    if (this.byName) add(this.byName, entry);
  }

  drop(path: string): void {
    this.byName?.get(linkNameKey(path))?.delete(path);
  }

  /** 되돌린 트랜잭션 뒤 — 다음에 쓸 때 표에서 다시 읽는다. */
  reset(): void {
    this.byName = null;
  }

  private entries(): Map<string, Map<string, WikilinkEntry>> {
    if (this.byName) return this.byName;
    const byName = new Map<string, Map<string, WikilinkEntry>>();
    for (const entry of this.all()) add(byName, entry);
    this.byName = byName;
    return byName;
  }
}

function add(byName: Map<string, Map<string, WikilinkEntry>>, entry: WikilinkEntry): void {
  const key = linkNameKey(entry.obsidianPath);
  const named = byName.get(key);
  if (named) named.set(entry.obsidianPath, entry);
  else byName.set(key, new Map([[entry.obsidianPath, entry]]));
}
