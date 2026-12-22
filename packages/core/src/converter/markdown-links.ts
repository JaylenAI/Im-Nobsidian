/**
 * 볼트 안을 가리키는 표준 마크다운 링크 — `[글](노트.md#제목)` · `![설명|300](그림.png)`(ADR-076).
 *
 * Obsidian 은 이것을 위키링크 · 임베드와 같게 읽는다(설정 「[[위키링크]] 사용」 을 끄면 이렇게 적는다). 예전에는 주소째 Notion 에
 * 보냈다 — 2026-12-22 실측으로 `노트.md` 는 웹 주소 `https://노트.md/` 가 되고, `그림.png` 는 빈 그림 블록이 되고, 표 칸의
 * 그림은 노트 전체를 거절하게 했다.
 */
import { inlineCodeRanges, mapOutsideCodeFences } from "../utils/md-regions.js";

/** 볼트 안을 가리키는 링크 하나. */
export interface LocalLink {
  readonly embed: boolean;
  readonly label: string;
  /** 퍼센트 인코딩을 푼 볼트 경로 — `#제목` 만 적었으면 `""`. */
  readonly path: string;
  /** `#` 뒤의 제목 · `^블록id`. 없으면 null. */
  readonly anchor: string | null;
}

/** 라벨 — escape · 인라인 코드 · 글. 안에 다른 링크가 든 것은 따로 푼다. */
const LABEL = String.raw`(?:\\.|\x60[^\x60\n]*\x60|[^\\\[\]\x60\n])*`;
/** 주소 — `<…>` 로 감싼 것, 아니면 공백 없는 글(괄호 한 겹까지). 뒤의 "제목" 은 버린다. */
const TARGET = String.raw`(<[^<>\n]+>|(?:[^()\s<>]|\([^()\s]*\))+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?`;
const LINK_RE = new RegExp(String.raw`(\\.)|(!?)\[(${LABEL})\]\(${TARGET}\)`, "g");
/** `[![[첨부]]](노트.md)` — 그림을 임베드로 바꾼 뒤의 꼴. 그룹 1 = 임베드, 2 = 주소. */
const LINKED_EMBED_RE = new RegExp(String.raw`\[(!\[\[[^\[\]\n]+\]\])\]\(${TARGET}\)`, "g");

