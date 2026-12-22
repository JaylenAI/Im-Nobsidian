import { opensAsFrontmatter } from "../../utils/frontmatter.js";
import type { Processor, ProcessorInput, ProcessorOutput } from "../../types/convert.js";
import { MARKER_BRAND } from "../../constants/markers.js";
import { CLAMPED_INDENT } from "../callout-indent.js";
import { continuesListParagraph } from "../lazy-continuation.js";
import {
  closesCodeFence,
  type CodeFenceOpening,
  FOOTNOTE_DEF_RE,
  indentWidth,
  MATH_FENCE_RE,
  openCodeFence,
} from "../../utils/md-regions.js";
import { LIST_MARKER_SOURCE } from "../../utils/md-regions.js";

/**
 * 블록 간격 정규화(D1) — Notion markdown export 는 블록 사이 빈 줄이 없는 압축형이라
 * 그대로 저장하면 (1) 인접 문단이 CommonMark lazy continuation 으로 한 문단으로 병합되고
 * (2) 인접 콜아웃이 하나의 콜아웃으로 합쳐진다. 재push 시 실제 병합이 일어나는
 * ping-pong 손상이므로 표준 마크다운 간격(블록 사이 빈 줄 1개)으로 되살린다.
 *
 * 묶음 유지(내부 빈 줄 없음): 리스트 연속(중첩·들여쓴 하위 내용 · 자식 코드블록 포함), 인용 연속
 * (단 `> [!type]` 콜아웃 시작은 새 블록), 표 행 연속, 각주 정의(`[^n]:`) 연속,
 * 펜스(``` ~~~ $$) 내부, 브랜드 보존 마커 줄(직전 블록에 부착 — 앵커 인접성 유지).
 *
 * 문단 · 인용의 자식: Notion 은 문단 · 인용(콜아웃 아님)도 자식 블록을 가지며 탭 한 단계 들여써
 * 내보낸다. 목록 자식처럼 4칸으로 펴면 Obsidian 은 빈 줄 뒤 4칸 줄을 들여쓴 코드블록으로 그린다
 * (실볼트 파일 그대로 인용 바로 뒤만 154곳 · 19노트). 자식 묶음은 한 단계 떼어 같은 규칙으로
 * 간격을 맞춘 뒤 2칸(`CLAMPED_INDENT`)으로 다시 들여쓴다 — 코드블록 임계 아래라 문단 · 목록으로
 * 그려지고, Notion 은 빈 줄 뒤 2칸 들여쓴 줄을 앞 블록의 자식으로 읽는다(2026-10-04 실측).
 * 목록 · 각주 정의의 자식은 품은 줄 안에 들여쓸 자리가 있어 그대로 두고, 콜아웃 · 토글의 자식은
 * `>` 안에 온다.
 * 한계: 목록이 아닌 손자(문단 아래 문단 아래 문단)는 2칸 위에 2칸을 더 얹어 4칸이 되므로 여전히
 * 코드블록으로 보인다 — 실볼트에는 없다.
 *
 * 들여쓰기 정규화(D4): export 는 리스트 중첩에 탭을 쓴다. Obsidian/작성 관행의
 * 4-space 로 통일한다(펜스 내부 제외). 리스트 자식 코드블록은 변환기가 코드 줄까지 펜스
 * 깊이로 맞춰 둔 구조 탭(`alignNestedCodeBodies`)만 같은 폭으로 편다 — 리스트 줄은 4칸, 펜스는
 * 탭이면 Notion 이 코드를 다른 항목에 붙인다(실측). 코드 속 탭은 코드라 그대로 둔다. 리스트 자식
 * 수식(`$$`)도 같다 — Notion 은 `$$` · 식 줄 모두 탭으로 내보낸다(실측).
 *
 * 압축형 감지: 1차 신호는 `metadata.notionExportCompact` — orchestrator 가 **원시**
 * export(enhanced 변환 전)에서 `isCompactExport` 로 판정해 전달한다. 원시 export 는
 * 펜스 밖 빈 줄이 0 개지만(실측: v2 torture 89줄·f14 239줄), enhanced 변환이 빈 줄을
 * 끼우므로(인접 콜아웃 분리 등. 빈 블록 `<empty-block/>` 도 예전엔 빈 줄이 됐다) 파이프라인
 * 도착 시점의 내용만으로는 압축형을 오판한다(f14 실측: 빈 줄 6개로 스킵).
 * 플래그 미지정(오프라인 왕복, 테스트, blocks-API 폴백) 시에만 내용 기반 휴리스틱
 * — 펜스 밖 빈 줄이 하나라도 있으면 저작형으로 보고 무동작 — 으로 폴백한다.
 * 저작형 문서의 hard-wrap 문단·마커 주변 간격을 재그룹핑으로 파손하지 않기 위함.
 *
 * 문단 안의 줄바꿈(shift+enter)은 export 가 `<br>` 로 내보내 한 줄로 온다 — 문단 경계와 섞이지 않는다
 * (2026-10-23 실측). 압축형 판정에서 공백만 든 줄은 빈 줄이 아니다 — 공백뿐인 문단이다.
 *
 * 탭 블록(`<tabs>` … `</tabs>`)은 변환기가 원시 NFM 그대로 내려보낸다. 안을 문단으로 보고 빈 줄을
 * 끼우고 탭을 칸으로 펴면 Obsidian 이 탭 안 글을 들여쓴 코드블록으로 그리고, 그 노트를 고쳐 push
 * 하면 Notion 이 탭 구조를 읽지 못한다(실볼트 사본 E2E 6노트). 여는 줄부터 닫는 줄까지 한 블록으로
 * 손대지 않고 둔다 — 빈 줄이 없으니 Obsidian 은 HTML 블록 하나로 읽는다.
 *
 * pull 전용, order 110 — PreserveMarkerInjector(100)가 앵커 기준으로 삽입을 끝낸
 * 뒤에 간격만 손대야 앵커 오프셋 계산과 충돌하지 않는다.
 */
