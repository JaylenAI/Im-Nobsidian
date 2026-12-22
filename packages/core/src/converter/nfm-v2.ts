/**
 * Notion 마크다운 v2(Notion-flavored) ⇄ v1(enhanced) — API 경계의 번역(ADR-059).
 *
 * 변환기 전체(전처리 · 후처리 · 보존 마커)는 v1 위에 서 있다. Notion 은 v1 을 모든 버전에서 퇴역시키기로 했고
 * (2026-10-30 공지), Notion-Version 2026-12-01 은 v1 을 400 으로 거절한다(2026-12-04 실측). 변환기를 v2 로 다시 쓰는
 * 대신 받을 때 v2 → v1, 보낼 때 v1 → v2 로 옮긴다 — 지금의 시험 5,000여 개가 그대로 안전망이다.
 *
 * 받기(v2 → v1)는 Notion 이 같은 페이지를 v1 으로 낸 글과 같게 만든다 — 그 글이 정답지다(코퍼스 시험). 규칙은
 * `blocks-to-nfm.ts` 의 v1 모양과 같다: 블록마다 한 줄 · 자식은 탭 · 코드와 표의 몸통은 들여쓰지 않음 · 글의
 * `\ * < > ` ~ [ ] | $ { }` escape · 서식은 바깥부터 span → 링크 → `**` → `*` → `~~` → `` ` ``. 같은 서식이 이웃
 * 조각에 이어지면 하나로 연다(`**굵게 *기울임* 굵게**` — Notion v1 과 같다).
 *
 * v2 에만 있는 정보는 v1 모양으로 옮길 수 없으면 버리지 않고 따로 싣는다: 북마크는 블록 id 대신 주소 · 캡션을
 * 주므로({@link NfmV2Read.bookmarks}) 북마크를 읽으러 블록을 묻지 않는다.
 *
 * 보내기(v1 → v2)는 우리 변환기가 만든 v1 글만 받는다(Notion export 모양과 같은 부분집합). v2 는 v1 의 `{color=…}`
 * 를 글자로 저장하고 문장 안 그림을 400 으로 거절하므로, 색은 태그로 · 문장 안 그림은 다음 블록으로 옮긴다.
 */
import { maskCode, unmaskCode } from "./code-mask.js";
import { createHash } from "node:crypto";
import { compactNotionId } from "../utils/id.js";
import { NOTION_PAGE_URL_PREFIX } from "./blocks-to-nfm.js";
import { CAPTION_ESCAPED_CHAR_RE } from "./unknown-tag-fallback.js";

/** v2 에서 받은 것 가운데 v1 글에 싣지 못한 것. */
export interface NfmV2Read {
  readonly nfm: string;
  /** 북마크 자리 태그의 블록 id(가짜, 주소 · 캡션의 해시) → 주소 · 캡션. */
  readonly bookmarks: ReadonlyMap<string, { readonly url: string; readonly caption: string }>;
}

// ─── 코드 언어 ───

/**
 * v2 가 내는 짧은 이름 → v1 이름 — Notion 언어 89개를 모두 블록으로 만들어 v2 로 읽은 값(2026-12-04 실측). 여기
 * 없는 언어는 두 판의 이름이 같다. 보낼 때는 바꾸지 않는다 — v2 도 긴 이름을 받는다(실측).
 */
const V2_CODE_LANGUAGE: Readonly<Record<string, string>> = {
  asm: "assembly",
  cl: "lisp",
  coffee: "coffeescript",
  cs: "c#",
  f03: "fortran",
  feature: "gherkin",
  fs: "f#",
  idr: "idris",
  jl: "julia",
  llvm: "llvm ir",
  m: "objective-c",
  mk: "makefile",
  mli: "ocaml",
  notion: "notion formula",
  pro: "prolog",
  proto: "protobuf",
  py: "python",
  rb: "ruby",
  re: "reason",
  rs: "rust",
  ts: "typescript",
  txt: "plain text",
  vb: "vb.net",
  "visual-basic": "visual basic",
  wasm: "webassembly",
};

function v1CodeLanguage(v2: string): string {
  const key = v2.trim();
  return V2_CODE_LANGUAGE[key.toLowerCase()] ?? key;
}

// ─── 속성 ───

const ATTR_RE = /([A-Za-z][\w-]*)="([^"]*)"/g;

function attrsOf(source: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of source.matchAll(ATTR_RE)) out.set(m[1]!, m[2]!);
  return out;
}

function attrString(attrs: ReadonlyArray<readonly [string, string | undefined]>): string {
  return attrs
    .filter((a): a is readonly [string, string] => a[1] !== undefined && a[1] !== "")
    .map(([k, v]) => ` ${k}="${v}"`)
    .join("");
}

// ─── v2 인라인 → 글 조각 ───

interface Marks {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  underline: boolean;
  code: boolean;
  color: string;
  link: string | null;
}

type Run =
  | { readonly kind: "text"; readonly text: string; readonly marks: Marks }
  /** 이미 v1 모양인 조각(멘션 · 날짜 · 수식) — 서식만 입힌다. */
  | { readonly kind: "raw"; readonly v1: string; readonly marks: Marks };

const NO_MARKS: Marks = {
  bold: false,
  italic: false,
  strike: false,
  underline: false,
  code: false,
  color: "",
  link: null,
};

const ASCII_PUNCT = /[!-/:-@[-`{-~]/;

/** v2 의 escape(`\X`)를 풀어 글자 그대로. */
function unescapeV2(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\" && i + 1 < text.length && ASCII_PUNCT.test(text[i + 1]!)) {
      out += text[++i];
    } else out += c;
  }
  return out;
}

const TAG_OPEN_RE = /^<(b|i|s|u|code|span|strong|em|del)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>/;
const TAG_CLOSE_RE = /^<\/(b|i|s|u|code|span|strong|em|del)\s*>/;
const SELF_TAG_RE = /^<(mention|date|br)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*\/>/;
const MENTION_PAIR_RE = /^<mention((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>([\s\S]*?)<\/mention>/;

/** v2 인라인 → 조각들. 모르는 태그는 글자 그대로 둔다. */
function parseInline(source: string): Run[] {
  const runs: Run[] = [];
  const stack: Array<{ tag: string; marks: Marks }> = [];
  let marks: Marks = NO_MARKS;
  let text = "";
  const flush = (): void => {
    // 글은 v2 의 escape 그대로 둔다 — v1 도 같은 자리를 escape 한다(`:` 처럼 앞뒤를 보는 것까지, 실측).
    if (text !== "") runs.push({ kind: "text", text, marks });
    text = "";
  };
  let i = 0;
  while (i < source.length) {
    const rest = source.slice(i);
    const c = source[i]!;
    if (c === "\\" && i + 1 < source.length) {
      text += source.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c === "<") {
      const open = TAG_OPEN_RE.exec(rest);
      if (open) {
        flush();
        const tag = open[1]!;
        stack.push({ tag, marks });
        if (tag === "code") {
          // 코드 안은 escape 하지 않는다(사양) — 닫는 태그까지 그대로.
          const end = source.indexOf("</code>", i + open[0].length);
          const body =
            end < 0 ? source.slice(i + open[0].length) : source.slice(i + open[0].length, end);
          runs.push({
            kind: "text",
            text: body,
            marks: { ...marks, code: true },
          });
          stack.pop();
          i = end < 0 ? source.length : end + "</code>".length;
          continue;
        }
        const attrs = attrsOf(open[2] ?? "");
        marks = {
          ...marks,
          bold: marks.bold || tag === "b" || tag === "strong",
          italic: marks.italic || tag === "i" || tag === "em",
          strike: marks.strike || tag === "s" || tag === "del",
          underline: marks.underline || tag === "u" || attrs.get("underline") === "true",
          color: attrs.get("color") ?? marks.color,
        };
        i += open[0].length;
        continue;
      }
      const close = TAG_CLOSE_RE.exec(rest);
      if (close && stack.length > 0) {
        flush();
        const top = stack.pop()!;
        marks = top.marks;
        i += close[0].length;
        continue;
      }
      const pair = MENTION_PAIR_RE.exec(rest);
      if (pair) {
        flush();
        runs.push({ kind: "raw", v1: mentionV1(attrsOf(pair[1] ?? ""), pair[2]!), marks });
        i += pair[0].length;
        continue;
      }
      const self = SELF_TAG_RE.exec(rest);
      if (self) {
        const tag = self[1]!;
        if (tag === "br") {
          text += "\n";
        } else {
          flush();
          const attrs = attrsOf(self[2] ?? "");
          runs.push({
            kind: "raw",
            v1: tag === "date" ? dateV1(attrs) : mentionV1(attrs, null),
            marks,
          });
        }
        i += self[0].length;
        continue;
      }
    }
    if (c === "[") {
      const link = parseLink(source, i);
      if (link) {
        flush();
        const inner = parseInline(link.text);
        // 글 없는 링크(`[](주소)`)도 버리지 않는다.
        if (inner.length === 0) runs.push({ kind: "raw", v1: `[](${link.url})`, marks });
        for (const run of inner) {
          runs.push({ ...run, marks: mergeMarks(marks, run.marks, link.url) } as Run);
        }
        i = link.end;
        continue;
      }
    }
    if (c === "$" && source[i + 1] !== "$") {
      const end = findMathEnd(source, i + 1);
      if (end > i + 1) {
        flush();
        runs.push({ kind: "raw", v1: `$\`${source.slice(i + 1, end)}\`$`, marks });
        i = end + 1;
        continue;
      }
    }
    text += c;
    i++;
  }
  flush();
  return runs;
}

