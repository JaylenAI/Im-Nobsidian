/**
 * push 가 Obsidian 콜아웃 · 토글을 NFM 컨테이너(`<callout>` · `<details>`)로 바꾸는 머리 줄 — SSOT.
 *
 * 변환기(enhanced-md-converter 의 convertObsidianCallouts · convertTogglesToHtml)와 임베드
 * 자리표시자(pre-processors/embed)가 같은 규칙을 봐야 한다. 변환기가 컨테이너로 보지 않는 머리(접기 표시가
 * 없는 `[!toggle]`)는 일반 인용으로 Notion 에 간다.
 *
 * 인용 안의 머리는 바깥 인용 접두(`> `)를 한 겹씩 뗀 줄로 묻는다 — 변환기도 그렇게 벗기며 안쪽
 * 머리를 찾는다.
 */

/**
 * 콜아웃 머리 줄 — 들여쓰기 · `> [!종류]` · 접기 표시 · 제목. 종류는 `]` 앞까지 — Obsidian 은
 * `>[!note]` · `> [!my-type]` · `> [!info|넓게]` 도 콜아웃으로 그린다(1.12.4 실측). 목록 안에서는 네 칸 넘게도 들인다(깊은
 * 항목의 자식 — Obsidian 1.12.4 실측). 목록 밖에서 네 칸 들인 줄은 코드라 `foldQuotes` 가 `>` 를 가려 둔다.
 */
export const CALLOUT_HEAD_LINE_RE = /^([ \t]*)> {0,4}\[!([^\][\n]+)\]([-+])?[ \t]*(.*)$/;

/** 토글 머리 — 들여쓰기 · 소문자 `[!toggle]-`. 본문까지 잡는 정규식이 뒤를 잇도록 원문으로 둔다. */
export const TOGGLE_HEAD_SOURCE = String.raw`^([ \t]*)> \[!toggle\]-`;

const TOGGLE_HEAD_RE = new RegExp(TOGGLE_HEAD_SOURCE);

/** 머리 꼴이 콜아웃이어도 콜아웃으로 바꾸지 않는 종류 — 토글(`[!toggle]-` 만 토글이다) · 탭. */
const NOT_CALLOUT_KINDS: ReadonlySet<string> = new Set(["toggle", "tab"]);

/** 머리의 종류 — 소문자로, `|` 뒤의 꾸밈(`[!info|넓게]`)은 뺀다. */
export function calloutKindOf(source: string | undefined): string | undefined {
  return source?.split("|")[0]!.trim().toLowerCase();
}

export type PushContainerKind = "callout" | "toggle";

/** push 가 이 줄을 컨테이너 머리로 바꾸는가 — 바꾸지 않으면 null. */
export function pushContainerKind(line: string): PushContainerKind | null {
  if (TOGGLE_HEAD_RE.test(line)) return "toggle";
  const kind = calloutKindOf(CALLOUT_HEAD_LINE_RE.exec(line)?.[2]);
  return kind === undefined || NOT_CALLOUT_KINDS.has(kind) ? null : "callout";
}