export class BlockSpacer implements Processor {
  readonly name = "BlockSpacer";
  readonly order = 110;

  process(input: ProcessorInput): ProcessorOutput {
    if (input.context.direction !== "pull") {
      return { content: input.content, metadata: input.metadata };
    }
    const spaced = respace(input.content, input.metadata.notionExportCompact);
    // 맨 앞 빈 줄은 본문의 구분선이 속성을 여는 줄로 읽히지 않게 하는 것이다(`FrontmatterGenerator`) — 남긴다.
    const guarded = opensAsFrontmatter(spaced) && !opensAsFrontmatter(input.content);
    return { content: guarded ? `\n${spaced}` : spaced, metadata: input.metadata };
  }
}

type BlockKind = "list" | "quote" | "table" | "footnote" | "fence" | "math" | "other";

/**
 * 목록 항목 줄. 표 다음이 줄 끝이어도 항목이다 — Notion 은 빈 글머리표를 `-` 한 글자로 내보낸다(2026-10-23 실측).
 * 공백을 요구하면 빈 항목이 문단으로 보여 그 자식과의 사이에 빈 줄이 들어가고, 자식이 항목 밖 문단이 됐다.
 */
const LIST_ITEM_RE = new RegExp(String.raw`^[ \t]*${LIST_MARKER_SOURCE}(?:\s|$)`);
const QUOTE_RE = /^[ \t]*>/;
const CALLOUT_START_RE = /^[ \t]*>\s*\[![^\][]*\]/;
const TABLE_ROW_RE = /^[ \t]*\|/;
const BRAND_MARKER_LINE_RE = new RegExp(`^[ \\t]*%%\\s*${MARKER_BRAND}:`);
const TABS_OPEN_RE = /^[ \t]*<tabs>\s*$/;
const TABS_CLOSE_RE = /^[ \t]*<\/tabs>\s*$/;

/**
 * 리스트 항목 아래 들여쓴 연속 내용(자식 문단 등)인지 — 리스트 블록에 묶는다. 두 단계 이상 깊은 자식은
 * 탭이 여럿이다 — 탭 하나만 받으면 그 줄이 목록에서 떨어져 앞뒤에 빈 줄이 들어가고 탭이 남았다(N9).
 */
