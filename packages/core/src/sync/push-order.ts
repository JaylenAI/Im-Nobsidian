import { markdownNoteTargets } from "../converter/markdown-links.js";
import type { LocalChange } from "../types/sync.js";
import { linkNameKey, noteLinkPath, rankLinkTargets } from "../utils/link-target.js";

/**
 * 새 노트를 «가리키는 대상부터» 만드는 차례(0.23).
 *
 * push 는 `[[대상]]` 을 그때 Notion 에 있는 페이지로만 멘션으로 바꾼다. 같은 push 에서 아직 만들지 않은 노트로
 * 가는 링크는 글 링크로 올라가고, 모두 올린 뒤 그 노트를 한 번 더 보낸다(N8, `push-link-pass`). 한 번 더 보내는 데
 * 노트마다 요청 3번(원격 확인 · 본문 교체 · 수정 시각)이 든다 — 서로 이어진 새 노트 150개를 처음 올릴 때 요청 576번
 * 중 408번이 그것이었다(2026-12-04 실측, 창 한도에 묶여 195초).
 *
 * 그래서 새 노트끼리는 링크가 가리키는 노트를 먼저 만들고, 가리키는 노트는 대상이 끝나기를 기다린다. 서로 가리키는
 * 고리는 한쪽을 끊는다 — 그 링크는 예전처럼 한 번 더 보내서 멘션이 된다. 여기의 이름 맞추기는 차례를 정할 뿐이다:
 * 어긋나도 결과는 같고 요청만 는다. 멘션으로 바꾸는 판정은 여전히 상태 DB 의 위키링크 표가 한다.
 */
export interface LinkOrder<T> {
  /** 새 노트끼리만 차례를 바꾼다 — 다른 변경은 제자리에 둔다. */
  readonly ordered: T[];
  /** 이 노트를 만들기 전에 끝나기를 기다릴 새 노트 경로 — 차례에서 앞선 것만(고리는 끊었다). */
  readonly waitsFor: ReadonlyMap<string, readonly string[]>;
}

const WIKILINK = /\[\[([^\]\n]+?)\]\]/g;

/** 노트 본문의 `[[…]]` · `![[…]]` · `[글](노트.md)` 가 가리키는 이름 — 별칭 · 제목 · 블록 꼬리를 뗀다. */
export function wikilinkTargetsIn(markdown: string): string[] {
  const out: string[] = [];
  const wikilinks = [...markdown.matchAll(WIKILINK)].map((match) => match[1]!);
  for (const text of [...wikilinks, ...markdownNoteTargets(markdown)]) {
    const target = text.split("|")[0]!.split("#")[0]!.trim();
    if (target !== "") out.push(target);
  }
  return out;
}

export function orderByLinkTargets<T extends Pick<LocalChange, "path" | "type">>(
  changes: readonly T[],
  contentOf: ReadonlyMap<string, string>,
): LinkOrder<T> {
  const created = changes.filter((c) => c.type === "created" && /\.md$/i.test(c.path));
  if (created.length < 2) return { ordered: [...changes], waitsFor: new Map() };

  // 이름 → 새 노트. 같은 이름이 여럿이면 Obsidian 이 여는 노트를 고른다.
  const byName = new Map<string, string[]>();
  for (const { path } of created) {
    const key = linkNameKey(path);
    byName.set(key, [...(byName.get(key) ?? []), path]);
  }
  const deps = new Map<string, string[]>();
  for (const { path } of created) {
    const targets = new Set<string>();
    for (const text of wikilinkTargetsIn(contentOf.get(path) ?? "")) {
      const link = noteLinkPath(text);
      const [hit] = rankLinkTargets(byName.get(linkNameKey(link)) ?? [], link, path);
      if (hit !== undefined && hit !== path) targets.add(hit);
    }
    deps.set(path, [...targets]);
  }

  // 깊이 우선 후위 순회 — 대상이 먼저 나온다. 돌아오는 간선(고리)은 건너뛴다.
  const state = new Map<string, "visiting" | "done">();
  const post: string[] = [];
  const visit = (start: string): void => {
    const stack: Array<{ path: string; next: number }> = [{ path: start, next: 0 }];
    state.set(start, "visiting");
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const targets = deps.get(top.path)!;
      if (top.next < targets.length) {
        const target = targets[top.next++]!;
        if (!state.has(target)) {
          state.set(target, "visiting");
          stack.push({ path: target, next: 0 });
        }
        continue;
      }
      state.set(top.path, "done");
      post.push(top.path);
      stack.pop();
    }
  };
  for (const { path } of created) if (!state.has(path)) visit(path);

  const position = new Map(post.map((path, i) => [path, i]));
  const waitsFor = new Map<string, string[]>();
  for (const path of post) {
    const earlier = deps.get(path)!.filter((t) => position.get(t)! < position.get(path)!);
    if (earlier.length > 0) waitsFor.set(path, earlier);
  }

  // 새 노트가 있던 자리에 새 차례로 채운다 — 다른 변경의 자리는 그대로다.
  const byChangePath = new Map(created.map((c) => [c.path, c]));
  const queue = post.map((path) => byChangePath.get(path)!);
  let next = 0;
  const ordered = changes.map((c) => (byChangePath.has(c.path) ? queue[next++]! : c));
  return { ordered, waitsFor };
}
