/**
 * Notion 이 그대로 받지 못하는 줄 안의 표기 — 링크가 걸린 그림(배지) · 표 칸의 그림 · 글 없는 링크 · 없는 노트 링크
 * 뒤의 괄호 · 줄을 넘는 인라인 코드(ADR-074, 2026-12-22 실측).
 */
import { maskCode, unmaskCode } from "./code-mask.js";
import { splitContainerPrefix } from "./container-indent.js";
import { isNotionHostedFileUrl } from "../utils/notion-file-url.js";
import { inlineCodeRanges, LIST_MARKER_SOURCE, mapOutsideCodeFences } from "../utils/md-regions.js";

const LINK_URL = String.raw`[^()\s]*(?:\([^()\s]*\)[^()\s]*)*`;
/** 캡션에 링크 하나를 품을 수 있는 그림의 설명 — `![[배지](링크)](그림)`. */
export const IMAGE_ALT_SOURCE = String.raw`(?:\\.|\[(?:\\.|[^\\\]\n])*\]\(${LINK_URL}\)|[^\\\]])*`;

const LINKED_IMAGE_RE = new RegExp(
  String.raw`\[!\[((?:\\.|[^\\\]\n])*)\]\((https?:${LINK_URL})\)\]\((${LINK_URL})\)`,
  "g",
);
const LINKED_EMBED_RE = new RegExp(
  String.raw`\[(!\[\[[^\[\]\n]+\]\])\]\((https?:${LINK_URL})\)`,
  "g",
);
const LINKED_CAPTION_IMAGE_RE = new RegExp(
  String.raw`!\[\[((?:\\.|[^\\\]\n])*)\]\((https?:${LINK_URL})\)\]\((https?:${LINK_URL})\)`,
  "g",
);

/** `[![배지](그림)](링크)` → 캡션에 링크를 건 그림. 그대로 보내면 Notion 은 빈 링크와 그림으로 가르고 링크를 버린다. */
export function linkedImagesToCaptions(content: string): string {
  return content.replace(LINKED_IMAGE_RE, (_match, alt: string, src: string, link: string) =>
    // Notion 은 웹 주소가 아닌 링크를 버린다 — 그림만 보낸다.
    /^https?:/.test(link) ? `![[${alt.trim() || link}](${link})](${src})` : `![${alt}](${src})`,
  );
}

/** `[![[첨부]]](링크)` → 첨부와 그 뒤의 링크. 첨부는 따로 된 블록이라 링크로 감쌀 수 없다. */
export function splitLinkedEmbeds(content: string, keep: (offset: number) => boolean): string {
  return content.replace(LINKED_EMBED_RE, (match, embed: string, link: string, offset: number) =>
    keep(offset) ? match : `${embed} [${link}](${link})`,
  );
}

/** {@link linkedImagesToCaptions} 의 반대. `![[` 는 Obsidian 에서 임베드의 시작이다. */
export function linkedCaptionsToImages(content: string): string {
  return content.replace(
    LINKED_CAPTION_IMAGE_RE,
    (match, label: string, link: string, src: string) =>
      // Notion 이 맡은 파일은 볼트로 내려받아 `![[파일]]` 이 된다 — 링크 안에 넣을 모양이 없다.
      isNotionHostedFileUrl(src)
        ? match
        : `[![${sameUrl(label, link) ? "" : label}](${src})](${link})`,
  );
}

/** 블록 API 는 `https://example.com` 을 `https://example.com/` 로 돌려준다. */
const sameUrl = (a: string, b: string): boolean => a.replace(/\/$/, "") === b.replace(/\/$/, "");

const CELL_IMAGE_RE = new RegExp(String.raw`(\\.)|!(?=\[(?:\\.|[^\\\]\n])*\]\(https?:)`, "g");
const CELL_ESCAPED_IMAGE_RE = new RegExp(String.raw`\\!(?=\[(?:\\.|[^\\\]\n])*\]\(https?:)`, "g");

const CELL_LINKED_CAPTION_RE = new RegExp(
  String.raw`\[\\?!\]\((https?:${LINK_URL})\)\[((?:\\.|[^\\\]\n])*)\]\((https?:${LINK_URL})\)`,
  "g",
);