const INDENTED_CONTINUATION_RE = /^(?:\t+| {2,})\S/;

/** 들여쓴 줄 — 리스트 자식 코드블록의 펜스는 깊이에 따라 탭이 여럿이다. */
const INDENTED_RE = /^(?:\t| {2})/;

/**
 * 앞 블록의 자식 줄 — Notion 이 탭 한 단계 들여써 내보낸 줄, 또는 변환기가 이미 2칸으로 눌러 둔
 * 콜아웃 · 토글 줄(`callout-indent`).
 */
const CHILD_LINE_RE = new RegExp(`^(?:\\t|${CLAMPED_INDENT}>)`);

interface Block {
  kind: BlockKind;
  lines: string[];
}

export function respace(content: string, sourceCompact?: boolean): string {
  // 원시 export 가 간격 있는 문서였다면(blocks-API 폴백 등) 무동작
  if (sourceCompact === false) return content;

  const lines = content.split("\n");

  // 선두 프론트매터는 원형 보존
  const head: string[] = [];
  let start = 0;
  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i]!.trim() === "---") {
        for (let j = 0; j <= i; j++) head.push(lines[j]!);
        start = i + 1;
        break;
      }
    }
  }

  // 압축형 감지 휴리스틱(플래그 미지정 시 폴백) — 간격이 이미 있는 문서는 손대지 않는다.
  // sourceCompact === true 면 orchestrator 가 원시 export 로 이미 판정했으므로 건너뛴다
  // (enhanced 변환이 끼운 빈 줄이 휴리스틱을 오판시키는 것을 차단, D1).
  // 글 앞의 빈 줄은 간격이 아니다(`FrontmatterGenerator` 가 구분선 앞에 둔다).
  const firstText = lines.findIndex((line, i) => i >= start && !isBlankLine(line));
  if (sourceCompact === undefined && hasBlankOutsideFences(lines, firstText)) return content;

  const body = spaceBlocks(lines.slice(start));
  const tail = content.endsWith("\n") ? "\n" : "";
  if (head.length === 0) return body + tail;
  return `${head.join("\n")}\n\n${body}${tail}`;
}

/**
 * 블록을 묶고 블록 사이에 빈 줄 하나를 둔다. 문단 · 인용의 자식 묶음은 한 단계 떼어 다시 부른다.
 *
 * @param keepIndent 콜아웃 본문 — 들여쓴 줄은 앞 블록에 그대로 붙이고 탭을 펴지 않는다. 콜아웃 안 목록의 탭은
 *   push 가 항목의 자식 깊이로 읽는 구조다(M3).
 */
