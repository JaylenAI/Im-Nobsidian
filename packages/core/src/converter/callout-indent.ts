/**
 * 인용/콜아웃 들여쓰기 클램프 SSOT — pull 이 구조적 들여쓰기를 "렌더 가능한 폭"으로
 * 눌러 두고, push 가 그 폭을 다시 탭 깊이로 되돌린다.
 *
 * 왜 필요한가: Notion 은 리스트·칼럼 안의 토글/콜아웃을 **탭 한 단계 들여쓴** 컨테이너
 * 태그로 내보낸다. 그대로 `> [!toggle]-` 로 바꾸면 줄머리가 탭(= 4칸)이 되는데, Obsidian 은
 * 들여쓰기 4칸 이상인 줄을 **들여쓰기 코드블록**으로 파싱한다. 그래서 콜아웃이 렌더되지
 * 않고 `>` 가 그대로 보이는 회색 상자로 죽는다(결함① — 실볼트 676건·65노트).
 *
 * "리스트 자식이면 상대 들여쓰기라 괜찮지 않나"는 성립하지 않는다. CommonMark(remark)는
 * `- 부모` 아래 4칸 인용을 유효한 blockquote 로 파싱하지만, 실볼트에서 깨진 콜아웃의
 * 부모를 전수 조사한 결과 **전부 리스트 자식**이었다(`Creai LLM.md` 24·251·563·679·761·
 * 843·928행 등). 즉 Obsidian 은 **절대 들여쓰기**로 판정한다. 안전한 폭은 3칸 이하뿐이다.
 *
 * 해법: 들여쓴 인용 런(run)의 선행 여백을 {@link CLAMPED_INDENT}(2칸)로 통일한다.
 * 2칸은 코드블록 임계(4칸) 아래이면서 리스트 자식 위치를 유지해 시각적 중첩도 남는다
 * (열 0 으로 내리면 렌더는 되지만 부모 리스트에서 떨어져 나온다).
 *
 * 깊이는 "2칸 = 한 단계"를 관례로 삼고 두 단계 이상일 때만 마커로 싣는다 —
 * 실볼트 콜아웃 머리줄 699개의 깊이 분포가 d1=691·d2=7·d3=1 이라 98.9% 가 마커 없이
 * 왕복한다({@link calloutIndentMarker} 주석 참조).
 */
import { MARKER_BRAND_RE, calloutIndentMarker } from "../constants/markers.js";
import { classifyContainerLines, indentContainerBody } from "./container-indent.js";
import { indentWidth, LIST_MARKER_SOURCE } from "../utils/md-regions.js";

/** 클램프된 인용 들여쓰기 — 코드블록 임계 미만이면서 리스트 자식 위치를 유지하는 폭. */
export const CLAMPED_INDENT = "  ";

/** Obsidian(CommonMark)이 들여쓰기 코드블록으로 오파싱하기 시작하는 폭. 탭 = 4칸. */
const CODE_INDENT_WIDTH = 4;

/** 들여쓴 인용 줄. 여기서 잡히는 여백이 곧 컨테이너의 구조적 들여쓰기다. */
const INDENTED_QUOTE_RE = /^([\t ]+)>/;

/** 콜아웃 머리줄 — 깊이 마커를 실을 수 있는 유일한 자리. */
const CALLOUT_HEAD_RE = /^> \[!\w+\][-+]?/;

/** push 가 제목에서 떼어내는 깊이 마커. */
const CALLOUT_INDENT_MARKER_RE = new RegExp(`\\s*%%${MARKER_BRAND_RE}:callout-indent:(\\d+)%%`);

// ─── Pull: 구조적 들여쓰기 → 클램프된 폭 ───