function mergeMarks(outer: Marks, inner: Marks, link: string): Marks {
  return {
    bold: outer.bold || inner.bold,
    italic: outer.italic || inner.italic,
    strike: outer.strike || inner.strike,
    underline: outer.underline || inner.underline,
    code: inner.code,
    color: inner.color || outer.color,
    link,
  };
}

/** `[글](주소)` — 대괄호 · 괄호 짝을 센다. */
function parseLink(
  source: string,
  start: number,
): { text: string; url: string; end: number } | null {
  let depth = 0;
  let i = start;
  for (; i < source.length; i++) {
    const c = source[i]!;
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "[") depth++;
    else if (c === "]" && --depth === 0) break;
  }
  if (i >= source.length || source[i + 1] !== "(") return null;
  const textEnd = i;
  let paren = 0;
  let j = i + 1;
  for (; j < source.length; j++) {
    const c = source[j]!;
    if (c === "\\") {
      j++;
      continue;
    }
    if (c === "(") paren++;
    else if (c === ")" && --paren === 0) break;
  }
  if (j >= source.length) return null;
  return { text: source.slice(start + 1, textEnd), url: source.slice(i + 2, j), end: j + 1 };
}

/** 인라인 수식 `$x$` 의 닫는 `$` — 공백으로 시작 · 끝나지 않는다. 없으면 -1. */
function findMathEnd(source: string, from: number): number {
  if (from >= source.length || /\s/.test(source[from]!)) return -1;
  for (let i = from; i < source.length; i++) {
    const c = source[i]!;
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "\n") return -1;
    if (c === "$") return /\s/.test(source[i - 1]!) ? -1 : i;
  }
  return -1;
}

function mentionV1(attrs: Map<string, string>, label: string | null): string {
  const url = attrs.get("url") ?? "";
  const text = label === null ? "" : escapeText(unescapeV2(label));
  if (url.startsWith("user://")) return `<mention-user url="${url}"/>`;
  const kind = url.startsWith("collection://")
    ? "data-source"
    : url.startsWith("agent://")
      ? "agent"
      : attrs.get("type") === "database"
        ? "database"
        : "page";
  return label === null
    ? `<mention-${kind} url="${url}"/>`
    : `<mention-${kind} url="${url}">${text}</mention-${kind}>`;
}

const DATE_ATTR_V1: Readonly<Record<string, string>> = {
  start: "start",
  end: "end",
  "start-time": "startTime",
  "end-time": "endTime",
  "time-zone": "timeZone",
};

function dateV1(attrs: Map<string, string>): string {
  const parts = [...attrs].map(([k, v]) => [DATE_ATTR_V1[k] ?? k, v] as const);
  return `<mention-date${attrString(parts)}/>`;
}

// ─── 조각 → v1 인라인 ───

/** v1 에서 `\` 로 escape 하는 글자 — 글자 그대로의 글(멘션 이름)에 쓴다. */
const ESCAPED_CHAR_RE = /[\\*<>`~[\]|${}^]/g;

function escapeText(text: string): string {
  return text.replace(ESCAPED_CHAR_RE, "\\$&").replace(/\n/g, "<br>");
}

/**
 * v2 의 escape 된 글 → v1 의 escape. 둘은 거의 같다(2026-12-04 실측): v2 만 `_` 를 escape 하고(`\_`), v1 만 `>` 를
 * escape 한다. `:` 는 둘 다 이모지 이름처럼 보일 때만 escape 한다(`\:smile\:` · `x\:y\:z`, `10:30` 은 그대로).
 */
function v1FromV2Text(text: string): string {
  let out = "";
  const emphasis = literalEmphasis(text);
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\" && i + 1 < text.length && ASCII_PUNCT.test(text[i + 1]!)) {
      const next = text[++i]!;
      out += V1_ESCAPED.has(next) || emphasis.has(i) ? `\\${next}` : next;
    } else if (c === ">") out += "\\>";
    else if (c === "\n") out += "<br>";
    else out += c;
  }
  return out;
}

/**
 * 풀면 기울임이 되는 글 `_` 의 자리 — `\_글\_` 은 두고 `snake\_case` 는 푼다. Obsidian 은 낱말 경계의 `_` 짝을 기울임으로
 * 읽으므로, 떼면 Notion 의 글자가 볼트에서 서식이 되고 다시 올린 Notion 도 바뀐다(2026-12-22 실측).
 */
function literalEmphasis(text: string): ReadonlySet<number> {
  const opens: number[] = [];
  const paired = new Set<number>();
  for (const { index } of text.matchAll(/\\_/g)) {
    const at = index + 1;
    const before = text[index - 1] ?? " ";
    const after = text[at + 1] ?? " ";
    if (/[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after)) continue;
    if (opens.length > 0 && !/\s/.test(before)) opens.concat(at).forEach((i) => paired.add(i));
    if (!/\s/.test(after)) opens.push(at);
  }
  return paired;
}

/** v1 이 escape 하는 글자 — v2 가 그 밖의 글자(`_` · `&` · `-` …)를 escape 했으면 v1 에서는 뗀다(실측). */
const V1_ESCAPED = new Set("\\*~`$[]<>{}|^:");

/** 인라인 코드 — 줄이 나뉜 코드는 줄마다 코드로 두고, 백틱이 든 코드는 더 긴 백틱으로 감싼다(CommonMark). */
function codeSpan(text: string): string {
  return text.split("\n").map(codeLineSpan).join("<br>");
}

function codeLineSpan(text: string): string {
  if (text === "") return "";
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  if (longest === 0) return `\`${text}\``;
  const bar = "`".repeat(longest + 1);
  return `${bar} ${text} ${bar}`;
}

const EMPHASIS = [
  ["bold", "**"],
  ["italic", "*"],
  ["strike", "~~"],
] as const;

/** 조각들 → v1 인라인. 같은 링크 · span 안에서 굵게 · 기울임 · 취소선은 이웃 조각에 이어 연다. */
function runsToV1(runs: readonly Run[]): string {
  let out = "";
  let i = 0;
  while (i < runs.length) {
    const outer = outerKey(runs[i]!.marks);
    let j = i;
    while (j < runs.length && outerKey(runs[j]!.marks) === outer) j++;
    out += wrapOuter(runs[i]!.marks, emphasize(runs.slice(i, j)));
    i = j;
  }
  return out;
}

function outerKey(m: Marks): string {
  return JSON.stringify([m.link, m.color, m.underline]);
}

function wrapOuter(m: Marks, inner: string): string {
  let out = m.link === null ? inner : `[${inner}](${m.link})`;
  const span = [m.color ? `color="${m.color}"` : "", m.underline ? 'underline="true"' : ""].filter(
    Boolean,
  );
  if (span.length > 0) out = `<span ${span.join(" ")}>${out}</span>`;
  return out;
}

function emphasize(runs: readonly Run[]): string {
  // 같은 서식의 이웃 글 조각은 하나로 — Notion 도 이웃 조각을 붙여 낸다.
  const merged: Run[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && last.kind === "text" && run.kind === "text" && sameMarks(last.marks, run.marks)) {
      merged[merged.length - 1] = { ...last, text: last.text + run.text };
    } else merged.push(run);
  }
  let out = "";
  const open: Array<(typeof EMPHASIS)[number]> = [];
  for (const run of merged) {
    const want = EMPHASIS.filter(([key]) => run.marks[key]);
    let keep = 0;
    while (keep < open.length && want.includes(open[keep]!)) keep++;
    while (open.length > keep) out += open.pop()![1];
    for (const e of want) {
      if (!open.includes(e)) {
        open.push(e);
        out += e[1];
      }
    }
    if (run.kind === "raw") out += run.v1;
    else out += run.marks.code ? codeSpan(run.text) : v1FromV2Text(run.text);
  }
  while (open.length > 0) out += open.pop()![1];
  return out;
}