/** 표 칸의 그림 → 글 `!` 과 링크. 배지면 그림으로 가는 `!` 와 배지의 링크. Notion 표의 칸에는 글만 들어간다 — 그림을 보내면 노트 전체를 거절한다. */
export function cellImagesToLinks(cell: string): string {
  return cell
    .replace(LINKED_IMAGE_RE, (match, alt: string, src: string, link: string) =>
      /^https?:/.test(link) ? `[\\!](${src})[${alt.trim() || link}](${link})` : match,
    )
    .replace(CELL_IMAGE_RE, (_match, pair?: string) => pair ?? "\\!");
}

/** {@link cellImagesToLinks} 의 반대. */
export function cellLinksToImages(cell: string): string {
  return cell
    .replace(
      CELL_LINKED_CAPTION_RE,
      (_match, src: string, label: string, link: string) =>
        `[![${sameUrl(label, link) ? "" : label}](${src})](${link})`,
    )
    .replace(CELL_ESCAPED_IMAGE_RE, "!");
}

const EMPTY_LINK_RE = new RegExp(String.raw`(\\.|[!\]])?\[\]\((https?:${LINK_URL})\)`, "g");

/** 글 없는 링크 `[](주소)` → 주소를 글로. Notion 은 글 없는 링크를 버린다 — 주소까지 사라진다. */
export function labelEmptyLinks(content: string): string {
  return content.replace(EMPTY_LINK_RE, (match, before: string | undefined, url: string) =>
    before === "!" ? match : `${before ?? ""}[${url}](${url})`,
  );
}