/**
 * 들여쓴 인용/콜아웃 런의 선행 여백을 {@link CLAMPED_INDENT} 로 클램프한다.
 *
 * pull 파이프라인의 **마지막**에 놓는다 — 앞선 변환기(`convertContainers`,
 * `ensureCalloutContinuity`, `separateAdjacentCallouts`)는 모두 탭 기준 들여쓰기를 전제로
 * 하므로, 클램프를 먼저 걸면 그쪽 경계 판정이 어긋난다.
 *
 * 펜스 코드블록 **안**은 건드리지 않는다. 코드 리터럴로 적어 둔 `    > …` 를 바꾸면
 * 사용자가 쓴 예제가 훼손된다.
 */
export function clampCalloutIndent(content: string): string {
  const lines = content.split("\n");
  const kinds = classifyContainerLines(lines);
  const out: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const indent = kinds[i] === "prose" ? (INDENTED_QUOTE_RE.exec(lines[i]!)?.[1] ?? null) : null;
    if (indent === null || indentWidth(indent) < CODE_INDENT_WIDTH) {
      out.push(lines[i]!);
      continue;
    }

    // 런 = 같은 선행 여백으로 시작하는 연속 인용 줄. 컨테이너 변환(`reindentLines`)이
    // 한 컨테이너의 모든 줄에 같은 들여쓰기를 균일하게 입히므로 이 경계가 곧 컨테이너
    // 경계다. 여백이 다른 줄에서 끊어야 이웃 컨테이너를 제 것으로 삼키지 않는다.
    let end = i;
    while (
      end + 1 < lines.length &&
      kinds[end + 1] === "prose" &&
      lines[end + 1]!.startsWith(`${indent}>`)
    ) {
      end++;
    }

    const depth = Math.floor(indentWidth(indent) / CODE_INDENT_WIDTH);
    // 목록 안이면 깊이만큼 들인다 — Obsidian 은 두 칸으로 누른 줄을 바깥 항목 아래에 그린다(1.12.4 실측, P30).
    if (depth > 1 && inListOnly(lines, kinds, i)) {
      const lead = " ".repeat(CODE_INDENT_WIDTH * depth);
      for (let j = i; j <= end; j++) out.push(lead + lines[j]!.slice(indent.length));
      i = end;
      continue;
    }
    const head = lines[i]!.slice(indent.length);
    // 깊이 마커는 콜아웃 머리줄에만 싣는다. 평범한 인용 줄에 붙이면 본문 텍스트를
    // 오염시키고, push 에 그 마커를 떼어 낼 전용 변환기도 없다(실볼트 해당 5줄 —
    // 깊이가 1 로 degrade 되지만 렌더는 정상화된다).
    const marked =
      depth > 1 && CALLOUT_HEAD_RE.test(head) ? `${head} ${calloutIndentMarker(depth)}` : head;

    out.push(CLAMPED_INDENT + marked);
    for (let j = i + 1; j <= end; j++) out.push(CLAMPED_INDENT + lines[j]!.slice(indent.length));
    i = end;
  }

  return out.join("\n");
}

/** 이 줄을 품은 줄이 맨 바깥까지 모두 목록 항목인가 — 들여쓰기가 더 얕은 앞 줄을 차례로 거슬러 본다. */
function inListOnly(lines: readonly string[], kinds: readonly string[], at: number): boolean {
  let width = indentWidth(LEAD_RE.exec(lines[at]!)![0]);
  for (let i = at - 1; i >= 0 && width > 0; i--) {
    if (kinds[i] === "code" || lines[i]!.trim() === "") continue;
    const own = indentWidth(LEAD_RE.exec(lines[i]!)![0]);
    if (own >= width) continue;
    if (!LIST_ITEM_RE.test(lines[i]!)) return false;
    width = own;
  }
  return width === 0;
}

const LEAD_RE = /^[\t ]*/;
const LIST_ITEM_RE = new RegExp(String.raw`^[\t ]*${LIST_MARKER_SOURCE}(?:[\t ]|$)`);