/** 웹 주소 · 다른 앱의 주소 · Notion 페이지의 상대 주소(`/p/<id>`). */
const OUTSIDE_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/(?:p\/)?(?:[^/?#]*-)?[0-9a-f]{32}(?:[?#]|$))/i;

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** 주소를 볼트 경로와 앵커로 — 볼트 밖이면 null. */
export function localTarget(raw: string): Pick<LocalLink, "path" | "anchor"> | null {
  const url = raw.startsWith("<") ? raw.slice(1, -1).trim() : raw;
  if (url === "" || OUTSIDE_RE.test(url)) return null;
  const hash = url.indexOf("#");
  const anchor = hash === -1 ? "" : decode(url.slice(hash + 1)).trim();
  return {
    path: decode(hash === -1 ? url : url.slice(0, hash)),
    anchor: anchor === "" ? null : anchor,
  };
}

/** 코드 밖의 볼트 안 링크마다 `replace` — null 이면 그대로 둔다. `offset` 은 `content` 에서의 자리다. */
export function mapLocalLinks(
  content: string,
  replace: (link: LocalLink, offset: number) => string | null,
): string {
  if (!content.includes("](")) return content;
  return mapOutsideCodeFences(content, (block, base) => {
    const code = inlineCodeRanges(block);
    return block.replace(
      LINK_RE,
      (match, pair: string | undefined, bang: string, label: string, raw: string, at: number) => {
        if (pair !== undefined || code.some(([start, end]) => at >= start && at < end)) {
          return match;
        }
        const target = localTarget(raw);
        if (!target) return match;
        return replace({ embed: bang === "!", label, ...target }, base + at) ?? match;
      },
    );
  });
}

/** 노트로 가는 링크인가 — `.md` 를 적었거나, 확장자가 없거나, 제목만 적었다. */
export function isNoteTarget({ path }: Pick<LocalLink, "path">): boolean {
  return /\.md$/i.test(path) || (!path.endsWith("/") && !path.split("/").pop()!.includes("."));
}

/** 같은 대상의 위키링크 글자 — `노트#제목`. */
export function wikiTargetOf({ path, anchor }: Pick<LocalLink, "path" | "anchor">): string {
  return `${path.replace(/\.md$/i, "")}${anchor === null ? "" : `#${anchor}`}`;
}

/** 노트로 가는 마크다운 링크 · 임베드의 대상들 — 위키링크 글자로. */
export function markdownNoteTargets(content: string): string[] {
  const targets: string[] = [];
  mapLocalLinks(content, (link) => {
    if (isNoteTarget(link)) targets.push(wikiTargetOf(link));
    return null;
  });
  return targets;
}

/** 위키링크 안에 적을 수 없는 글자. */
const WIKI_UNSAFE_RE = /[[\]|\n]/;

/**
 * `![설명|300](그림.png)` → `![[그림.png|설명|300]]` — 그 뒤는 위키 임베드와 같은 길로 올라간다. 그림에 건 링크
 * (`[![설명](그림.png)](주소)`)는 그림과 그 뒤의 링크로 가른다.
 */
export function markdownEmbedsToWiki(content: string, notePath: string): string {
  if (!content.includes("](")) return content;
  const embeds = mapLocalLinks(content, ({ embed, label, ...target }, offset) => {
    const wiki = wikiTargetOf(target);
    if (!embed || target.path === "") return null;
    // 위키 임베드로 적을 수 없는 이름 — 그림으로 보내면 Notion 이 빈 그림 블록을 만든다. 링크로 남긴다.
    if (WIKI_UNSAFE_RE.test(wiki)) return `\\![${label}](${portableUrl(target, notePath)})`;
    const alias = label.replace(/\\(.)/g, "$1").replace(/[[\]]/g, "").trim();
    // 표 칸에서는 별칭 구분자가 `\|` 다 — `|` 는 칸을 가른다.
    const line = content.slice(content.lastIndexOf("\n", offset) + 1, offset).trimStart();
    const bar = line.startsWith("|") ? "\\|" : "|";
    return `![[${wiki}${alias === "" ? "" : bar + alias.replaceAll("|", bar)}]]`;
  });
  if (!embeds.includes("[![[")) return embeds;
  return mapOutsideCodeFences(embeds, (block) =>
    block.replace(LINKED_EMBED_RE, (match, embed: string, raw: string) => {
      const target = localTarget(raw);
      if (!target) return match;
      const name = wikiTargetOf(target).split("/").pop()!;
      return `${embed} [${name}](${raw})`;
    }),
  );
}

/** 주소에 그대로 두면 링크가 끊기거나 다르게 읽히는 글자 — 한글은 그대로 둔다(Obsidian 이 적는 꼴). */
const URL_UNSAFE_RE = /[\s()<>[\]"\\%#?|^`*~$]/g;
const encodeUrlText = (text: string): string =>
  text.replace(
    URL_UNSAFE_RE,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );

/**
 * Notion 이 바꾸지 않는 상대 주소 — 첫 조각에 점이 있으면(`setup.sh`) 웹 주소로, `/` 로 시작하면 Notion 의 주소로 바뀐다.
 * `/` 는 볼트 맨 위라 노트 폴더 기준으로 고쳐 적는다.
 */
export function portableUrl(
  { path, anchor }: Pick<LocalLink, "path" | "anchor">,
  notePath: string,
): string {
  const hash = anchor === null ? "" : `#${encodeUrlText(anchor)}`;
  if (path === "") return hash;
  const depth = notePath.split("/").length - 1;
  const up = depth === 0 ? "./" : "../".repeat(depth);
  const relative = path.startsWith("/")
    ? up + path.replace(/^\/+/, "")
    : /^\.\.?\//.test(path) || !path.split("/")[0]!.includes(".")
      ? path
      : `./${path}`;
  return encodeUrlText(relative) + hash;
}

/** 글자 그대로가 아니라 서식으로 보여야 하는 링크 글자 — 굵게 · 코드 · 강조 · 색 · 수식 · escape. */
const FORMATTED_LABEL_RE = /\\[*_`~=$<\\]|(?:^|[^\\])(?:\*\S|`|~~|==|<[a-z]|\$)/i;

/**
 * 노트로 가는 링크 `[글](노트.md#제목)` — 위키링크의 별칭은 글자 그대로 보여 `[[노트|**굵게**]]` 가 별표째 보인다
 * (2026-12-22 Obsidian 1.12.4 실측). 서식이 든 글자만 이렇게 적는다. 서식이 없으면 null.
 *
 * @param target 위키링크의 대상 — `노트#제목`
 */
export function formattedNoteLink(target: string, label: string | undefined): string | null {
  if (label === undefined || !FORMATTED_LABEL_RE.test(label)) return null;
  const hash = target.indexOf("#");
  const path = hash === -1 ? target : target.slice(0, hash);
  const anchor = hash === -1 ? "" : `#${encodeUrlText(target.slice(hash + 1))}`;
  return `[${label}](${path === "" ? "" : `${encodeUrlText(path)}.md`}${anchor})`;
}

/**
 * 블록 API 가 링크로 받는 주소인가 — 아니면 노트 전체를 `Invalid URL for link` 로 거절한다(2026-12-22 실측: `obsidian://` ·
 * `docs/a.pdf` · `#제목` 은 거절, `./노트.md` · `mailto:` 는 받는다). Markdown API 는 모두 받는다.
 */
export function blockApiTakesUrl(url: string): boolean {
  return /^(?:https?:|mailto:|tel:)/i.test(url) || /^[^\s:#?]*\.md(?:#\S*)?$/i.test(url);
}

/** 글자로 보낸 링크 `\[글\](주소)` — 블록 API 가 거절하는 주소만. */
const SPELLED_LINK_RE = /\\\[((?:\\[^[\]\n]|[^\\[\]\n])+)\\\]\(((?:\\.|[^\\()\s])+)\)/g;

/** 블록 방식이 글자로 보낸 링크를 링크로. */
export function restoreSpelledLinks(nfm: string): string {
  return nfm.replace(SPELLED_LINK_RE, (match, label: string, written: string) => {
    const url = written.replace(/\\(.)/g, "$1");
    const isUrl = /^(?:[a-z][a-z0-9+.-]*:\/\/|#.)|\/|\.[a-z0-9]+(?:#|$)/i.test(url);
    return isUrl && !blockApiTakesUrl(url) ? `[${label}](${url})` : match;
  });
}
