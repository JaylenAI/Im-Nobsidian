/**
 * Obsidian 인용 하나 = Notion 인용 하나 (P30, ADR-073).
 *
 * - 볼트: 이어진 `>` 줄이 인용 하나다. 안에 문단 · 목록 · 표 · 수식 · 코드 · 겹인용이 온다. 빈 줄로 띄우면 따로 된 인용이다
 * - Notion: 인용은 글(첫 문단)과 자식 블록이다. 글 속 줄바꿈은 `<br>`, 자식은 인용 줄 아래 탭 한 단계 들인 줄이다
 *
 * 예전에는 `>` 한 줄을 인용 블록 하나로 보냈다 — 목록 · 표 · 수식이 든 인용이 Notion 에서 글자뿐인 인용 여럿이 됐고, 새
 * 볼트는 그 글자를 받았다(실볼트 533개 · 352노트).
 *
 * 콜아웃 본문의 변환(들여쓰기 · 표 · 코드 · 겹친 컨테이너)은 이미 있으므로 다시 만들지 않는다. 여러 블록이 든 인용은 변환하는
 * 동안 콜아웃의 한 종류({@link QUOTE_KIND})로 두고 맨 끝에 인용으로 되돌린다.
 *
 * ```
 * push  `> 앞` `> - 목록`  → foldQuotes → `> [!imnquote]` … → 콜아웃 변환 → `<callout quote="true">` … → calloutsToQuotes → `> 앞` + 자식
 * pull  `> 앞` + 자식      → quotesToCallouts → `<callout quote="true">` … → 콜아웃 변환 → `> [!imnquote]` … → unfoldQuotes → `> 앞` `>` `> - 목록`
 * ```
 */
import { MARKER_BRAND_RE, MEDIA_PLACEHOLDER_HEAD } from "../constants/markers.js";
import { maskText } from "./code-mask.js";
import { classifyContainerLines, containerBlockEnds } from "./container-indent.js";
import { startsWithParagraph } from "./nfm-to-blocks.js";
import { spaceBlocks } from "./post-processors/block-spacer.js";
import {
  closesCodeFence,
  codeLineMask,
  indentedCodeLineMask,
  LIST_MARKER_SOURCE,
  MATH_FENCE_RE,
  openCodeFence,
} from "../utils/md-regions.js";

/** 변환하는 동안만 쓰는 콜아웃 종류 — 볼트에도 Notion 에도 나가지 않는다. */
export const QUOTE_KIND = "imnquote";
const QUOTE_HEAD = `[!${QUOTE_KIND}]`;
/** 그 종류의 콜아웃 태그 — 변환하는 동안만. */
export const QUOTE_CALLOUT_ATTR = ' quote="true"';
const QUOTE_CALLOUT_OPEN_RE = /^([\t ]*)<callout quote="true">[\t ]*$/;
const CALLOUT_OPEN_RE = /^[\t ]*<callout(?=[\s>])[^>]*>[\t ]*$/;
const CALLOUT_CLOSE_RE = /^[\t ]*<\/callout>[\t ]*$/;

/** 줄머리에서 블록이 되는 태그 — Notion 의 블록과 HTML 블록(CommonMark). 나머지(`<u>` · `<small>` …)는 글이다. */
const BLOCK_TAG_SOURCE =
  "callout|details|summary|columns?|tabs?|table|thead|tbody|tfoot|colgroup|col|tr|td|th|synced_block(?:_reference)?|page|database" +
  "|bookmark|embed|file|audio|video|pdf|image|img|unknown|custom_block|empty-block|table_of_contents|meeting-notes|iframe|div|p|ul|ol|li" +
  "|h[1-6]|hr|pre|blockquote|section|article|figure|figcaption|center|script|style|quote|todo|toggle";