function sameMarks(a: Marks, b: Marks): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strike === b.strike &&
    a.underline === b.underline &&
    a.code === b.code &&
    a.color === b.color &&
    a.link === b.link
  );
}

function inlineV1(v2: string): string {
  // 빈 글 — v2 는 인용 · 목록 항목의 빈 글을 `<p />` 로 낸다(실측).
  if (v2.trim() === "<p />") return "";
  return runsToV1(parseInline(v2));
}

// ─── v2 블록 ───

type V2Block =
  | {
      readonly k: "para";
      readonly text: string;
      readonly color?: string;
      readonly children: V2Block[];
    }
  | {
      readonly k: "heading";
      readonly level: number;
      readonly text: string;
      readonly color?: string;
      readonly toggle: boolean;
      readonly children: V2Block[];
    }
  | {
      readonly k: "item";
      readonly marker: string;
      readonly text: string;
      readonly color?: string;
      readonly children: V2Block[];
    }
  | {
      readonly k: "quote";
      readonly text: string;
      readonly color?: string;
      readonly children: V2Block[];
    }
  | {
      readonly k: "toggle";
      readonly title: string;
      readonly color?: string;
      readonly children: V2Block[];
    }
  | {
      readonly k: "container";
      readonly tag: string;
      readonly attrs: string;
      readonly children: V2Block[];
    }
  | { readonly k: "code"; readonly fence: string; readonly lang: string; readonly body: string[] }
  | { readonly k: "equation"; readonly body: string[] }
  | {
      readonly k: "table";
      readonly attrs: string;
      readonly rows: string[][];
      readonly rowAttrs: string[];
    }
  | { readonly k: "line"; readonly v1: string };

