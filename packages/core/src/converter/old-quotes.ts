/**
 * v0.24 까지의 push 가 조각낸 인용을 받을 때 — 로컬 노트의 인용을 지킨다(ADR-073).
 *
 * 예전 push 는 인용의 `>` 한 줄(P29 뒤에는 한 문단)을 인용 블록 하나로 보냈다. 목록 · 표 · 문단 여럿이 든 인용은 Notion 에
 * `- 가` · 빈 글 · `| a |` 가 글자인 인용 여럿으로 있다. 깊은 목록 속 콜아웃도 `[!info] 제목` 이 글자인 인용이 됐다. 그
 * 페이지는 노트를 다시 올릴 때까지 그 모양이다. 그동안 Notion 에서 다른 곳을 고치면 받은 글에 조각난 인용이 오는데, 지금의
 * push 는 로컬 인용을 하나로 보내므로 두 글이 달라 보여 로컬 인용이 조각으로 바뀐다.
 *
 * 그래서 받은 인용들의 줄이 로컬 인용의 줄과 글자까지(빈 줄도) 같으면 로컬 인용을 쓴다. 빈 인용이나 블록 표지가 글자인
 * 인용이 있어야 하므로, Notion 에서 사람이 인용을 나눈 것과는 갈린다.
 */
import { escapeLeadingMarker } from "./nfm-v2.js";
import { indentedCodeLineMask, indentWidth, LIST_MARKER_SOURCE } from "../utils/md-regions.js";

/** 이어진 인용 줄 하나 — `lines` 는 `prefix` 와 `>` 를 뗀 글. */
interface Quote {
  readonly start: number;
  readonly end: number;
  readonly prefix: string;
  readonly lines: readonly string[];
  readonly callout: boolean;
}