/**
 * 앞뒤 줄과 `<br>` 로 이어도 되는 글 줄 — 저마다 블록이 되는 줄(목록 · 제목 · 표 · 펜스 · 수식 · 겹인용 · 콜아웃 머리 ·
 * 구분선 · 임베드 `![[…]]` `![](…)` · 줄머리 블록 태그)이나 `%%` 주석 · 보존 마커를 품은 줄이 아니다. 임베드는 미디어 블록이
 * 되고, 마커는 제 줄에서 지워지거나 되살아난다.
 */
const JOINABLE_TEXT_RE = new RegExp(
  String.raw`^(?!${LIST_MARKER_SOURCE}(?:[ \t]|$)|#{1,6}(?:[ \t]|$)|\||\`{3}|~~~|\$\$|>|\[!|!\[` +
    String.raw`|(?:[-*_][ \t]*){3,}$|</?(?:${BLOCK_TAG_SOURCE})(?=[\s/>]))(?!.*%%)\S`,
);
/** 글 꾸밈을 나르는 짝 마커(밑줄 · 색 · 멘션) — 글 속에 있고 제 줄에서 지워지지 않는다. */
const INLINE_MARKER_RE = new RegExp(
  String.raw`%%${MARKER_BRAND_RE}:(?:underline|color:[^%]*|mention-[^%]*)%%|%%/(?:underline|color|mention)%%`,
  "g",
);
const isJoinable = (line: string): boolean =>
  JOINABLE_TEXT_RE.test(line.replace(INLINE_MARKER_RE, "") || line);

/** 저마다 블록이 되는 줄 — 인용에 이 줄 하나만 있어도 자식 블록이다. */
const BLOCK_LINE_RE = new RegExp(
  String.raw`^(?:${LIST_MARKER_SOURCE}(?:[ \t]|$)|#{1,6}[ \t]|\`{3}|~~~|\$\$[ \t]*$|>|!\[|(?:[-*_][ \t]*){3,}$)`,
);

const QUOTE_LINE_RE = /^([ \t]*)>/;
/** 콜아웃 · 토글 머리 — `>` 를 뗀 줄. */
const CALLOUT_HEAD_RE = /^\s*\[![^\][]*\]/;
const MEDIA_LINE_RE = new RegExp(`^[ \\t]*${MEDIA_PLACEHOLDER_HEAD}`);
const BR_RE = /<br\s*\/?>/;

// ─── push ───

/** push — 인용마다 줄을 잇고, 여러 블록이 든 인용은 {@link QUOTE_KIND} 콜아웃으로. 콜아웃 안의 인용도 같다. */
export function foldQuotes(content: string): string {
  if (!content.includes(">")) return content;
  // 들여쓴 코드의 `>` 는 글이다 — 뒤의 콜아웃 변환이 머리로 읽지 않게 가린다({@link unmaskCode} 가 되돌린다).
  const code = indentedCodeLineMask(content);
  const lines = content
    .split("\n")
    .map((line, i) => (code[i] && QUOTE_LINE_RE.test(line) ? maskText(line) : line));
  return foldLines(lines).join("\n");
}

function foldLines(lines: readonly string[]): string[] {
  const opaque = opaqueLines(lines);
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const lead = opaque[i] ? undefined : QUOTE_LINE_RE.exec(lines[i]!)?.[1];
    if (lead === undefined) {
      out.push(lines[i]!);
      i += 1;
      continue;
    }
    let end = i + 1;
    while (end < lines.length && !opaque[end] && lines[end]!.startsWith(`${lead}>`)) end += 1;
    out.push(...foldRun(lines.slice(i, end), lead));
    i = end;
  }
  return out;
}

/**
 * 이어진 인용 줄 하나 — 콜아웃 머리가 있으면 거기부터는 콜아웃이다(콜아웃 변환이 그렇게 읽는다). 첨부 자리표시자
 * (`> 📎 … %%…%%`)는 저마다 인용 하나다 — 올린 뒤 그 블록을 이미지 · 파일로 바꾼다.
 */