const FENCE_RE = /^(`{3,}|~{3,})(.*)$/;
const LIST_RE = /^(-|\*|\+|\d+[.)])( +|$)(.*)$/;
const HEADING_RE = /^(#{1,6}) +(.*)$/;
const OPEN_TAG_RE = /^<([a-z][\w-]*)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>$/;
const SELF_CLOSING_RE = /^<([a-z][\w-]*)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*\/>$/;

/**
 * 여닫는 태그가 한 줄인 글 블록 — Notion 은 빈 항목을 `<li></li>` · `<todo checked="false" color="red"></todo>` 로
 * 내보낸다(2026-12-22 실측). 사용자가 적은 태그 글자는 `\<` 로 온다. 그룹 1 = 태그, 2 = 속성, 3 = 글.
 */
const ONE_LINE_BLOCK_RE =
  /^<(li|todo|p|quote|toggle|callout|ul|ol|h[1-6])((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>(.*)<\/\1>$/;

/** v2 글 → 블록들. `lines` 는 이 깊이에서 들여쓰기를 뗀 줄이다. */
function parseV2Blocks(lines: readonly string[]): V2Block[] {
  const blocks: V2Block[] = [];
  let i = 0;
  const n = lines.length;
  while (i < n) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }
    // 코드 — 몸통은 그대로.
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const mark = fence[1]!;
      const body: string[] = [];
      i++;
      const closing = new RegExp(`^${mark[0] === "`" ? "`" : "~"}{${mark.length},}$`);
      while (i < n && !closing.test(lines[i]!.trim())) {
        body.push(lines[i]!);
        i++;
      }
      i++;
      blocks.push({ k: "code", fence: mark, lang: fence[2]!.trim(), body });
      continue;
    }
    if (line.trim() === "$$") {
      const body: string[] = [];
      i++;
      while (i < n && lines[i]!.trim() !== "$$") body.push(lines[i++]!);
      i++;
      blocks.push({ k: "equation", body });
      continue;
    }
    // 줄 하나짜리 태그.
    const self = SELF_CLOSING_RE.exec(line.trim());
    if (self) {
      blocks.push({ k: "line", v1: selfClosingV1(self[1]!, attrsOf(self[2] ?? ""), "") });
      i++;
      continue;
    }
    // 여는 태그 · 닫는 태그가 각자 한 줄인 컨테이너.
    const open = OPEN_TAG_RE.exec(line.trim());
    if (open) {
      const tag = open[1]!;
      const end = closingLine(lines, i, tag);
      if (end > i) {
        const inner = lines.slice(i + 1, end);
        blocks.push(containerBlock(tag, open[2] ?? "", inner));
        i = end + 1;
        continue;
      }
    }
    const oneLine = ONE_LINE_BLOCK_RE.exec(line.trim());
    if (oneLine) {
      const inner = oneLine[3]!.trim();
      blocks.push(containerBlock(oneLine[1]!, oneLine[2] ?? "", inner === "" ? [] : [inner]));
      i++;
      continue;
    }
    // 한 줄 안의 미디어 · 하위 페이지(`<page url>제목</page>` 같은 모양).
    const inlineTag =
      /^<(page|database|audio|video|pdf|file|image|embed|bookmark)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>([\s\S]*)<\/\1>$/.exec(
        line.trim(),
      );
    if (inlineTag) {
      blocks.push({
        k: "line",
        v1: selfClosingV1(inlineTag[1]!, attrsOf(inlineTag[2] ?? ""), inlineTag[3]!),
      });
      i++;
      continue;
    }
    // 그림 한 줄 — 글 블록이 아니다(캡션은 v1 도 같은 모양).
    if (/^!\[(?:\\.|[^\\\]])*\]\([^\s)]+\)$/.test(line.trim())) {
      blocks.push({ k: "line", v1: line.trim() });
      i++;
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      blocks.push({ k: "line", v1: "---" });
      i++;
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        k: "heading",
        level: Math.min(heading[1]!.length, 4),
        text: heading[2]!,
        toggle: false,
        children: [],
      });
      i++;
      continue;
    }
    // GFM 표 — 머리줄 · 구분줄 · 몸통.
    if (line.startsWith("|") && i + 1 < n && /^\|?\s*:?-{3,}/.test(lines[i + 1]!)) {
      const rows = [splitRow(line)];
      i += 2;
      while (i < n && lines[i]!.startsWith("|")) rows.push(splitRow(lines[i++]!));
      blocks.push({ k: "table", attrs: ' header-row="true"', rows, rowAttrs: rows.map(() => "") });
      continue;
    }
    // 인용 — 이어진 `>` 줄은 한 블록(v2), 줄 사이는 `<br>`.
    if (/^>( |$)/.test(line)) {
      const parts: string[] = [];
      while (i < n && /^>( |$)/.test(lines[i]!)) parts.push(lines[i++]!.replace(/^> ?/, ""));
      blocks.push({ k: "quote", text: parts.join("\n"), children: [] });
      continue;
    }
    // 목록 — 자식은 표지 너비만큼 들여 쓴 줄.
    const item = LIST_RE.exec(line);
    if (item) {
      const marker = item[1]!;
      const width = marker.length + 1;
      const childLines: string[] = [];
      i++;
      while (i < n) {
        const next = lines[i]!;
        if (next.trim() === "") {
          // 빈 줄 뒤에도 들여 쓴 줄이 이어지면 자식이다.
          const after = lines.slice(i + 1).find((l) => l.trim() !== "");
          if (after !== undefined && leadingSpaces(after) >= width) {
            childLines.push("");
            i++;
            continue;
          }
          break;
        }
        if (leadingSpaces(next) >= width) {
          childLines.push(next.slice(width));
          i++;
          continue;
        }
        break;
      }
      blocks.push({ k: "item", marker, text: item[3]!, children: parseV2Blocks(childLines) });
      continue;
    }
    // 문단 — 빈 줄이나 다른 블록까지. 이어진 줄은 `<br>`.
    const parts = [line];
    i++;
    while (i < n && lines[i]!.trim() !== "" && !startsBlock(lines[i]!, lines[i + 1]))
      parts.push(lines[i++]!);
    blocks.push({ k: "para", text: parts.join("\n"), children: [] });
  }
  return blocks;
}

function leadingSpaces(line: string): number {
  const tabs = /^\t*/.exec(line)![0].length;
  if (tabs > 0) return tabs * 4;
  return /^ */.exec(line)![0].length;
}

function startsBlock(line: string, next: string | undefined): boolean {
  return (
    FENCE_RE.test(line) ||
    line.trim() === "$$" ||
    LIST_RE.test(line) ||
    HEADING_RE.test(line) ||
    /^>( |$)/.test(line) ||
    OPEN_TAG_RE.test(line.trim()) ||
    ONE_LINE_BLOCK_RE.test(line.trim()) ||
    SELF_CLOSING_RE.test(line.trim()) ||
    (line.startsWith("|") && next !== undefined && /^\|?\s*:?-{3,}/.test(next))
  );
}

/** `tag` 의 짝 닫는 줄 — 같은 태그가 안에 또 열리면 센다. 없으면 -1. */
function closingLine(lines: readonly string[], start: number, tag: string): number {
  let depth = 0;
  const openRe = new RegExp(`^<${tag}(\\s[^>]*[^/>])?>$`);
  const closeRe = new RegExp(`^</${tag}>$`);
  let inFence: string | null = null;
  for (let i = start; i < lines.length; i++) {
    const t = lines[i]!.trim();
    const fence = FENCE_RE.exec(t);
    if (inFence !== null) {
      if (fence && t.startsWith(inFence)) inFence = null;
      continue;
    }
    if (fence && i !== start) {
      inFence = fence[1]!;
      continue;
    }
    if (openRe.test(t)) depth++;
    else if (closeRe.test(t) && --depth === 0) return i;
  }
  return -1;
}

/** v2 표 줄 → 셀 글. `\|` 는 셀 안의 글자다. */
function splitRow(line: string): string[] {
  const body = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "\\" && body[i + 1] === "|") {
      cell += "\\|";
      i++;
    } else if (c === "|") {
      cells.push(cellText(cell));
      cell = "";
    } else cell += c;
  }
  cells.push(cellText(cell));
  return cells;
}

/** GFM 셀 글 — 코드 안의 `\|` 는 표 때문에 붙인 escape 라 뗀다(코드 밖은 v1 도 `\|`). */
function cellText(cell: string): string {
  return cell
    .trim()
    .replace(
      /<code>([\s\S]*?)<\/code>/g,
      (_m, body: string) => `<code>${body.replace(/\\\|/g, "|")}</code>`,
    );
}

/** 컨테이너 태그 → 블록. 첫 줄이 블록의 글인 태그(토글 · 인용 · 제목 · 문단 · 목록 항목)는 떼어 둔다. */
function containerBlock(tag: string, attrSource: string, inner: readonly string[]): V2Block {
  const attrs = attrsOf(attrSource);
  const color = attrs.get("color");
  const [first, rest] = splitFirst(inner);
  switch (tag) {
    case "toggle": {
      const heading = attrs.get("heading");
      if (heading) {
        return {
          k: "heading",
          level: Math.min(Number(heading.slice(1)) || 1, 4),
          text: first,
          toggle: true,
          ...(color ? { color } : {}),
          children: parseV2Blocks(rest),
        };
      }
      return {
        k: "toggle",
        title: first,
        ...(color ? { color } : {}),
        children: parseV2Blocks(rest),
      };
    }
    case "details": {
      const summary = /^<summary>([\s\S]*)<\/summary>$/.exec(inner[0]?.trim() ?? "");
      return {
        k: "toggle",
        title: summary ? summary[1]! : "",
        children: parseV2Blocks(summary ? inner.slice(1) : inner),
      };
    }
    case "quote":
      return {
        k: "quote",
        text: first,
        ...(color ? { color } : {}),
        children: parseV2Blocks(rest),
      };
    case "p":
      // 자식이 있는 문단 — 첫 줄이 글, 빈 줄 뒤가 자식(인용 · 토글과 같다).
      return { k: "para", text: first, ...(color ? { color } : {}), children: parseV2Blocks(rest) };
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return {
        k: "heading",
        level: Math.min(Number(tag.slice(1)), 4),
        text: inner
          .map((l) => l.trim())
          .filter(Boolean)
          .join("\n"),
        toggle: false,
        ...(color ? { color } : {}),
        children: [],
      };
    case "ul":
    case "ol": {
      // 색이 들거나 빈 항목이 있는 목록 — `<li>` 마다 항목 하나.
      const items: V2Block[] = [];
      let number = Number(attrs.get("start") ?? "1") || 1;
      const push = (item: string, itemAttrs: string, lines: readonly string[]) =>
        items.push(itemBlock(item, itemAttrs, lines, tag === "ol" ? `${number++}.` : "-"));
      for (let i = 0; i < inner.length; i++) {
        const line = inner[i]!.trim();
        const oneLine = ONE_LINE_ITEM_RE.exec(line);
        if (oneLine) {
          push(oneLine[1]!, oneLine[2] ?? "", [oneLine[3]!]);
          continue;
        }
        const open = OPEN_ITEM_RE.exec(line);
        if (!open) continue;
        const end = closingLine(inner, i, open[1]!);
        if (end < 0) break;
        push(open[1]!, open[2] ?? "", inner.slice(i + 1, end));
        i = end;
      }
      return { k: "container", tag: "#list", attrs: "", children: items };
    }
    // 색이 든 할 일은 `<ul>` 없이 온다(2026-12-22 실측).
    case "li":
    case "todo":
      return itemBlock(tag, attrSource, inner, "-");
    case "equation":
      return { k: "equation", body: inner.filter((l) => l.trim() !== "$$") };
    case "table":
      return tableBlock(attrSource, inner);
    case "callout": {
      const icon = attrs.get("icon");
      return {
        k: "container",
        tag: "callout",
        attrs: attrString([
          ["icon", icon],
          ["color", color],
        ]),
        children: parseV2Blocks(inner),
      };
    }
    case "synced-block":
    case "synced-block-reference":
      return {
        k: "container",
        tag: tag.replace(/-/g, "_"),
        attrs: attrString([["url", attrs.get("url")]]),
        children: parseV2Blocks(inner),
      };
    case "columns":
    case "column":
    case "tabs":
    case "tab":
      return { k: "container", tag, attrs: attrSource, children: parseV2Blocks(inner) };
    case "page":
    case "database":
    case "audio":
    case "video":
    case "pdf":
    case "file":
    case "image":
    case "embed":
    case "bookmark":
      return { k: "line", v1: selfClosingV1(tag, attrs, inner.join("<br />").trim()) };
    default:
      // 모르는 컨테이너(회의록 · 메일 · 외부 객체 …) — v1 에도 같은 이름이 있으면 Notion 이 받는다. 글은 그대로.
      return { k: "container", tag, attrs: attrSource, children: parseV2Blocks(inner) };
  }
}

/** 목록 항목을 여는 줄 · 한 줄짜리 항목 — 그룹 1 = 태그, 2 = 속성, 3 = 글. */
const OPEN_ITEM_RE = /^<(li|todo)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>$/;
const ONE_LINE_ITEM_RE = /^<(li|todo)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>(.*)<\/\1>$/;

/** `<li>` · `<todo>` 하나 — 첫 줄이 글, 나머지가 자식. `marker` 는 할 일이 아닐 때의 목록 표시. */
function itemBlock(
  tag: string,
  attrSource: string,
  inner: readonly string[],
  marker: string,
): V2Block {
  const attrs = attrsOf(attrSource);
  const color = attrs.get("color");
  const [text, children] = splitFirst(inner);
  return {
    k: "item",
    marker: tag === "todo" ? `- [${attrs.get("checked") === "true" ? "x" : " "}]` : marker,
    text,
    ...(color ? { color } : {}),
    children: parseV2Blocks(children),
  };
}

/** 첫 글 줄(블록의 글)과 그 뒤(자식). 첫 줄 뒤의 빈 줄은 자식에 들지 않는다. */
function splitFirst(lines: readonly string[]): [string, string[]] {
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first < 0) return ["", []];
  return [lines[first]!.trim(), lines.slice(first + 1)];
}

function tableBlock(attrSource: string, inner: readonly string[]): V2Block {
  const attrs = attrsOf(attrSource);
  const rows: string[][] = [];
  const rowAttrs: string[] = [];
  let cells: string[] | null = null;
  for (let i = 0; i < inner.length; i++) {
    const t = inner[i]!.trim();
    const tr = /^<tr((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>$/.exec(t);
    if (tr) {
      cells = [];
      rowAttrs.push(tr[1] ?? "");
      continue;
    }
    if (t === "</tr>") {
      if (cells) rows.push(cells);
      cells = null;
      continue;
    }
    const cell = /^<(td|th)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>(.*)$/.exec(t);
    if (cell && cells) {
      // 셀 글은 같은 줄(`<td>글</td>`)이나 다음 줄들(`<td>` · 글 · `</td>`).
      let body = cell[3]!;
      if (body.endsWith(`</${cell[1]}>`)) body = body.slice(0, -`</${cell[1]}>`.length);
      else {
        const parts: string[] = body === "" ? [] : [body];
        while (++i < inner.length && inner[i]!.trim() !== `</${cell[1]}>`)
          parts.push(inner[i]!.trim());
        body = parts.join("\n");
      }
      const cellColor = attrsOf(cell[2] ?? "").get("color");
      cells.push(`${cellColor ? `\uE000${cellColor}\uE000` : ""}${body}`);
    }
  }
  return {
    k: "table",
    attrs: attrString([
      ["header-row", attrs.get("header-row")],
      ["header-column", attrs.get("header-column")],
    ]),
    rows,
    rowAttrs,
  };
}

/** 한 줄 태그(자기 닫힘 · 캡션) → v1 줄. */
function selfClosingV1(tag: string, attrs: Map<string, string>, caption: string): string {
  const source = attrs.get("source") ?? attrs.get("src") ?? "";
  const cap = caption === "" ? "" : inlineV1(caption);
  switch (tag) {
    case "p":
      return EMPTY_PARAGRAPH_V1;
    case "table-of-contents":
      return `<table_of_contents${attrString([["color", attrs.get("color")]])}/>`;
    case "audio":
    case "video":
    case "pdf":
    case "file":
    case "embed":
      return `<${tag} src="${source}">${cap}</${tag}>`;
    case "image":
      return `![${cap}](${source})`;
    case "bookmark":
      return `<bookmark source="${source}">${caption}</bookmark>`;
    case "page":
      return `<page url="${attrs.get("url") ?? ""}">${cap}</page>`;
    case "database":
      return `<database${attrString([
        ["url", attrs.get("url")],
        ["inline", attrs.get("inline")],
        ["data-source-url", attrs.get("data-source-url")],
      ])}>${cap}</database>`;
    case "synced-block-reference":
      return `<synced_block_reference url="${attrs.get("url") ?? ""}">\n</synced_block_reference>`;
    case "unknown":
    case "custom-block":
    default:
      return `<${tag}${attrString([...attrs])}/>`;
  }
}

/** v1 의 빈 문단. */
const EMPTY_PARAGRAPH_V1 = "<empty-block/>";

/** v2 블록 → v1 줄. */
function blocksToV1(blocks: readonly V2Block[], depth: number, ctx: ReadContext): string[] {
  const out: string[] = [];
  const ind = "\t".repeat(depth);
  for (const b of blocks) {
    switch (b.k) {
      case "para":
        out.push(
          `${ind}${escapeLeadingMarker(inlineV1(b.text)) || EMPTY_PARAGRAPH_V1}${colorAttr(b.color)}`,
          ...blocksToV1(b.children, depth + 1, ctx),
        );
        break;
      case "heading": {
        const attrs = [b.toggle ? 'toggle="true"' : "", b.color ? `color="${b.color}"` : ""].filter(
          Boolean,
        );
        const text = inlineV1(b.text);
        out.push(
          `${ind}${"#".repeat(b.level)}${text === "" ? "" : ` ${text}`}${attrs.length > 0 ? ` {${attrs.join(" ")}}` : ""}`,
          ...blocksToV1(b.children, depth + 1, ctx),
        );
        break;
      }
      case "item": {
        const todo = b.marker === "-" ? /^\[( |x)\] ?(.*)$/.exec(b.text) : null;
        const marker = todo ? `- [${todo[1]}]` : b.marker;
        out.push(
          `${ind}${withText(marker, escapeLeadingMarker(inlineV1(todo ? todo[2]! : b.text)))}${colorAttr(b.color)}`,
          ...blocksToV1(b.children, depth + 1, ctx),
        );
        break;
      }
      case "quote":
        out.push(
          `${ind}${withText(">", escapeLeadingMarker(inlineV1(b.text)))}${colorAttr(b.color)}`,
          ...blocksToV1(b.children, depth + 1, ctx),
        );
        break;
      case "toggle":
        out.push(
          `${ind}<details${b.color ? ` color="${b.color}"` : ""}>`,
          `${ind}<summary>${inlineV1(b.title)}</summary>`,
          ...blocksToV1(b.children, depth + 1, ctx),
          `${ind}</details>`,
        );
        break;
      case "container":
        if (b.tag === "#list") {
          out.push(...blocksToV1(b.children, depth, ctx));
          break;
        }
        out.push(
          `${ind}<${b.tag}${b.attrs}>`,
          ...blocksToV1(b.children, depth + 1, ctx),
          `${ind}</${b.tag}>`,
        );
        break;
      case "code":
        // 펜스 길이는 v2 그대로 — 몸통에 ``` 줄이 있으면 v2 는 더 긴 펜스를 낸다. v1 은 늘 ``` 이라 코드 범위를
        // 글만으로 가를 수 없었고(S-22) 그 뒤의 북마크 · 멘션을 코드 안으로 보았다(2026-12-04 실측).
        out.push(`${ind}${b.fence}${v1CodeLanguage(b.lang)}`, ...b.body, `${ind}${b.fence}`);
        break;
      case "equation":
        out.push(`${ind}$$`, ...b.body.map((l, i) => (i === 0 ? `${ind}${l}` : l)), `${ind}$$`);
        break;
      case "table": {
        out.push(`${ind}<table${b.attrs}>`);
        b.rows.forEach((row) => {
          out.push("<tr>");
          for (const cell of row) {
            const colored = /^\uE000([a-z_]+)\uE000([\s\S]*)$/.exec(cell);
            out.push(
              colored
                ? `<td color="${colored[1]}">${inlineV1(colored[2]!)}</td>`
                : `<td>${inlineV1(cell)}</td>`,
            );
          }
          out.push("</tr>");
        });
        out.push(`${ind}</table>`);
        break;
      }
      case "line": {
        const bookmark = /^<bookmark source="([^"]*)">([\s\S]*)<\/bookmark>$/.exec(b.v1);
        if (bookmark) {
          const url = bookmark[1]!;
          const caption = unescapeV2(bookmark[2]!.replace(/<[^>]+>/g, ""));
          const id = createHash("sha256")
            .update(`${url}\uE000${caption}`)
            .digest("hex")
            .slice(0, 32);
          ctx.bookmarks.set(id, { url, caption });
          out.push(
            `${ind}<unknown url="${NOTION_PAGE_URL_PREFIX}${ctx.pageId}#${id}" alt="bookmark"/>`,
          );
        } else out.push(`${ind}${b.v1}`);
        break;
      }
    }
  }
  return out;
}

/** 표지와 글 — 글이 비면 표지만(Notion v1 은 `- ` 이 아니라 `-` 를 낸다). */
function withText(marker: string, text: string): string {
  return text === "" ? marker : `${marker} ${text}`;
}

function colorAttr(color: string | undefined): string {
  return color ? ` {color="${color}"}` : "";
}

interface ReadContext {
  readonly pageId: string;
  readonly bookmarks: Map<string, { url: string; caption: string }>;
}

/** v2 → v1. `pageId` 는 북마크 자리 태그의 페이지 주소에 쓴다. */
export function nfmV2ToV1(v2: string, pageId: string): NfmV2Read {
  const ctx: ReadContext = { pageId: compactNotionId(pageId), bookmarks: new Map() };
  const lines = v2.replace(/\r\n/g, "\n").split("\n");
  return { nfm: blocksToV1(parseV2Blocks(lines), 0, ctx).join("\n"), bookmarks: ctx.bookmarks };
}

// ─── 보내기: v1 → v2 ───

/** v1 의 블록 속성(`{color="…" toggle="true"}`) — 줄 끝. `nfm-to-blocks.ts` 와 같은 규칙. */
const V1_BLOCK_ATTRS_RE = /[ \t]*\{((?:[ \t]*[A-Za-z][\w-]*="[^"]*")+)[ \t]*\}[ \t]*$/;
const V1_FENCE_RE = /^(`{3,})([^`]*)$/;
const V1_CONTAINER_RE =
  /^<(details|callout|columns|column|tabs|tab|table|synced_block|synced_block_reference|meeting-notes)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>[ \t]*$/;
const V1_HEADING_RE = /^(#{1,6})[ \t]+(\S.*)$/;
const V1_TODO_RE = /^[-*+][ \t]+\[([ xX])\](?:[ \t]+(.*))?$/;
const V1_BULLET_RE = /^[-*+](?:[ \t]+(.*))?$/;
const V1_NUMBERED_RE = /^(\d{1,9})\.(?:[ \t]+(.*))?$/;
const V1_QUOTE_RE = /^>[ \t]?(.*)$/;
const V1_DIVIDER_RE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const V1_PIPE_DELIMITER_RE = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?$/;
const V1_MEDIA_RE = /^<(video|audio|pdf|file|embed)\s+src="([^"]*)"[^>]*>(.*)<\/\1>[ \t]*$/;
/** 줄 안의 그림 — v2 는 문단 · 목록 항목 안의 그림을 거절한다(400, 실측). */
const V1_INLINE_IMAGE_RE = /!\[((?:\\.|[^\\\]])*)\]\(([^\s)]+)\)/g;

type V1Node =
  | {
      readonly t: "text";
      readonly kind: "para" | "bullet" | "numbered" | "todo" | "quote" | "heading";
      /** 목록 표지(`-` · `3.` · `- [x]`) 또는 제목 수준. */
      readonly marker: string;
      readonly text: string;
      readonly attrs: Map<string, string>;
      readonly children: V1Node[];
    }
  | { readonly t: "code"; readonly info: string; readonly body: string[] }
  | { readonly t: "equation"; readonly body: string[] }
  | {
      readonly t: "container";
      readonly name: string;
      readonly attrs: Map<string, string>;
      readonly lines: string[];
    }
  | { readonly t: "table"; readonly attrs: Map<string, string>; readonly lines: string[] }
  | { readonly t: "pipe"; readonly rows: string[][] }
  | { readonly t: "line"; readonly text: string };

const NESTS: ReadonlySet<string> = new Set(["para", "bullet", "numbered", "todo", "quote"]);

/** v1 줄 → 블록 나무. 들여쓰기가 더 깊으면 앞 블록의 자식(받을 수 있을 때만) — `nfm-to-blocks.ts` 의 규칙. */
function parseV1(lines: readonly string[]): V1Node[] {
  const roots: V1Node[] = [];
  const stack: Array<{ width: number; node: V1Node }> = [];
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i]!;
    if (/^[ \t]*$/.test(raw)) {
      i++;
      continue;
    }
    const width = /^[ \t]*/.exec(raw)![0].length;
    const { node, next } = v1Block(lines, i, width);
    i = next;
    while (stack.length > 0 && stack[stack.length - 1]!.width >= width) stack.pop();
    const parent = stack[stack.length - 1]?.node;
    if (parent && parent.t === "text") parent.children.push(node);
    else roots.push(node);
    if (node.t === "text" && (NESTS.has(node.kind) || node.attrs.get("toggle") === "true")) {
      stack.push({ width, node });
    }
  }
  return roots;
}

function v1Block(
  lines: readonly string[],
  i: number,
  width: number,
): { node: V1Node; next: number } {
  const raw = lines[i]!;
  const indent = raw.slice(0, width);
  const line = raw.slice(width);
  const fence = V1_FENCE_RE.exec(line);
  if (fence) {
    const closeRe = new RegExp(`^[ \\t]*\`{${fence[1]!.length},}[ \\t]*$`);
    let close = i + 1;
    while (close < lines.length && !closeRe.test(lines[close]!)) close++;
    return {
      node: {
        t: "code",
        info: fence[2]!.trim(),
        body: dedentAll(lines.slice(i + 1, close), indent),
      },
      next: close + 1,
    };
  }
  if (/^\$\$[ \t]*$/.test(line)) {
    let close = i + 1;
    while (close < lines.length && !/^\$\$[ \t]*$/.test(lines[close]!.trimStart())) close++;
    return {
      node: { t: "equation", body: dedentAll(lines.slice(i + 1, close), indent) },
      next: close + 1,
    };
  }
  if (
    line.startsWith("|") &&
    i + 1 < lines.length &&
    V1_PIPE_DELIMITER_RE.test(lines[i + 1]!.trim())
  ) {
    const rows = [v1PipeCells(line)];
    let next = i + 2;
    while (next < lines.length && lines[next]!.trimStart().startsWith("|"))
      rows.push(v1PipeCells(lines[next++]!));
    return { node: { t: "pipe", rows }, next };
  }
  const container = V1_CONTAINER_RE.exec(line);
  if (container) {
    const name = container[1]!;
    const close = v1CloseOf(lines, name, i + 1);
    const attrs = attrsOf(container[2] ?? "");
    const inner = lines.slice(i + 1, close);
    const node: V1Node =
      name === "table"
        ? { t: "table", attrs, lines: inner }
        : { t: "container", name, attrs, lines: inner };
    return { node, next: Math.min(close + 1, lines.length) };
  }
  return { node: v1Single(line), next: i + 1 };
}