const WIKILINK_BEFORE_PAREN_RE = /(\\.)|\[\[([^[\]\n]+)\]\](?=\((?!https?:|mailto:))/g;

/** 노트 링크로 남은 `[[대상]](글)` 을 글자로 — Notion 은 `[…](글)` 을 주소가 깨진 링크로 읽는다. */
export function escapeWikilinksBeforeParen(content: string): string {
  return content.replace(WIKILINK_BEFORE_PAREN_RE, (_match, pair: string | undefined, inner) =>
    pair === undefined ? `\\[\\[${inner as string}\\]\\]` : pair,
  );
}

const INLINE_IMAGE_RE = new RegExp(String.raw`(\\.)|!\[${IMAGE_ALT_SOURCE}\]\([^\s)]+\)`, "g");
const NFM_LINE_RE = new RegExp(
  String.raw`^([\t ]*)((?:${LIST_MARKER_SOURCE}|#{1,6}|>)(?:[\t ]+\[[ xX]\])?(?:[\t ]+|$))?(.*)$`,
);
const SUMMARY_LINE_RE = /^([\t ]*)<summary>(.*)<\/summary>[\t ]*$/;
const TOGGLE_ATTR_RE = /\{[^{}]*toggle="true"[^{}]*\}[\t ]*$/;
const BLOCK_ATTR_RE = /[\t ]*\{(?:[A-Za-z][\w-]*="[^"]*"[\t ]*)+\}[\t ]*$/;

/**
 * 글에 섞인 그림을 따로 된 줄로(NFM v1). Notion 은 글 속 그림이 하나라도 있으면 노트 전체를 거절하고(Markdown), 블록
 * 방식은 `!` 와 링크로 남긴다(2026-12-22 실측). 자식을 받는 줄(목록 항목 · 인용 · 토글)이면 그 자식으로, 아니면 바로
 * 뒤로 — 코드 속 `![…](…)` 과 글자인 `\\![…](…)` 은 그대로다.
 */
export function hoistInlineImages(nfm: string): string {
  if (!nfm.includes("![")) return nfm;
  return mapOutsideCodeFences(nfm, (part) => {
    const lines = part.split("\n");
    return lines.flatMap((line, i) => hoistLine(line, childIndent(lines, i))).join("\n");
  });
}

function hoistLine(line: string, child: { indent: string; exists: boolean }): string[] {
  if (!line.includes("![")) return [line];
  const summary = SUMMARY_LINE_RE.exec(line);
  if (summary) {
    const { text, images } = splitImages(summary[2]!);
    if (images.length === 0) return [line];
    return [
      `${summary[1]!}<summary>${text}</summary>`,
      ...images.map((image) => child.indent + image),
    ];
  }
  const [, indent = "", marker = "", source = ""] = NFM_LINE_RE.exec(line) ?? [];
  // 태그 · 표의 줄은 글 블록이 아니다.
  if (marker === "" && /^[<|]/.test(source)) return [line];
  const attrs = BLOCK_ATTR_RE.exec(source)?.[0] ?? "";
  const { text, images } = splitImages(source.slice(0, source.length - attrs.length));
  if (images.length === 0) return [line];
  const heading = marker.startsWith("#");
  const nests = heading ? TOGGLE_ATTR_RE.test(attrs) : marker !== "" || child.exists;
  // 그림뿐인 문단 · 제목은 그림만 남는다.
  const own =
    text === "" && !nests && (marker === "" || heading)
      ? []
      : [`${indent}${marker}${text}${attrs}`.trimEnd()];
  return [...own, ...images.map((image) => (nests ? child.indent : indent) + image)];
}

/** `i` 줄의 자식이 설 들여쓰기 — 이미 자식이 있으면 그 자식과 같게. */
function childIndent(lines: readonly string[], i: number): { indent: string; exists: boolean } {
  const own = /^[\t ]*/.exec(lines[i]!)![0];
  const next = lines.slice(i + 1).find((line) => line.trim() !== "");
  const deeper = /^[\t ]*/.exec(next ?? "")![0];
  return deeper.length > own.length
    ? { indent: deeper, exists: true }
    : { indent: `${own}\t`, exists: false };
}

function splitImages(source: string): { text: string; images: string[] } {
  const images: string[] = [];
  const rest = maskCode(source).replace(INLINE_IMAGE_RE, (match, pair: string | undefined) => {
    if (pair !== undefined) return pair;
    images.push(unmaskCode(match));
    return "";
  });
  if (images.length === 0) return { text: source, images };
  return { text: unmaskCode(rest.replace(/[ \t]{2,}/g, " ").trim()), images };
}

/** 한 줄짜리 인라인 코드. 백틱이 든 글은 그 글에 없는 길이의 백틱으로 감싼다(CommonMark). */
export function codeLineSpan(text: string): string {
  if (text === "") return "";
  const runs = new Set((text.match(/`+/g) ?? []).map((run) => run.length));
  if (runs.size === 0) return `\`${text}\``;
  // 글에 없는 길이 중 가장 짧은 것 — 사람이 적는 `` ` ``` ` `` 그대로다.
  let length = 1;
  while (runs.has(length)) length += 1;
  const bar = "`".repeat(length);
  return `${bar} ${text} ${bar}`;
}

/** 새 블록을 여는 줄 — 인라인 코드가 이 줄로 이어지지 않는다. */
const BLOCK_START_RE = new RegExp(
  String.raw`^(?:${LIST_MARKER_SOURCE}(?:[\t ]|$)|#{1,6}(?:[\t ]|$)|>|\||\[!|\$\$|\x60{3}|~{3}|%%|<|(?:[-*_][\t ]*){3,}$)`,
);

/**
 * 줄을 넘는 인라인 코드를 한 줄로 — CommonMark · Obsidian 은 그 줄바꿈을 공백으로 그린다. Notion 은 줄마다 블록을 나눠
 * 백틱이 글자로 남았다.
 */
export function joinCodeSpanLines(content: string): string {
  if (!content.includes("`")) return content;
  return mapOutsideCodeFences(content, joinSpans);
}

function joinSpans(content: string): string {
  let out = "";
  let pos = 0;
  for (const [start, end] of inlineCodeRanges(content)) {
    const span = content.slice(start, end);
    if (!span.includes("\n")) continue;
    const lineStart = content.lastIndexOf("\n", start - 1) + 1;
    const quote = quoteDepth(content.slice(lineStart, start));
    const [first, ...rest] = span.split("\n");
    const continued = rest.map((line) => ({ line, body: splitContainerPrefix(line).body.trim() }));
    const joins = continued.every(
      ({ line, body }) => quoteDepth(line) === quote && body !== "" && !BLOCK_START_RE.test(body),
    );
    if (!joins) continue;
    out +=
      content.slice(pos, start) + [first!.trimEnd(), ...continued.map((c) => c.body)].join(" ");
    pos = end;
  }
  return out + content.slice(pos);
}

function quoteDepth(line: string): number {
  return (/^[\t >]*/.exec(line)?.[0].match(/>/g) ?? []).length;
}