export function spaceBlocks(lines: readonly string[], keepIndent = false): string {
  const blocks: Block[] = [];
  // 열린 펜스 — 코드면 여는 펜스, 수식이면 "math". 코드 안의 ```bash · 짧은 펜스 줄에서 닫으면
  // 그 뒤 코드를 문단으로 보고 빈 줄을 끼운다(S-25). 닫는 줄은 Obsidian 이 읽는 대로 가린다.
  let fence: CodeFenceOpening | "math" | null = null;
  // 리스트 자식 코드블록의 구조 탭 — 펜스 · 코드 줄머리에서 이만큼을 4칸씩으로 편다(D4).
  let fenceLead = "";
  // 압축 export 의 빈 줄은 변환기가 끼운 블록 경계다(인접 콜아웃 분리 등). 다음 줄이 같은
  // 종류라도 직전 블록에 붙이지 않는다(리스트/인용 재병합 방지). 빈 블록은 `<br>` 줄로 와서
  // 그 자체가 블록이다(`converter/empty-block.ts`).
  let boundary = false;

  const push = (kind: BlockKind, line: string) => {
    blocks.push({ kind, lines: [line] });
  };
  const appendToLast = (line: string) => {
    blocks[blocks.length - 1]!.lines.push(line);
  };
  const last = () => blocks[blocks.length - 1];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;

    if (fence !== null) {
      appendToLast(keepIndent ? raw : expandLead(raw, fenceLead));
      const closed = fence === "math" ? MATH_FENCE_RE.test(raw) : closesCodeFence(raw, fence);
      if (closed) {
        fence = null;
        fenceLead = "";
      }
      continue;
    }

    if (raw.trim() === "") {
      boundary = true; // 경계 신호만 남기고 간격은 재계산한다
      continue;
    }
    const atBoundary = boundary;
    boundary = false;

    if (keepIndent && /^[ \t]/.test(raw) && blocks.length > 0 && !atBoundary) {
      const opening = openCodeFence(raw);
      if (opening) fence = opening;
      else if (MATH_FENCE_RE.test(raw)) fence = "math";
      appendToLast(raw);
      continue;
    }

    if (CHILD_LINE_RE.test(raw) && takesChildren(last())) {
      const end = childrenEnd(lines, i);
      const children = spaceBlocks(dedentChildren(lines.slice(i, end))).split("\n");
      blocks.push({ kind: "other", lines: indentChildren(children) });
      i = end - 1;
      continue;
    }

    const tabsEnd = TABS_OPEN_RE.test(raw) ? tabsRegionEnd(lines, i) : -1;
    if (tabsEnd !== -1) {
      const region = lines.slice(i, tabsEnd + 1);
      if (last()?.kind === "list" && INDENTED_RE.test(raw)) region.forEach(appendToLast);
      else blocks.push({ kind: "other", lines: region });
      i = tabsEnd;
      continue;
    }

    const opening = openCodeFence(raw);
    if (opening) {
      // 리스트 항목의 자식 코드블록은 항목에 붙인다(S-24) — 들여쓴 자식 문단과 같다. 따로 떼면
      // 앞뒤에 빈 줄이 들어가 목록 전체가 느슨한 목록(항목마다 문단 간격)이 된다.
      const inList = last()?.kind === "list" && INDENTED_RE.test(raw);
      fenceLead = inList ? alignedLead(lines, i, (line) => closesCodeFence(line, opening)) : "";
      if (inList) appendToLast(expandLead(raw, fenceLead));
      else push("fence", raw);
      fence = opening;
      continue;
    }
    if (MATH_FENCE_RE.test(raw)) {
      // 리스트 항목의 자식 수식도 항목에 붙인다 — 자식 코드블록과 같다.
      const inList = last()?.kind === "list" && INDENTED_RE.test(raw);
      fenceLead = inList ? alignedLead(lines, i, (line) => MATH_FENCE_RE.test(line)) : "";
      if (inList) appendToLast(expandLead(raw, fenceLead));
      else push("math", raw);
      fence = "math";
      continue;
    }

    // 리스트 들여쓰기 탭 → 4-space (펜스 밖 리스트/연속 줄만).
    //
    // 인용/콜아웃 줄은 **제외**한다. 여기서 탭을 4칸으로 펼치면 그 순간 Obsidian 이
    // 들여쓰기 코드블록으로 오파싱해 콜아웃이 통째로 죽는다(결함① — `\t> [!toggle]-` 이
    // `    > [!toggle]-` 가 되던 실제 생산 지점). 변환기(callout-indent)가 이미 안전 폭으로
    // 클램프해 내려보내지만, 변환기를 거치지 않은 입력(플러그인 경로·기존 볼트 문서)도
    // 여기서 같은 폭으로 눌러 준다.
    const line = QUOTE_RE.test(raw)
      ? raw.replace(/^\t+/, CLAMPED_INDENT)
      : LIST_ITEM_RE.test(raw) || INDENTED_CONTINUATION_RE.test(raw)
        ? raw.replace(/^\t+/, (t) => "    ".repeat(t.length))
        : raw;

    if (BRAND_MARKER_LINE_RE.test(line) && blocks.length > 0) {
      appendToLast(line); // 보존 마커는 앵커(직전 블록)에 부착 — 경계보다 앵커 인접성 우선
      continue;
    }
    if (LIST_ITEM_RE.test(line)) {
      if (last()?.kind === "list" && !atBoundary) appendToLast(line);
      else push("list", line);
      continue;
    }
    if (last()?.kind === "list" && INDENTED_CONTINUATION_RE.test(line)) {
      // 경계 무시하고 리스트에 부착 — 분리하면 4-space 들여쓴 줄이 코드 블록으로 오파싱된다.
      //
      // 단, 클램프된 인용(2칸, callout-indent)은 예외다. 폭이 임계 미만이라 빈 줄이
      // 들어가도 코드블록이 되지 않는 반면, 경계를 지우면 형제 콜아웃 둘이 한 blockquote
      // 로 융합돼 **뒤 토글의 머리줄이 앞 토글의 본문 텍스트가 된다**(실측: `Creai LLM.md`
      // 왕복에서 `<details>` 8→7 소실). 블록에서 떼어 내지는 않고(뒤따르는 4칸 자식의
      // 코드블록 오파싱 방지) 빈 줄만 되살려 두 경계 요구를 동시에 만족시킨다.
      // 더 깊은 항목 뒤의 얕은 인용도 — 붙이면 Obsidian 이 깊은 항목 안에 그린다(1.12.4 실측).
      const previous = last()!.lines[last()!.lines.length - 1]!;
      if (
        QUOTE_RE.test(line) &&
        (atBoundary ||
          (CALLOUT_START_RE.test(line) && QUOTE_RE.test(previous)) ||
          leavesDeeperItem(previous, line))
      ) {
        appendToLast("");
      } else if (continuesListParagraph(last()!.lines[last()!.lines.length - 1]!, line)) {
        // 더 깊은 항목 뒤의 얕은 글 — 빈 줄로 끊지 않으면 Obsidian 이 앞 항목 문단에 이어 그린다(C3).
        appendToLast("");
      }
      appendToLast(line);
      continue;
    }
    if (QUOTE_RE.test(line)) {
      if (last()?.kind === "quote" && !CALLOUT_START_RE.test(line) && !atBoundary) {
        appendToLast(line);
      } else {
        push("quote", line);
      }
      continue;
    }
    if (TABLE_ROW_RE.test(line)) {
      if (last()?.kind === "table" && !atBoundary) appendToLast(line);
      else push("table", line);
      continue;
    }
    if (FOOTNOTE_DEF_RE.test(line)) {
      if (last()?.kind === "footnote" && !atBoundary) appendToLast(line);
      else push("footnote", line);
      continue;
    }
    push("other", line);
  }

  return blocks
    .map((b) => (b.kind === "quote" ? spaceCalloutBody(b.lines) : b.lines).join("\n"))
    .join("\n\n");
}