function v1CloseOf(lines: readonly string[], name: string, from: number): number {
  const open = new RegExp(`^<${name}(?:\\s[^>]*)?>[ \\t]*$`);
  let depth = 1;
  for (let k = from; k < lines.length; k++) {
    const line = lines[k]!.trim();
    const fence = V1_FENCE_RE.exec(line);
    if (fence) {
      const closeRe = new RegExp(`^[ \\t]*\`{${fence[1]!.length},}[ \\t]*$`);
      k++;
      while (k < lines.length && !closeRe.test(lines[k]!)) k++;
      continue;
    }
    if (open.test(line)) depth++;
    else if (line === `</${name}>` && --depth === 0) return k;
  }
  return lines.length;
}

/** 펜스의 들여쓰기는 몸통이 모두 그 들여쓰기일 때만 걷는다(Notion 실측, `nfm-to-blocks.ts`). */
function dedentAll(lines: readonly string[], indent: string): string[] {
  if (indent === "") return [...lines];
  const all = lines.every((l) => /^[ \t]*$/.test(l) || l.startsWith(indent));
  return all ? lines.map((l) => l.slice(Math.min(indent.length, l.length))) : [...lines];
}

/** GFM 표 한 행의 칸 — `\|` 는 칸을 가르지 않는다(`nfm-to-blocks.ts` 와 같다). */
function v1PipeCells(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  const body = line.trim().replace(/^\|/, "");
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "\\" && i + 1 < body.length) {
      cell += c + body[++i];
    } else if (c === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += c;
  }
  if (cell.trim() !== "") cells.push(cell.trim());
  return cells;
}