const QUOTE_LINE_RE = /^([ \t]*)>/;
const CALLOUT_HEAD_RE = /^\s*\[![^\][]*\]/;
const FENCE_LINE_RE = /^\s*(?:`{3}|~{3})/;
const INLINE_MATH_LINE_RE = /^\$\$(.+)\$\$$/;
/** 예전 push 가 콜아웃을 알아보지 못한 들여쓰기(칸). */
const DEEP_INDENT = 4;
/** 견줄 줄 사이에 두는 문단 — 보낸 꼴을 줄마다 가른다. */
const SEPARATOR = "imnlinebreak";
const BLANK_KEY = "imnblank";
const FENCE_KEY = "imnfence";

/** 조각난 인용들을 로컬 인용으로 — 없으면 받은 글 그대로. */
export function keepLocalQuotes(
  pulled: string,
  local: string,
  sentForm: (note: string) => string,
): string {
  if (!pulled.includes(">") || !local.includes(">")) return pulled;
  const lines = pulled.split("\n");
  // 받은 인용 가운데 콜아웃이 아닌 것 — 빈 줄로만 띄운 것끼리 한 묶음이다.
  const runs: Quote[][] = [];
  for (const quote of quotesIn(lines)) {
    // 깊은 목록 속 콜아웃의 머리(`> \[!info] 제목`)는 받으면 제목뿐인 콜아웃으로 읽힌다 — 조각이다.
    const headOnly = quote.lines.length === 1 && indentWidth(quote.prefix) >= DEEP_INDENT;
    if (quote.callout && !headOnly) continue;
    const last = runs.at(-1)?.at(-1);
    const near =
      last?.prefix === quote.prefix &&
      lines.slice(last.end, quote.start).every((line) => /^[\s>]*$/.test(line));
    if (near) runs.at(-1)!.push(quote);
    else runs.push([quote]);
  }
  const broken = runs.filter((run) => run.some((quote) => quote.lines.some(isOldTrace)));
  if (broken.length === 0) return pulled;
  // 차례대로 하나씩 쓴다 — 같은 글의 인용이 여럿이면 제 것끼리 짝짓는다.
  const known = new Set(quotesIn(local.split("\n")).filter(({ lines: l }) => l.some(isOldTrace)));
  if (known.size === 0) return pulled;

  const keys = lineKeys([...known, ...broken.flat()], sentForm);
  if (keys === null) return pulled;
  // 뒤에서부터 바꾼다 — 앞자리의 줄 번호가 그대로 남는다.
  const swaps: Array<{ from: Quote; to: Quote; local: Quote }> = [];
  for (const run of broken) {
    for (let i = 0; i < run.length; i++) {
      const hit = longestMatch(run, i, known, keys);
      if (!hit) continue;
      if (hit.local.lines.join("\n") !== run[i]!.lines.join("\n") || hit.last > i) {
        swaps.push({ from: run[i]!, to: run[hit.last]!, local: hit.local });
      }
      known.delete(hit.local);
      i = hit.last;
    }
  }
  for (const { from, to, local: kept } of swaps.reverse()) {
    const body = kept.lines.map((line) =>
      line === "" ? `${from.prefix}>` : `${from.prefix}> ${line}`,
    );
    lines.splice(from.start, to.end - from.start, ...body);
  }
  return lines.join("\n");
}

/** `run[from]` 부터 이어진 인용들과 줄이 같은 로컬 인용 — 가장 많은 인용을 덮는 것. */
function longestMatch(
  run: readonly Quote[],
  from: number,
  known: ReadonlySet<Quote>,
  keys: ReadonlyMap<Quote, readonly string[]>,
): { local: Quote; last: number } | null {
  let best: { local: Quote; last: number } | null = null;
  for (const local of known) {
    const raw = keys.get(local)!;
    const wanted = withoutCodeGaps(raw).join("\n");
    const own: string[] = [];
    for (let k = from; k < run.length && own.length <= raw.length; k++) {
      own.push(...keys.get(run[k]!)!);
      if (own[0] !== raw[0]) break;
      if (withoutCodeGaps(own).join("\n") === wanted && (best === null || k > best.last)) {
        best = { local, last: k };
      }
    }
  }
  return best;
}

/** 코드 앞뒤의 빈 줄을 뺀다 — pull 이 넣은 것이다(예전에도 코드는 인용의 자식이었다). */
function withoutCodeGaps(keys: readonly string[]): string[] {
  return keys.filter(
    (key, i) => key !== BLANK_KEY || (keys[i - 1] !== FENCE_KEY && keys[i + 1] !== FENCE_KEY),
  );
}

/** v0.23 · v0.24 의 push 가 앞줄과 한 인용에 이은 글 줄 — 나머지는 저마다 인용 하나가 됐다. */
const OLD_JOINED_RE = new RegExp(
  String.raw`^(?!${LIST_MARKER_SOURCE}(?:[ \t]|$)|#|\||\`{3}|~~~|\$\$|>|\[!|<|!\[)(?!.*%%)\S`,
);
/** 예전 push 가 따로 보낸 줄인가 — 빈 인용 줄 · 블록 표지 · 표 · 콜아웃 머리 · 태그. */
function isOldTrace(line: string): boolean {
  return !OLD_JOINED_RE.test(unescapeHead(line.trimEnd()));
}

/** 줄머리의 escape 를 뗀다 — `\\- 가` · `1\\. 가` · `\\$\\$`. */
function unescapeHead(text: string): string {
  return /^(?:\\?\$){2}$/.test(text) ? "$$" : text.replace(/^(\d*)\\(?=[^\w\s])/, "$1");
}

const TABLE_ROW_RE = /^\|.*\|$/;
const TABLE_CELL_RE = /(?:\\.|[^|\\])+/g;
const TABLE_RULE_RE = /^\|[\s:|-]+\|$/;
/** 예전 push 는 인용 속 표를 `<table>` 태그로 바꾼 뒤 그 줄마다 인용으로 보냈다. */
const TABLE_TAG_RE = /\\?<\/?(?:table|tr|td|th|colgroup|col|thead|tbody)(?:\s[^>]*?)?\\?>/g;

const TABLE_TAG_HEAD_RE = /^<\/?(?:table|t[rdh]|colgroup|col|thead|tbody)[\s\\>]/;

/** 표 줄 → 빈 셀을 뺀 셀마다 한 줄(예전 push 는 줄 끝에 빈 셀을 더했다). 표 줄이 아니면 null. */
function tableCells(text: string): string[] | null {
  if (TABLE_RULE_RE.test(text)) return [];
  let cells: readonly string[];
  if (TABLE_ROW_RE.test(text)) cells = text.slice(1, -1).match(TABLE_CELL_RE) ?? [];
  else if (TABLE_TAG_HEAD_RE.test(text)) cells = [text.replace(TABLE_TAG_RE, "")];
  else return null;
  return cells.map((cell) => cell.trim()).filter((cell) => cell !== "");
}

/** 노트의 인용들 — 콜아웃은 그 자신과 안의 인용. */
function quotesIn(lines: readonly string[], base = 0, outer = ""): Quote[] {
  const indented = indentedCodeLineMask(lines.join("\n"));
  const out: Quote[] = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE_LINE_RE.test(lines[i]!)) fenced = !fenced;
    const indent = fenced || indented[i] ? undefined : QUOTE_LINE_RE.exec(lines[i]!)?.[1];
    if (indent === undefined) continue;
    let end = i + 1;
    while (end < lines.length && lines[end]!.startsWith(`${indent}>`)) end += 1;
    const own = lines.slice(i, end).map((line) => line.slice(indent.length + 1).replace(/^ /, ""));
    const callout = CALLOUT_HEAD_RE.test(own[0]!);
    const prefix = outer + indent;
    out.push({ start: base + i, end: base + end, prefix, lines: own, callout });
    if (callout) out.push(...quotesIn(own.slice(1), base + i + 1, `${prefix}> `));
    i = end - 1;
  }
  return out;
}