/** 앞 줄이 이 줄보다 얕지 않은 목록 항목(이나 그 자식 글)인가 — 이 줄의 부모는 더 위에 있다. */
function leavesDeeperItem(previous: string, line: string): boolean {
  if (QUOTE_RE.test(previous) || previous.trim() === "") return false;
  const width = (text: string) => indentWidth(/^[ \t]*/.exec(text)![0]);
  return width(previous) >= width(line);
}

/** 줄머리 — 들여쓰기와 인용 표시 하나. */
const QUOTE_LEAD_RE = /^[ \t]*>/;

/**
 * 콜아웃 본문의 블록 사이에도 빈 줄(`>`)을 둔다 — Notion 은 콜아웃 안의 줄도 저마다 블록이다. 본문을 인용 한 겹
 * 떼어 같은 규칙으로 간격을 맞추고 다시 씌운다. 안의 콜아웃은 다시 부른 {@link spaceBlocks} 가 맞춘다.
 *
 * 예전에는 콜아웃을 인용 묶음 하나로만 보고 안을 붙여 두어, 새로 받은 볼트에서 문단 사이 `>` 줄이 사라졌다 —
 * 두 문단이 한 문단의 두 줄이 된다(2026-10-23 라이브).
 *
 * 머리줄(`> [!type] 제목`)과 첫 본문 줄 사이는 띄우지 않는다. 같은 줄머리로 시작하지 않는 줄(게으른 이어짐)이
 * 있으면 손대지 않는다 — 떼고 씌우면 그 줄이 콜아웃 안으로 들어간다.
 */