function v1Single(line: string): V1Node {
  const text = (
    kind: Extract<V1Node, { t: "text" }>["kind"],
    marker: string,
    content: string,
  ): V1Node => {
    const m = V1_BLOCK_ATTRS_RE.exec(content);
    return {
      t: "text",
      kind,
      marker,
      text: m ? content.slice(0, m.index) : content,
      attrs: m ? attrsOf(m[1]!) : new Map(),
      children: [],
    };
  };
  if (V1_DIVIDER_RE.test(line.trimEnd())) return { t: "line", text: "---" };
  const heading = V1_HEADING_RE.exec(line);
  if (heading) return text("heading", String(Math.min(heading[1]!.length, 4)), heading[2]!);
  const todo = V1_TODO_RE.exec(line);
  if (todo) return text("todo", `- [${todo[1] === " " ? " " : "x"}]`, todo[2] ?? "");
  const bullet = V1_BULLET_RE.exec(line);
  if (bullet) return text("bullet", "-", bullet[1] ?? "");
  const numbered = V1_NUMBERED_RE.exec(line);
  if (numbered) return text("numbered", `${numbered[1]}.`, numbered[2] ?? "");
  // 빈 문단도 자식을 가진다.
  if (line.trimEnd() === EMPTY_PARAGRAPH_V1) return text("para", "", "");
  const quote = V1_QUOTE_RE.exec(line);
  if (quote) return text("quote", ">", quote[1] ?? "");
  if (
    /^<[a-z][\w-]*(\s[^>]*)?\/>[ \t]*$/.test(line) ||
    /^<(page|database|bookmark)\s[^>]*>.*<\/\1>[ \t]*$/.test(line)
  ) {
    return { t: "line", text: line.trimEnd() };
  }
  if (V1_MEDIA_RE.test(line) || /^!\[(?:\\.|[^\\\]])*\]\([^\s)]+\)[ \t]*$/.test(line)) {
    return { t: "line", text: line.trimEnd() };
  }
  return text("para", "", line);
}

// ─── v1 인라인 → v2 인라인 ───

const DATE_ATTR_V2: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(DATE_ATTR_V1).map(([v2, v1]) => [v1, v2]),
);

/** 코드 조각(`` `…` ``) 밖에만 `fn` 을 적용한다. */
function outsideCode(text: string, fn: (part: string) => string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const tick = findUnescaped(text, "`", i);
    if (tick < 0) break;
    const run = /^`+/.exec(text.slice(tick))![0];
    // 인라인 수식 `$\`x\`$` 은 코드가 아니다 — 아래에서 다룬다.
    const close = text.indexOf(run, tick + run.length);
    if (close < 0) break;
    out += fn(text.slice(i, tick)) + text.slice(tick, close + run.length);
    i = close + run.length;
  }
  return out + fn(text.slice(i));
}

function findUnescaped(text: string, ch: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === ch) return i;
  }
  return -1;
}

/** v1 글에서 태그로 읽는 인라인 태그 — 나머지 `<` 는 v1 에서 글자다. */
const V1_INLINE_TAG_RE = /^<\/?(?:span|br|mention-[a-z-]+|unknown_mention)(?=[\s/>])/;

/**
 * v1 은 글자로 두지만 v2 는 문법으로 읽는 것을 escape 한다(2026-12-04 실측): 모르는 태그(`<details>` · `<tab>` —
 * v2 는 «`<tab>` 은 `<tabs>` 안에» · «닫지 않은 `<p>`» 로 본문 전체를 거절했다), 수식이 아닌 `$`(v1 이 수식으로
 * 읽은 것은 {@link maskV1Math} 가 먼저 뺀다), HTML 글자 참조(`&amp;` — v2 는 `&` 로 푼다).
 */