/**
 * 콜아웃 **본문** 줄의 구조 들여쓰기도 같은 임계 아래로 누른다.
 *
 * 머리줄만 클램프하면 본문이 남는다: Notion 은 문단의 자식 블록(이미지·설명문 등)을 탭
 * 한 단계 더 들여쓰므로, dedent 로 공통 폭을 벗겨도 **상대 들여쓰기 탭이 그대로 살아**
 * `> \t![](…)` 형태가 된다. 인용 안에서 탭은 4칸이라 Obsidian 이 들여쓰기 코드블록으로
 * 파싱하고, 그 결과 이미지·본문이 콜아웃 안에서 회색 코드 상자로 죽는다(실측 15건·6노트).
 *
 * 리스트 줄은 **제외**한다. 리스트는 상대 들여쓰기가 곧 중첩 깊이이고, CommonMark 가
 * 부모 항목의 content indent 기준으로 판정하므로 탭이어도 코드가 되지 않는다(실측 1,721건
 * 전부 정상 렌더). 여기서 눌러 버리면 멀쩡한 중첩 리스트가 평평해진다. 깊은 항목의 자식(탭 둘 이상)도 두고 —
 * 누르면 바깥 항목의 자식이 된다(P30) — 목록 밖의 깊은 줄만 누른다.
 */
const BODY_INDENT_RE = new RegExp(String.raw`^\t+(?![ \t]*${LIST_MARKER_SOURCE}(?:\s|$))`);

/** 본문 줄 하나의 선행 탭을 클램프 폭으로 누른다({@link BODY_INDENT_RE} 주석 참조). */
export function clampBodyIndent(line: string): string {
  return line.replace(BODY_INDENT_RE, CLAMPED_INDENT);
}

/** 줄머리의 인용 런(`> > `)만 뽑아낸다 — 빈 줄에 이웃의 중첩 깊이를 물려줄 때 쓴다. */
const QUOTE_RUN_RE = /^(?:>[\t ]?)*/;

/**
 * 빈 줄이 물려받을 인용 런 — 앞뒤 비어 있지 않은 이웃 중 **더 얕은** 쪽.
 *
 * 깊이가 다르면(안쪽 컨테이너가 끝나는 자리) 얕은 쪽이 맞고, 같으면 어느 쪽이든 같다.
 * 깊은 쪽을 고르면 이미 닫힌 컨테이너를 빈 줄이 되살려 다음 블록을 빨아들인다.
 */
function inheritedQuoteRun(lines: string[], i: number): string {
  const runOf = (step: -1 | 1): string | null => {
    for (let j = i + step; j >= 0 && j < lines.length; j += step) {
      if (lines[j]!.trim() === "") continue;
      return (QUOTE_RUN_RE.exec(lines[j]!)?.[0] ?? "").trimEnd();
    }
    return null;
  };
  const runs = [runOf(-1), runOf(1)].filter((r): r is string => r !== null);
  return runs.length === 0 ? "" : runs.reduce((a, b) => (a.length <= b.length ? a : b));
}

/**
 * 컨테이너 본문을 인용(`> `)으로 감싼다 — pull 의 토글/콜아웃 공통 진입점.
 *
 * 펜스·코드·표 내부는 건드리지 않는다. 그쪽 들여쓰기는 {@link classifyContainerLines}
 * 가 정의하는 NFM 비대칭 구조라 폭을 바꾸면 왕복이 깨진다.
 *
 * 빈 줄은 **이웃의 인용 깊이를 물려받는다**. 무조건 `>` 하나로 내면 중첩 컨테이너의
 * 빈 줄이 바깥 래핑에서 깊이를 잃어(이웃은 `> >` 인데 혼자 `>`) 그 지점에서 컨테이너
 * 런이 끊긴다. 그러면 안쪽 블록이 두 조각으로 갈라져 컬럼 마커의 시작·끝이 서로 다른
 * 콜아웃 본문에 떨어지고, push 가 레이아웃을 재조립하지 못한다(실측 41건·7노트).
 */
export function quoteCalloutBody(body: string): string {
  const lines = body.split("\n");
  const kinds = classifyContainerLines(lines);
  return lines
    .map((line, i) => {
      if (!line.trim()) {
        const run = inheritedQuoteRun(lines, i);
        return run ? `> ${run}` : ">";
      }
      const deep = line.startsWith("\t\t") && inListOnly(lines, kinds, i);
      return `> ${kinds[i] === "prose" && !deep ? clampBodyIndent(line) : line}`;
    })
    .join("\n");
}