function spaceCalloutBody(lines: readonly string[]): readonly string[] {
  const head = lines[0]!;
  if (!CALLOUT_START_RE.test(head) || lines.length < 3) return lines;
  const lead = QUOTE_LEAD_RE.exec(head)![0];
  const inner: string[] = [];
  for (const line of lines.slice(1)) {
    if (!line.startsWith(lead)) return lines;
    const rest = line.slice(lead.length);
    inner.push(rest.startsWith(" ") ? rest.slice(1) : rest);
  }
  const spaced = spaceBlocks(inner, true).split("\n");
  return [head, ...spaced.map((l) => (l === "" ? lead : `${lead} ${l}`))];
}

/**
 * `<tabs>` 여는 줄에 짝지은 `</tabs>` 줄 번호 — 탭 안의 탭까지 센다. 짝이 없으면 -1 이고, 그때는
 * 여는 줄도 보통 글로 다룬다(사용자가 적은 `<tabs>` 글자).
 */
function tabsRegionEnd(lines: readonly string[], start: number): number {
  let depth = 0;
  for (let i = start; i < lines.length; i++) {
    if (TABS_OPEN_RE.test(lines[i]!)) depth++;
    else if (TABS_CLOSE_RE.test(lines[i]!) && --depth === 0) return i;
  }
  return -1;
}

/**
 * 자식을 들여쓸 자리가 없는 블록인가 — 맨 바깥의 문단 · 인용(콜아웃 아님). 목록 자식은 항목 안에
 * 들여쓸 자리가 있고, 콜아웃 · 토글의 자식은 `>` 안에 온다.
 */
function takesChildren(block: Block | undefined): boolean {
  const first = block?.lines[0];
  if (first === undefined || /^[\t ]/.test(first)) return false;
  return block!.kind === "other" || (block!.kind === "quote" && !CALLOUT_START_RE.test(first));
}

/**
 * 자식 묶음의 끝(제외) — 자식 줄이 이어지는 동안. 자식 코드블록의 안쪽 줄(Notion 은 열 0 에 둔다)과
 * 다음 자식 줄 앞의 빈 줄(변환기가 끼운 경계)도 묶음이다.
 */
function childrenEnd(lines: readonly string[], start: number): number {
  let end = start;
  let fence: CodeFenceOpening | null = null;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!;
    if (fence !== null) {
      if (closesCodeFence(line, fence)) fence = null;
      end = i + 1;
    } else if (CHILD_LINE_RE.test(line)) {
      fence = openCodeFence(line);
      end = i + 1;
    } else if (line.trim() !== "") {
      break;
    }
  }
  return end;
}

/** 자식 줄 하나에서 구조 들여쓰기 한 단계(탭 · 눌러 둔 2칸)를 뗀다. */
function dedentChild(line: string): string {
  if (line.startsWith("\t")) return line.slice(1);
  return CHILD_LINE_RE.test(line) ? line.slice(CLAMPED_INDENT.length) : line;
}

/**
 * 자식 묶음을 한 단계 뗀다. 코드블록 안쪽 줄은 변환기가 펜스 깊이로 맞춰 둔 목록 자식 코드
 * (`alignNestedCodeBodies`)만 함께 뗀다. 바로 아래 자식 코드(펜스가 탭 하나)는 Notion 이 코드 줄을
 * 열 0 에 두므로, 그 줄머리 탭은 코드다.
 */
function dedentChildren(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(dedentChild(lines[i]!));
    const opening = openCodeFence(lines[i]!);
    if (!opening) continue;
    const aligned =
      lines[i]!.startsWith("\t\t") &&
      alignedLead(lines, i, (line) => closesCodeFence(line, opening)) !== "";
    for (i++; i < lines.length; i++) {
      const line = lines[i]!;
      const closed = closesCodeFence(line, opening);
      out.push(closed || aligned ? dedentChild(line) : line);
      if (closed) break;
    }
  }
  return out;
}