function escapeV2Only(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\" && i + 1 < text.length) {
      out += c + text[++i];
    } else if (c === "<" && !V1_INLINE_TAG_RE.test(text.slice(i))) {
      out += "\\<";
    } else if (c === "$") {
      out += "\\$";
    } else if (c === "&" && /^&#?[A-Za-z0-9]+;/.test(text.slice(i))) {
      out += "\\&";
    } else out += c;
  }
  return out;
}

/** 글자 · 숫자 · `_` — v1 은 이 글자에 붙은 `$` 를 수식의 시작 · 끝으로 보지 않는다(한글은 붙어도 된다). */
const V1_MATH_WORD_RE = /[A-Za-z0-9_]/;

/**
 * v1 이 수식으로 읽는 맨 `$x$` · `$$x$$` 를 `mask` 로 바꾼다 — v2 는 규칙이 느슨해 같은 글을 다른 곳에서 수식으로 읽는다
 * (`a $ b $` · `a$x$` · `$x$y` · `$5, then $x$` 는 v1 에서 글자, v2 에서 수식). 2026-12-04 실측한 v1 의 규칙:
 *  - 여는 `$` 앞은 영문 · 숫자 · `_` 가 아니고 뒤는 빈칸이 아니다
 *  - 닫는 `$` 는 바로 다음 `$` 다 — 그 앞이 빈칸이거나 뒤가 영문 · 숫자 · `_` 면 닫지 못하고, 연 `$` 는 글자로 남는다
 *  - `$$x$$` 도 수식이다
 * 나머지 `$` 는 {@link escapeV2Only} 가 escape 한다.
 */
function maskV1Math(text: string, mask: (expr: string) => string): string {
  let out = "";
  let i = 0;
  const word = (ch: string | undefined) => ch !== undefined && V1_MATH_WORD_RE.test(ch);
  while (i < text.length) {
    const c = text[i]!;
    if (c === "\\") {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c !== "$" || word(text[i - 1])) {
      out += c;
      i += 1;
      continue;
    }
    const double = text[i + 1] === "$";
    const mark = double ? "$$" : "$";
    const from = i + mark.length;
    const close = text.indexOf(mark, from);
    const expr = close < 0 ? "" : text.slice(from, close);
    const closes =
      close > from &&
      !/\s/.test(text[from]!) &&
      !/\s/.test(text[close - 1]!) &&
      !word(text[close + mark.length]) &&
      !(double && expr.includes("$"));
    if (closes) {
      out += mask(expr);
      i = close + mark.length;
    } else {
      out += mark;
      i = from;
    }
  }
  return out;
}

function inlineV2(v1: string): string {
  // 인라인 수식 먼저 — 몸통이 백틱이라 코드 조각으로 읽히지 않게.
  // 자리표 — 글에 나오지 않는 사용자 영역 글자(U+E000).
  const maths: string[] = [];
  const masked = v1.replace(/\$`([^`]*)`\$/g, (_m, expr: string) => {
    maths.push(expr);
    return `\uE000${maths.length - 1}\uE000`;
  });
  const done = outsideCode(masked, (part) =>
    escapeV2Only(
      maskV1Math(part, (expr) => {
        maths.push(expr);
        return `\uE000${maths.length - 1}\uE000`;
      }),
    )
      // `\<br>` 은 글자다.
      .replace(/\\[\s\S]|<br\s*\/?>/g, (m) => (m.startsWith("\\") ? m : "<br />"))
      .replace(
        /<mention-(page|database|data-source|agent|user)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*(?:\/>|>((?:\\.|[^<])*)<\/mention-\1>)/g,
        (_m, kind: string, attrSource: string, label: string | undefined) => {
          const url = attrsOf(attrSource).get("url") ?? "";
          const type = kind === "database" ? ' type="database"' : "";
          return label === undefined || label === ""
            ? `<mention url="${url}"${type} />`
            : `<mention url="${url}"${type}>${label}</mention>`;
        },
      )
      .replace(/<mention-date((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*\/>/g, (_m, attrSource: string) => {
        const parts = [...attrsOf(attrSource)].map(([k, v]) => [DATE_ATTR_V2[k] ?? k, v] as const);
        return `<date${attrString(parts)} />`;
      })
      .replace(
        /<span((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>([\s\S]*?)<\/span>/g,
        (_m, attrSource: string, body: string) => {
          const attrs = attrsOf(attrSource);
          const inner = attrs.get("underline") === "true" ? `<u>${body}</u>` : body;
          const color = attrs.get("color");
          return color ? `<span color="${color}">${inner}</span>` : inner;
        },
      ),
  );
  return done.replace(/\uE000(\d+)\uE000/g, (_m, n: string) => `$${maths[Number(n)]}$`);
}

// ─── 블록 → v2 ───

export interface NfmV2WriteContext {
  /**
   * 북마크 자리 태그(`<unknown … alt="bookmark"/>`)의 블록 id → 북마크. v2 는 그 태그를 «새로 만들 수 없는 블록»
   * 으로 거절한다 — 북마크는 v2 에서 `<bookmark source>` 이고, 그렇게 보내면 Notion 이 있던 블록을 남긴다
   * (2026-12-04 실측: 교체 뒤 블록 id 가 그대로).
   */
  readonly bookmarkOf?: (
    blockId: string,
  ) => { readonly url: string; readonly caption: string } | undefined;
}

type WriteContext = NfmV2WriteContext;

/** 블록들 → v2 덩어리(블록마다 줄 묶음). 덩어리 사이는 빈 줄이다. */
function nodesToV2(nodes: readonly V1Node[], ctx: WriteContext): string[][] {
  const out: string[][] = [];
  for (const node of nodes) out.push(...nodeToV2(node, ctx));
  return out;
}

function joinChunks(chunks: readonly string[][]): string[] {
  const out: string[] = [];
  chunks.forEach((chunk, i) => {
    if (i > 0) out.push("");
    out.push(...chunk);
  });
  return out;
}

/** 덩어리를 감싸는 태그 — 첫 줄이 블록의 글, 빈 줄 뒤가 자식. */
function wrapped(
  open: string,
  close: string,
  head: string | null,
  children: readonly string[][],
): string[] {
  const body = joinChunks(children);
  // 빈 글은 `<p />` — 그러지 않으면 첫 자식이 블록의 글로 읽힌다(Notion v2 도 이렇게 낸다).
  if (head === "") head = "<p />";
  return [
    open,
    ...(head === null ? [] : [head]),
    ...(head !== null && body.length > 0 ? [""] : []),
    ...body,
    close,
  ];
}

function nodeToV2(node: V1Node, ctx: WriteContext): string[][] {
  switch (node.t) {
    case "code": {
      const longest = Math.max(2, ...node.body.map((l) => /^`*/.exec(l.trim())![0].length));
      const fence = "`".repeat(longest + 1);
      return [[`${fence}${node.info}`, ...node.body, fence]];
    }
    case "equation":
      return [["$$", ...node.body, "$$"]];
    case "pipe":
      return [
        tableV2(
          new Map([["header-row", "true"]]),
          node.rows.map((cells) => cells.map((c) => ({ attrs: "", text: c }))),
        ),
      ];
    case "table":
      return [tableV2(node.attrs, v1TableRows(node.lines))];
    case "line":
      return [[lineV2(node.text, ctx)]];
    case "container":
      return [containerV2(node, ctx)];
    case "text":
      return textV2(node, ctx);
  }
}