/**
 * 인용마다 줄의 열쇠 — 줄을 글로 보낸 꼴에서 escape 를 뺀 것(어느 쪽이 붙였는지 다르다). 노트의 모든 줄을 한 번에 보내 본다.
 * 보낸 꼴이 줄마다 갈리지 않으면 null.
 */
function lineKeys(
  quotes: readonly Quote[],
  sentForm: (note: string) => string,
): Map<Quote, readonly string[]> | null {
  const texts = quotes.map((quote) => literalLines(quote.lines));
  const note = texts.flat().join(`\n\n${SEPARATOR}\n\n`);
  const parts = sentForm(`${SEPARATOR}\n\n${note}\n\n${SEPARATOR}`)
    .split(SEPARATOR)
    .slice(1, -1)
    .map((part) => part.replace(/\\n|\\/g, ""));
  if (parts.length !== texts.reduce((sum, t) => sum + t.length, 0)) return null;
  let at = 0;
  return new Map(quotes.map((quote, i) => [quote, parts.slice(at, (at += texts[i]!.length))]));
}

/** 줄들을 글자 그대로의 문단으로 — 줄머리 블록 표지는 escape 한다. */
function literalLines(lines: readonly string[]): string[] {
  return lines
    .flatMap((line) => line.split(/<br\s*\/?>/))
    .flatMap((line) => {
      const text = unescapeHead(line.trim());
      const cells = tableCells(text);
      if (cells) return cells;
      const math = INLINE_MATH_LINE_RE.exec(text);
      return math ? ["$$", math[1]!.trim(), "$$"] : [text];
    })
    .map((text) => {
      if (text === "") return BLANK_KEY;
      if (text === "$$") return "imnmath";
      if (FENCE_LINE_RE.test(text)) return FENCE_KEY;
      return escapeLeadingMarker(text).replace(/^(?=\||\[!(?!\[))/, "\\");
    });
}