function foldRun(run: readonly string[], lead: string): string[] {
  const media = run.findIndex((line) => MEDIA_LINE_RE.test(line));
  if (media >= 0 && !CALLOUT_HEAD_RE.test(run[0]!.slice(lead.length + 1))) {
    const before = run.slice(0, media);
    const after = run.slice(media + 1);
    return [
      ...(before.length > 0 ? foldRun(before, lead) : []),
      run[media]!,
      ...(after.length > 0 ? foldRun(after, lead) : []),
    ];
  }
  const bodies = run.map((line) => line.slice(lead.length + 1).replace(/^ /, ""));
  const opaque = opaqueLines(bodies);
  const head = bodies.findIndex((body, k) => !opaque[k] && CALLOUT_HEAD_RE.test(body));
  const quote = foldQuote(bodies.slice(0, head < 0 ? bodies.length : head), lead);
  if (head < 0) return quote;
  const inner = bodies.slice(head + 1);
  const folded = foldLines(inner);
  return [...quote, ...quoted([bodies[head]!.trimStart(), ...folded], lead)];
}

function foldQuote(bodies: readonly string[], lead: string): string[] {
  if (bodies.length === 0) return [];
  const blocks = joinParagraphs(closeFences(bodies));
  while (blocks.length > 0 && blocks[0] === "") blocks.shift();
  while (blocks.length > 0 && blocks[blocks.length - 1] === "") blocks.pop();
  if (blocks.length === 0) return [`${lead}>`];
  if (blocks.length === 1 && !BLOCK_LINE_RE.test(blocks[0]!)) return quoted(blocks, lead);
  return quoted([QUOTE_HEAD, ...foldLines(blocks)], lead);
}