function v1TableRows(lines: readonly string[]): Array<Array<{ attrs: string; text: string }>> {
  const inner = lines.join("\n");
  return [...inner.matchAll(/<tr(?:\s[^>]*)?>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...row[1]!.matchAll(/<td((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>([\s\S]*?)<\/td>/g)].map(
      (cell) => ({
        attrs: cell[1] ?? "",
        text: cell[2]!,
      }),
    ),
  );
}

function tableV2(
  attrs: Map<string, string>,
  rows: ReadonlyArray<ReadonlyArray<{ attrs: string; text: string }>>,
): string[] {
  const out = [
    `<table${attrString([
      ["header-row", attrs.get("header-row")],
      ["header-column", attrs.get("header-column")],
    ])}>`,
  ];
  for (const row of rows) {
    out.push("<tr>");
    for (const cell of row) out.push(`<td${cell.attrs}>${inlineV2(cell.text)}</td>`);
    out.push("</tr>");
  }
  out.push("</table>");
  return out;
}

function lineV2(line: string, ctx: WriteContext): string {
  if (line === "---") return "---";
  const toc = /^<table_of_contents((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*\/>$/.exec(line);
  if (toc)
    return `<table-of-contents${attrString([["color", attrsOf(toc[1] ?? "").get("color")]])} />`;
  const media = V1_MEDIA_RE.exec(line);
  if (media) {
    const caption = media[3]!.trim();
    return caption === ""
      ? `<${media[1]} source="${media[2]}" />`
      : `<${media[1]} source="${media[2]}">${inlineV2(caption)}</${media[1]}>`;
  }
  const unknown = /^<unknown((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*\/>$/.exec(line);
  if (unknown) {
    const attrs = attrsOf(unknown[1] ?? "");
    const blockId = /#([0-9a-fA-F-]{32,36})$/.exec(attrs.get("url") ?? "")?.[1];
    const bookmark =
      attrs.get("alt") === "bookmark" && blockId
        ? ctx.bookmarkOf?.(compactNotionId(blockId))
        : undefined;
    if (bookmark) return bookmarkV2(bookmark.url, escapeCaption(bookmark.caption));
    return line;
  }
  // 볼트의 링크로 다시 만드는 북마크(`unknown-tag-fallback.ts`) — 캡션은 이미 escape 했다.
  const fallback = /^<bookmark((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>(.*)<\/bookmark>$/.exec(line);
  if (fallback) return bookmarkV2(attrsOf(fallback[1] ?? "").get("url") ?? "", fallback[2]!);
  const child = /^<(page|database)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*>(.*)<\/\1>$/.exec(line);
  if (child) return `<${child[1]}${child[2]}>${inlineV2(child[3]!)}</${child[1]}>`;
  return line;
}

function bookmarkV2(url: string, caption: string): string {
  return caption === ""
    ? `<bookmark source="${url}" />`
    : `<bookmark source="${url}">${caption}</bookmark>`;
}

/** 북마크 캡션 글자 — Notion 은 캡션을 마크다운으로 읽는다. */
function escapeCaption(caption: string): string {
  return caption.replace(CAPTION_ESCAPED_CHAR_RE, "\\$&");
}

function containerV2(node: Extract<V1Node, { t: "container" }>, ctx: WriteContext): string[] {
  const color = node.attrs.get("color");
  switch (node.name) {
    case "details": {
      const first = node.lines.findIndex((l) => l.trim() !== "");
      const summary =
        first >= 0 ? /^<summary>(.*)<\/summary>[ \t]*$/.exec(node.lines[first]!.trim()) : null;
      const rest = summary ? node.lines.slice(first + 1) : node.lines;
      return wrapped(
        `<toggle${attrString([["color", color]])}>`,
        "</toggle>",
        inlineV2(summary?.[1] ?? ""),
        nodesToV2(parseV1(rest), ctx),
      );
    }
    case "synced_block":
      return wrapped(
        `<synced-block${attrString([["url", node.attrs.get("url")]])}>`,
        "</synced-block>",
        null,
        nodesToV2(parseV1(node.lines), ctx),
      );
    case "synced_block_reference":
      return [`<synced-block-reference${attrString([["url", node.attrs.get("url")]])} />`];
    case "meeting-notes":
      // 여는 태그만 — Notion 이 회의록을 내용째 둔다(P29 · `meeting-notes.ts`).
      return [
        `<meeting-notes${attrString([
          ["view-url", node.attrs.get("readOnlyViewMeetingNoteUrl") ?? node.attrs.get("view-url")],
        ])} />`,
      ];
    default: {
      const attrSource = attrString([...node.attrs]);
      return wrapped(
        `<${node.name}${attrSource}>`,
        `</${node.name}>`,
        null,
        nodesToV2(parseV1(node.lines), ctx),
      );
    }
  }
}

/** 글 블록. 문단 · 목록 안의 그림은 그 뒤 블록으로 뺀다. */
function textV2(node: Extract<V1Node, { t: "text" }>, ctx: WriteContext): string[][] {
  const images: string[] = [];
  // 코드 속 `![…](…)` 은 그림이 아니다.
  let text = maskCode(node.text);
  if (
    node.kind !== "heading" &&
    text.replace(V1_INLINE_IMAGE_RE, "").trim() !== "" &&
    V1_INLINE_IMAGE_RE.test(text)
  ) {
    text = text
      .replace(V1_INLINE_IMAGE_RE, (m) => {
        images.push(m);
        return "";
      })
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }
  V1_INLINE_IMAGE_RE.lastIndex = 0;
  const own = textBlockV2(node, inlineV2(unmaskCode(text)), nodesToV2(node.children, ctx));
  return [own, ...images.map((img) => [img])];
}

/**
 * 블록 표지로 시작하는 글을 escape 한다.
 * - 보낼 때 — 인용 · 목록 항목. v1 은 `> - 항목` 을 «글이 `- 항목` 인 인용» 으로 읽지만 v2 는 인용 안의 목록으로 읽는다(실측).
 * - 받을 때 — 문단 · 인용 · 목록 항목. Notion 에서 글자인 `# 글` · `- 글` · `---` 이 볼트에서 제목 · 목록 · 구분선이 되지 않게(2026-12-22 실측).
 */
export function escapeLeadingMarker(text: string): string {
  return text
    .replace(/^(?=([-_])(?:[ \t]*\1){2,}[ \t]*$)/, "\\")
    .replace(/^([-+*]|#{1,6}|>)(?=[ \t]|$)/, "\\$1")
    .replace(/^(\d{1,9})([.)])(?=[ \t]|$)/, "$1\\$2");
}

function textBlockV2(
  node: Extract<V1Node, { t: "text" }>,
  rawText: string,
  children: readonly string[][],
): string[] {
  const color = node.attrs.get("color");
  const text =
    node.kind === "para" || node.kind === "heading" ? rawText : escapeLeadingMarker(rawText);
  const colorAttrs = attrString([["color", color]]);
  switch (node.kind) {
    case "heading": {
      const level = Number(node.marker);
      if (node.attrs.get("toggle") === "true") {
        return wrapped(`<toggle heading="h${level}"${colorAttrs}>`, "</toggle>", text, children);
      }
      return color
        ? [`<h${level}${colorAttrs}>`, text, `</h${level}>`]
        : [`${"#".repeat(level)} ${text}`];
    }
    case "para":
      if (!color && children.length === 0) return [text === "" ? "<p />" : text];
      return wrapped(`<p${colorAttrs}>`, "</p>", text, children);
    case "quote":
      if (!color && children.length === 0) return [text === "" ? ">" : `> ${text}`];
      return wrapped(`<quote${colorAttrs}>`, "</quote>", text, children);
    case "bullet":
    case "numbered":
    case "todo": {
      // 글도 자식도 없는 항목은 태그로 — 본문 · 컨테이너의 끝에 온 `-` · `- [ ]` 는 Notion 이 버린다(2026-12-22 실측).
      const empty = text === "" && children.length === 0;
      if (node.kind === "todo" && (color || text === "")) {
        // `<ul>` 안의 `<todo>` 는 400 이다 — 할 일은 태그 하나로 선다(같은 날 실측).
        const checked = node.marker.includes("x") ? "true" : "false";
        const open = `<todo checked="${checked}"${colorAttrs}>`;
        return empty ? [`${open}</todo>`] : wrapped(open, "</todo>", text, children);
      }
      if (color || text === "") {
        // 글이 없고 자식만 있으면 첫 자식이 항목의 글로 읽힌다 — 태그 안에 빈 글(`<p />`)을 적는다.
        const list = node.kind === "numbered" ? "ol" : "ul";
        const start =
          node.kind === "numbered" && node.marker !== "1."
            ? ` start="${node.marker.slice(0, -1)}"`
            : "";
        const item = empty
          ? [`<li${colorAttrs}></li>`]
          : wrapped(`<li${colorAttrs}>`, "</li>", text, children);
        return [`<${list}${start}>`, ...item, `</${list}>`];
      }
      const pad = " ".repeat(node.kind === "numbered" ? node.marker.length + 1 : 2);
      // 항목 바로 밑의 글은 항목의 글에 이어지는 줄로 읽힌다 — 목록이 아닌 첫 자식은 빈 줄로 뗀다(2026-12-22 실측).
      const nested = LIST_RE.test(children[0]?.[0] ?? "-");
      return [
        `${node.marker} ${text}`,
        ...(nested ? [] : [""]),
        ...joinChunks(children).map((l) => (l === "" ? "" : pad + l)),
      ];
    }
  }
}

/** v1 → v2. 우리 변환기가 만든 v1(Notion 의 v1 과 같은 모양)을 받는다. */
export function nfmV1ToV2(v1: string, ctx: WriteContext = {}): string {
  const lines = v1.replace(/\r\n/g, "\n").split("\n");
  return joinChunks(nodesToV2(parseV1(lines), ctx)).join("\n");
}