/**
 * 간격을 맞춘 자식 묶음을 2칸 들여쓴다 — 코드 줄까지. 펜스와 코드 줄이 같은 폭이면 Obsidian 은 그
 * 폭만큼 떼고 읽어 코드가 그대로 보이고, Notion 도 같은 모양을 앞 블록의 자식 코드로 읽는다(ADR-022).
 * 코드 줄을 열 0 에 두면 CommonMark 가 코드 줄머리 공백을 2칸까지 떼어 들여쓴 코드가 얕아진다.
 */
function indentChildren(lines: readonly string[]): string[] {
  return lines.map((line) => (line === "" ? line : CLAMPED_INDENT + line));
}

/**
 * 리스트 자식 코드블록 · 수식의 구조 탭 — 여는 줄의 선행 탭이 닫는 줄(`closes`)과 모든 안쪽 줄
 * 머리에도 있으면(`alignNestedCodeBodies` 가 맞춘 블록 · Notion 이 내보낸 수식) 그 탭, 아니면 ""
 * 다. 맞춰지지 않은 블록의 탭은 코드의 것일 수 있어 펴지 않는다. 닫히지 않은 블록도 펴지 않는다.
 */
function alignedLead(
  lines: readonly string[],
  open: number,
  closes: (line: string) => boolean,
): string {
  const lead = /^\t+/.exec(lines[open]!)?.[0] ?? "";
  if (lead === "") return "";
  for (let j = open + 1; j < lines.length; j++) {
    const line = lines[j]!;
    if (closes(line)) return line.startsWith(lead) ? lead : "";
    if (line !== "" && !line.startsWith(lead)) return "";
  }
  return "";
}

/** 줄머리의 구조 탭(`lead`)을 탭 하나에 4칸씩으로 편다 — 리스트 줄의 D4 와 같은 폭. */
function expandLead(line: string, lead: string): string {
  if (lead === "" || !line.startsWith(lead)) return line;
  return "    ".repeat(lead.length) + line.slice(lead.length);
}

/**
 * 원시 Notion markdown export 의 압축형 판정 — orchestrator 가 `notionEnhancedToObsidian`
 * **호출 전**(즉 `<empty-block/>` 이 아직 토큰인 시점)에 사용해 `metadata.notionExportCompact`
 * 로 전달한다. 압축 export 는 펜스 밖 빈 줄이 0 개다(빈 문단은 `<empty-block/>` 토큰이라
 * 빈 줄로 계수되지 않음). 프론트매터는 export 에 존재하지 않으므로 고려하지 않는다.
 */
export function isCompactExport(rawMarkdown: string): boolean {
  // 공백만 든 줄은 빈 줄이 아니다 — 공백 하나뿐인 문단이다. 빈 줄로 세면 그 문단 하나 때문에 압축형을 저작형으로
  // 보고 간격을 넣지 않았다(실데이터 13 노트의 블록이 빈 줄 없이 붙었다, 2026-10-23 E2E).
  return !hasBlankOutsideFences(rawMarkdown.split("\n"), 0, (line) => line === "");
}

/** 볼트 글의 빈 줄 — 공백만 있어도 Markdown 은 빈 줄로 읽는다. */
const isBlankLine = (line: string): boolean => line.trim() === "";

/** 프론트매터 뒤~말미 빈 줄 앞 구간에서 펜스 밖 빈 줄 존재 여부(압축형 판정). */
function hasBlankOutsideFences(
  lines: string[],
  start: number,
  isBlank: (line: string) => boolean = isBlankLine,
): boolean {
  let end = lines.length - 1;
  while (end >= start && lines[end]!.trim() === "") end--;

  let fence: CodeFenceOpening | "math" | null = null;
  for (let i = start; i <= end; i++) {
    const raw = lines[i]!;
    if (fence !== null) {
      const closed = fence === "math" ? MATH_FENCE_RE.test(raw) : closesCodeFence(raw, fence);
      if (closed) fence = null;
      continue;
    }
    const opening = openCodeFence(raw);
    if (opening) {
      fence = opening;
      continue;
    }
    if (MATH_FENCE_RE.test(raw)) {
      fence = "math";
      continue;
    }
    if (isBlank(raw)) return true;
  }
  return false;
}