/** 인용 안에서 닫히지 않은 코드 펜스는 인용이 끝나는 데서 닫힌다(CommonMark) — 닫아 두지 않으면 뒤 글을 삼킨다. */
function closeFences(bodies: readonly string[]): readonly string[] {
  let open: ReturnType<typeof openCodeFence> = null;
  let bar = "";
  for (const line of bodies) {
    if (open !== null) {
      if (closesCodeFence(line, open)) open = null;
      continue;
    }
    open = openCodeFence(line);
    if (open !== null) bar = /`{3,}|~{3,}/.exec(line)![0];
  }
  return open === null ? bodies : [...bodies, bar];
}

/** 빈 줄 없이 이은 글 줄을 `<br>` 로 한 문단에. */
function joinParagraphs(lines: readonly string[]): string[] {
  const opaque = opaqueLines(lines);
  const out: string[] = [];
  let open = false;
  lines.forEach((line, i) => {
    // 문단에 이어지는 줄과 인용의 첫 줄은 앞 공백이 뜻이 없다(CommonMark) — 목록 아래의 들여쓴 글은 항목의 자식이라 둔다.
    const loose = open || out.every((done) => done === "");
    const own = loose && !opaque[i] ? line.trimStart() : line;
    const text = !opaque[i] && isJoinable(own);
    if (text && open) out[out.length - 1] += `<br>${own}`;
    else if (text) out.push(own);
    else out.push(line.trim() === "" && !opaque[i] ? "" : line);
    open = text;
  });
  return out;
}

const quoted = (bodies: readonly string[], lead: string): string[] =>
  bodies.map((body) => (body === "" ? `${lead}>` : `${lead}> ${body}`));

/** 이 깊이에서 코드 · 수식인 줄 — 그 안의 `>` 는 글이다. 인용 안의 펜스는 그 인용을 벗길 때 본다. */
function opaqueLines(lines: readonly string[]): boolean[] {
  const mask = indentedCodeLineMask(lines.join("\n"));
  for (let i = 0; i < lines.length; i++) {
    const fence = openCodeFence(lines[i]!);
    const math = !fence && MATH_FENCE_RE.test(lines[i]!);
    if (!fence && !math) continue;
    let end = i + 1;
    const closes = (line: string) =>
      fence ? closesCodeFence(line, fence) : MATH_FENCE_RE.test(line);
    while (end < lines.length && !closes(lines[end]!)) end += 1;
    // 짝 없는 `$$` 는 글이다. 닫히지 않은 코드는 끝까지 코드다.
    if (math && end === lines.length) continue;
    for (let k = i; k <= Math.min(end, lines.length - 1); k++) mask[k] = true;
    i = end;
  }
  return mask;
}

/** push 의 끝 — `<callout quote="true">` 를 Notion 의 인용(글 + 자식)으로. 첫 블록이 문단이면 그것이 인용의 글이다. */
export function calloutsToQuotes(nfm: string): string {
  if (!nfm.includes(QUOTE_CALLOUT_ATTR)) return nfm;
  const lines = nfm.split("\n");
  const kinds = classifyContainerLines(lines);
  const dropped = new Set<number>();
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (dropped.has(i)) return;
    const open = kinds[i] === "prose" ? QUOTE_CALLOUT_OPEN_RE.exec(line) : null;
    if (!open) {
      out.push(line);
      return;
    }
    const close = closeOf(lines, kinds, i);
    dropped.add(close);
    let first = i + 1;
    while (first < close && lines[first]!.trim() === "") first += 1;
    const body = lines.slice(first, close);
    // 글이 빈 인용의 첫 자식 문단 — pull 이 앞에 둔 빈 블록이다({@link quotesToCallouts}).
    if (/^[\t ]*<empty-block\/>[\t ]*$/.test(body[0] ?? "") && startsWithParagraph(body.slice(1))) {
      dropped.add(first);
      out.push(`${open[1]!}>`);
    } else if (startsWithParagraph(body)) {
      dropped.add(first);
      out.push(`${open[1]!}> ${lines[first]!.trim()}`);
    } else {
      out.push(`${open[1]!}>`);
    }
  });
  return out.join("\n");
}

function closeOf(lines: readonly string[], kinds: readonly string[], open: number): number {
  let depth = 0;
  for (let k = open; k < lines.length; k++) {
    if (kinds[k] !== "prose") continue;
    if (CALLOUT_OPEN_RE.test(lines[k]!)) depth += 1;
    else if (CALLOUT_CLOSE_RE.test(lines[k]!) && --depth === 0) return k;
  }
  return lines.length;
}

// ─── pull ───

const NFM_QUOTE_RE = /^([\t ]*)>(?: (?!\[!(?!\[))(.*)|)$/;

/** pull — 자식을 가진 인용을 `<callout quote="true">` 로. 자식이 없는 인용은 {@link splitQuoteBlocks} 가 편다. */
export function quotesToCallouts(nfm: string): string {
  if (!nfm.includes(">")) return nfm;
  const lines = nfm.split("\n");
  const kinds = classifyContainerLines(lines);
  const ends = containerBlockEnds(lines);
  const convert = (from: number, to: number): string[] => {
    const out: string[] = [];
    let i = from;
    while (i < to) {
      const m = kinds[i] === "prose" ? NFM_QUOTE_RE.exec(lines[i]!) : null;
      const end = m ? childrenEnd(i, to, `${m[1]!}\t`) : i + 1;
      if (!m || end === i + 1) {
        out.push(lines[i]!);
        i += 1;
        continue;
      }
      const lead = m[1]!;
      const text = (m[2] ?? "").trim();
      const children = lines.slice(i + 1, end);
      out.push(`${lead}<callout${QUOTE_CALLOUT_ATTR}>`);
      if (text !== "") out.push(`${lead}\t${text}`);
      else if (startsWithParagraph(children)) out.push(`${lead}\t<empty-block/>`);
      out.push(...convert(i + 1, end), `${lead}</callout>`);
      i = end;
    }
    return out;
  };
  /** 인용 줄 `at` 의 자식이 끝나는 줄 — 코드 · 표는 안쪽 줄이 열 0 에 있어 통째로 넘는다. */
  const childrenEnd = (at: number, to: number, indent: string): number => {
    let end = at + 1;
    for (let k = at + 1; k < to;) {
      if (lines[k]!.trim() === "") {
        k += 1;
        continue;
      }
      if (!lines[k]!.startsWith(indent)) break;
      k = ends[k]! + 1;
      end = Math.min(k, to);
    }
    return end;
  };
  return convert(0, lines.length).join("\n");
}

/** pull 의 끝 — {@link QUOTE_KIND} 콜아웃을 인용으로. 블록 사이는 빈 인용 줄, 문단 속 `<br>` 은 `>` 줄이다. */
export function unfoldQuotes(content: string): string {
  return content.includes(QUOTE_HEAD) ? unfoldLines(content.split("\n")).join("\n") : content;
}

const FOLDED_HEAD_RE = new RegExp(String.raw`^((?:[\t ]*>)*[\t ]*)> \[!${QUOTE_KIND}\][\t ]*$`);

function unfoldLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const prefix = FOLDED_HEAD_RE.exec(lines[i]!)?.[1];
    if (prefix === undefined) {
      out.push(lines[i]!);
      i += 1;
      continue;
    }
    let end = i + 1;
    while (end < lines.length && lines[end]!.startsWith(`${prefix}>`)) end += 1;
    const bodies = lines.slice(i + 1, end).map((l) => l.slice(prefix.length + 1).replace(/^ /, ""));
    const inner = spaceBlocks(unfoldLines(bodies), true).split("\n");
    out.push(...quoted(breakParagraphs(inner), prefix));
    i = end;
  }
  return out;
}

/** 문단 속 `<br>` 을 줄바꿈으로 — push 가 다시 이을 수 있는 글만({@link breakLines}). */
function breakParagraphs(lines: readonly string[]): string[] {
  const opaque = opaqueLines(lines);
  return lines.flatMap((line, i) => (!opaque[i] && isJoinable(line) ? breakLines(line) : [line]));
}

/**
 * `a<br>b` → `a` · `b` 두 줄. 나눈 줄이 목록 · 제목으로 읽히거나(`<br>- b`) 비면(`a<br><br>b`) 나누지 않는다 — 다시 올릴 때
 * 다른 블록이 된다.
 */
function breakLines(text: string): string[] {
  const parts = text.split(new RegExp(BR_RE, "g"));
  return parts.every((part) => isJoinable(part)) ? parts : [text];
}

/**
 * pull — Notion 의 인용 블록이 잇달아 오면 가르는 줄을 끼워 따로 된 인용으로, 한 인용 안의 `<br>` 은 `>` 줄로 편다.
 *
 * @param separator 가르는 줄의 글 — 변환 중에는 빈 줄이 콜아웃 본문 잇기에 지워지므로 자리 글자를 두고, 변환이 끝날 때
 *   빈 줄로 바꾼다(`enhanced-md-converter` 의 `QUOTE_AFTER_CONTAINER`).
 */
export function splitQuoteBlocks(nfm: string, separator = ""): string {
  const inCode = codeLineMask(nfm);
  const out: string[] = [];
  let prevLead: string | null = null;
  // 인용 뒤의 빈 줄 — 다음 줄이 같은 깊이의 인용이면 가르는 줄 하나가 되고, 아니면 그대로 돌려놓는다.
  let blanks = 0;
  for (const [i, line] of nfm.split("\n").entries()) {
    if (!inCode[i] && line.trim() === "" && prevLead !== null) {
      blanks++;
      continue;
    }
    const m: RegExpExecArray | null = inCode[i] ? null : NFM_QUOTE_RE.exec(line);
    if (m && prevLead === m[1]!) out.push(`${m[1]!}${separator}`);
    else for (; blanks > 0; blanks--) out.push("");
    blanks = 0;
    if (!m) {
      prevLead = null;
      out.push(line);
      continue;
    }
    prevLead = m[1]!;
    if (m[2] === undefined) out.push(line);
    else out.push(...quoted(breakLines(m[2]), prevLead));
  }
  for (; blanks > 0; blanks--) out.push("");
  return out.join("\n");
}