// ─── Push: 클램프된 폭 → 구조적 들여쓰기 ───

/** 클램프 폭으로 눌러 둔 본문 들여쓰기를 탭으로 되돌린다 — {@link quoteCalloutBody} 의 역함수. */
const RESTORE_BODY_INDENT_RE = new RegExp(`^${CLAMPED_INDENT}`);

export function restoreBodyIndent(body: string): string {
  const lines = body.split("\n");
  const kinds = classifyContainerLines(lines);
  return lines
    .map((line, i) => (kinds[i] === "prose" ? line.replace(RESTORE_BODY_INDENT_RE, "\t") : line))
    .join("\n");
}

/**
 * 콜아웃 머리줄의 들여쓰기와 제목에서 원래 깊이를 읽어 낸다.
 *
 * 마커가 있으면 그 값이 정답이고, 없으면 "여백이 있다 = 한 단계"라는 pull 의 관례를
 * 그대로 되짚는다. 열 0 이면 깊이 0 — 컨테이너 태그도 열 0 에 남는다.
 *
 * 네 칸 넘게 들인 머리는 목록의 깊은 항목 아래다 — 들여쓰기를 그대로 쓴다(`literal`). Notion 은 앞 줄보다 깊은지만 본다.
 */
export function readCalloutIndentDepth(
  indent: string,
  title: string,
): { depth: number; title: string; literal?: string } {
  const match = CALLOUT_INDENT_MARKER_RE.exec(title);
  if (match) {
    return { depth: Number(match[1]), title: title.replace(CALLOUT_INDENT_MARKER_RE, "") };
  }
  if (indentWidth(indent) >= CODE_INDENT_WIDTH) return { depth: 1, title, literal: indent };
  return { depth: indent === "" ? 0 : 1, title };
}

/**
 * 클램프된 깊이를 NFM 구조 들여쓰기(탭)로 되돌린다.
 *
 * `reindentLines` 가 아니라 {@link indentContainerBody} 를 쓰는 이유: 코드블록·테이블
 * **내부**는 NFM 이 열 0 에 두는 비대칭 구조라 탭을 붙이면 안 된다. 붙이면 pull 이 그
 * 탭을 제 것으로 알고 벗기지 않아 왕복마다 한 겹씩 쌓이는 래칫이 된다.
 */
export function applyCalloutIndent(block: string, depth: number, unit = "\t"): string {
  return depth > 0 ? indentContainerBody(block, unit.repeat(depth)) : block;
}

/** 칸으로 들인 한 단계 — Notion 은 칸 4개를 탭 하나와 같은 깊이로 읽는다. */
const SPACE_LEVEL = "    ";

/**
 * 깊이 마커로 되살린 컨테이너를 무엇으로 들일지 — 바로 위 글 줄이 칸으로 들여 있으면 칸이다.
 *
 * 실측(2026-10-23): Notion 은 칸으로 들인 목록 항목 아래에 탭으로 들인 컨테이너를 한 단계 얕게 받는다
 * (`    - [ ] 할` 아래 `\t\t<callout>` → 항목의 형제). 칸으로만 들이면(`        <callout>`) 항목의 자식이 된다.
 * 받은 볼트의 목록은 칸으로 들여 있어 깊이 2 이상 콜아웃 · 토글이 모두 한 단계씩 올라갔다(실데이터 E2E 7개).
 * 깊이 1 은 마커 없이 왕복하던 그대로 탭이다.
 */
export function containerDepthUnit(depth: number, aboveLine: string | undefined): string {
  if (depth < 2) return "\t";
  return /^[\t ]* (?=\S)/.test(aboveLine ?? "") ? SPACE_LEVEL : "\t";
}

/** 글 끝에서 거슬러 올라간 첫 비지 않은 줄. */
export function lastTextLine(lines: readonly string[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.trim() !== "") return lines[i];
  return undefined;
}
