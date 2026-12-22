import type { AnchorLookup } from "./anchor-links.js";
import type { ConversionPipeline } from "./pipeline.js";
import type { ConversionContext } from "../types/convert.js";
import { notionEnhancedToObsidian, obsidianToNotionEnhanced } from "./enhanced-md-converter.js";
import { isCompactExport } from "./post-processors/block-spacer.js";
import { MATH_FENCE_RE, codeLineMask } from "../utils/md-regions.js";
import { restoreChildTags, type ChildTag } from "./child-tags.js";
import { nfmV1ToV2, nfmV2ToV1 } from "./nfm-v2.js";
import { mapOutsideMathAndCode } from "./literal-escapes.js";
import { LookbehindRegExp, notAfter } from "../utils/lookbehind.js";

/**
 * 제목 · 블록 링크의 블록 — 견줄 때는 Notion 에서 읽지 않는다. 앵커마다 정해진 가짜 id 를 써서 `[글](노트.md#제목)` 과
 * `[[노트#제목|글]]` 이 같은 꼴이 된다.
 */
const STAND_IN_ANCHORS: AnchorLookup = {
  selfPageId: "00000000000000000000000000000000",
  blockOf: (_pageId, anchor) =>
    Array.from(new TextEncoder().encode(anchor), (byte) => byte.toString(16).padStart(2, "0"))
      .join("")
      .padStart(32, "0"),
};

/**
 * push 가 Notion 에 보낼 꼴 — 경로 · 본문 · 속성 · 미룬 코드 · 올릴 파일을 한 글로. 두 노트의 꼴이 같으면
 * push 한 뒤 Notion 에서 같다(pull 이 로컬 표기를 되살리는 기준, `restoreLocalForm`).
 *
 * 본문은 Markdown API 로 보내는 글에서 코드 · 수식 밖의 빈 줄을 빼고 들여쓰기를 깊이로 바꾼 것이다
 * ({@link canonicalBody}). 블록 경로면 블록으로 바꾸기 전의 글 그대로다 — 그 글에서는 빈 줄이 블록을 가른다.
 *
 * 속성은 키 차례를 보지 않는다 — Notion 속성에는 차례가 없다. 페이지 노트의 frontmatter 는 본문의 속성 코드
 * 블록(`PropertiesTableInjector`)에 차례째 실려 본문이 견준다. 보존 마커 목록은 견주지 않는다 — Notion 이
 * 아니라 로컬 상태 DB 에 적고, 자리(`startIndex`)가 노트마다 다르다.
 *
 * @param children 그 페이지의 자식 페이지 · DB — push 가 하듯 가리키는 줄에 두고, 없으면 본문 끝에 둔다.
 */
export function sentForm(
  pipeline: ConversionPipeline,
  note: string,
  context: ConversionContext,
  children: readonly ChildTag[] = [],
): string {
  const path = pipeline.selectPath(note);
  const result = pipeline.convertToNotion(note, {
    direction: "push",
    path,
    filePath: context.filePath,
    parentMode: context.parentMode,
    anchors: STAND_IN_ANCHORS,
  });
  const body =
    path === "markdown-api"
      ? canonicalBody(
          sameInNotion(
            storedForm(
              restoreChildTags(obsidianToNotionEnhanced(result.content), children).markdown,
            ),
          ),
        )
      : result.content;
  return JSON.stringify([
    path,
    body,
    sortKeys(
      context.parentMode === "database" ? withoutEmptyValues(result.properties) : result.properties,
    ),
    result.deferredCode,
    result.images,
  ]);
}

/**
 * 이 노트를 올린 뒤 노트가 없는 볼트가 받을 글 — 받기 직전의 로컬 노트 · 보존 마커 없이. 다른 볼트가 같은 꼴로 받지 못하는
 * 노트만 메타 DB 에 둔다(ADR-061). 블록 경로로 가는 노트는 셈하지 못해 null.
 */
export function freshPullForm(
  pipeline: ConversionPipeline,
  note: string,
  context: Pick<ConversionContext, "filePath" | "parentMode">,
  children: readonly ChildTag[] = [],
): string | null {
  const path = pipeline.selectPath(note);
  if (path !== "markdown-api") return null;
  const sent = pipeline.convertToNotion(note, {
    direction: "push",
    path,
    filePath: context.filePath,
    parentMode: context.parentMode,
  });
  // 하위 페이지 — push 가 가리키는 줄이 없는 자식을 본문 끝에 두듯 Notion 본문에도 있다. 받는 볼트는 그것을 링크 줄로 받는다(P29).
  const stored = storedForm(
    restoreChildTags(obsidianToNotionEnhanced(sent.content), children).markdown,
  );
  return pipeline.convertToMarkdown(
    notionEnhancedToObsidian(stored),
    { direction: "pull", path, filePath: context.filePath, parentMode: context.parentMode },
    { properties: {}, notionExportCompact: isCompactExport(stored) },
  );
}

/** 동기화 블록 참조의 url — 그룹 1 = 참조를 둔 페이지 조각, 2 = `#원본 블록 id`. */
const SYNCED_REF_URL_RE = /(<synced_block_reference\s+url=")[^"#]*(#[0-9a-fA-F-]{32,36}")/g;
/** Notion 페이지 링크 — 앱 주소 · 워크스페이스 · 제목 조각을 떼면 `notion.so/<id>`. 그룹 1 = id. */
const NOTION_PAGE_URL_RE =
  /https?:\/\/(?:www\.|app\.)?notion\.(?:so|com)\/(?:[^/\s()"<>]+\/)?(?:[^/\s()"<>]*-)?([0-9a-f]{32})(?![0-9a-f])/g;
/**
 * 받을 때 아직 볼트에서 찾지 못한 페이지 링크 — 쓴 뒤 `[라벨](https://www.notion.so/<id>)` 로 바뀐다
 * (`degradeUnresolvedNotionIdWikilinks`). 그룹 1 = id, 2 = 라벨. 표 칸에서는 구분자가 `\|` 다.
 */
const PENDING_NOTION_LINK_RE = /\[\[notion:([0-9a-f]{32})\\?\|([^\][|]+)\]\]/g;
/** 글자와 주소가 같은 도메인 꼴 링크 — `[x.md](http://x.md)`. 그룹 1 = 글자. */
const DOMAIN_AUTOLINK_RE = /\[([^\][()\s]+\.[^\][()\s]+)\]\(https?:\/\/\1\)/g;

/**
 * 보내면 Notion 에서 같은 것이 되는 표기를 하나로 — 다르게 적었어도 Notion 에서 같으면 로컬 표기를 남긴다.
 *
 * - 동기화 블록 참조의 url 은 참조를 둔 페이지마다 다르다. push 는 `#원본 블록 id` 만 쓴다(deferred-synced-ref).
 * - Notion 페이지 링크는 `notion.so/제목-<id>` 로 보내도 `notion.so/<id>` 로 돌아온다(2026-10-22 실데이터 E2E).
 *   블록 링크(`notion.so/<id>#블록`)는 `app.notion.com/p/<id>#블록` 으로 돌아온다.
 *   받을 때는 볼트 밖 페이지면 `[[notion:<id>|라벨]]` 이었다가 쓴 뒤 그 링크가 된다.
 * - Notion 은 글 속 도메인 꼴 글자(`x.md` · `a.com`)에 같은 주소의 링크를 건다 — 그 링크를 보내도 같다.
 * - `_기울임_` · `__굵게__` 는 `*` 로 돌아오고, 줄 끝 글자 `\` 는 `\\` 로 돌아온다(P30 — 노트를 한 번 고친 뒤 받으면
 *   표기가 바뀌었다).
 */
/** 번역에 쓰는 페이지 id — 북마크 자리 표시의 해시에만 쓰여, 견주는 두 글이 같은 값을 쓰면 된다. */
const STORED_FORM_PAGE = "00000000000000000000000000000000";

/**
 * Notion 이 저장하는 꼴 — 마크다운 v2 로 보내고 받은 글(ADR-059). v1 에서 글자인 HTML(`<details>`)은 v2 로 보낼 때
 * escape 되고 `\<details\>` 로 돌아온다 — 로컬의 `<details>` 와 받은 `\<details\>` 는 Notion 에서 같은 글이다.
 * 예전에는 둘을 다른 꼴로 봐 같은 볼트에서도 `<details>` 를 되살리지 못했다(2026-12-04 실측). 번역하지 못하면 그대로.
 */
function storedForm(nfm: string): string {
  let stored: string;
  try {
    stored = nfmV2ToV1(nfmV1ToV2(nfm), STORED_FORM_PAGE).nfm;
  } catch {
    return nfm;
  }
  // 동기화 블록 참조의 글은 원본의 글이다 — 보내는 글에 싣지 않아 번역이 지우지만, 바뀌었으면 받은 글을 쓴다.
  const referenced = nfm.match(SYNCED_REF_BLOCK_RE);
  return referenced ? `${stored}\n${referenced.join("\n")}` : stored;
}

/** 동기화 블록 참조 블록 하나 — 여는 줄부터 닫는 줄까지. */
const SYNCED_REF_BLOCK_RE =
  /^[\t ]*<synced_block_reference\b[^\n]*>\n[\s\S]*?^[\t ]*<\/synced_block_reference>/gm;

/** `_…_` 강조 — 여닫는 밑줄이 낱말 안에 있지 않고 안쪽 끝이 공백이 아니다(CommonMark). 그룹 1 = 밑줄, 2 = 글. */
const UNDERSCORE_EMPHASIS_RE = new LookbehindRegExp(
  /(_{1,3})(?![\s_])((?:\\[^\n]|[^\\\n])*?(?:\\[^\n]|[^\\\s_]))\1(?![_\p{L}\p{N}])/gu,
  undefined,
  notAfter(/[\\_\p{L}\p{N}]/u),
);

/** 코드 · 수식 · 주소 · 태그를 접어 둔 자리와, 접기 전 글의 앞뒤 — 볼트 글에 오지 않는 사용자 영역 글자. */
const HELD = "\uE000";
const TEXT_START = "\uE001";
const TEXT_END = "\uE002";
const PRIVATE_USE_RE = /[\uE000-\uE002]/;

/** `_강조_` 를 Notion 이 돌려주는 `*강조*` 로. 강조 안에 코드 · 링크가 있어도 되게 그 자리를 접어 두고 본다. */
function starEmphasis(nfm: string): string {
  if (!nfm.includes("_") || PRIVATE_USE_RE.test(nfm)) return nfm;
  const held: string[] = [];
  const folded = mapOutsideMathAndCode(nfm, (text) => `${TEXT_START}${text}${TEXT_END}`)
    .split(PRIVATE_USE_RE)
    // 홀수째가 글이다 — 짝수째는 글 사이에 낀 코드 · 수식 · 주소 · 태그.
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(/[^\n]+/g, (opaque) => {
            held.push(opaque);
            return HELD;
          }),
    )
    .join("");
  let next = 0;
  return starUnderscores(folded).replaceAll(HELD, () => held[next++]!);
}

/** 굵게 안의 기울임처럼 겹친 강조는 안으로 들어가며 바꾼다. */
function starUnderscores(text: string): string {
  return text.replace(UNDERSCORE_EMPHASIS_RE, (_match, bar: string, inner: string) => {
    const stars = "*".repeat(bar.length);
    return `${stars}${starUnderscores(inner)}${stars}`;
  });
}

/** 홀수 개의 `\` 로 끝나는 줄 — 마지막 것은 뒤에 escape 할 글자가 없는 글자다. */
const LAST_BACKSLASH_RE = /^((?:[^\\\n]|\\[^\n])*)\\$/gm;

function sameInNotion(nfm: string): string {
  return starEmphasis(nfm)
    .replace(LAST_BACKSLASH_RE, "$1\\\\")
    .replace(SYNCED_REF_URL_RE, "$1$2")
    .replace(PENDING_NOTION_LINK_RE, "[$2](https://www.notion.so/$1)")
    .replace(NOTION_PAGE_URL_RE, "https://www.notion.so/$1")
    .replace(DOMAIN_AUTOLINK_RE, "$1");
}

/** 줄머리 들여쓰기. */
const LEAD_RE = /^[ \t]*/;

/**
 * NFM 에서 Notion 이 읽지 않는 차이를 지운다 — 코드 · 수식 밖에서만. 수식 속 빈 줄은 수식의 글이다.
 *
 * - 빈 줄(공백 · 탭뿐인 줄)을 뺀다. 2026-10-04 실측: 문단 · 제목 · 인용 · 목록 사이와 콜아웃 · 토글 본문의
 *   빈 줄이 있으나 없으나 같은 블록이다. 인용 속 `>` 만 있는 줄은 빈 줄이 아니라 빈 인용 블록이다.
 * - 줄머리 들여쓰기를 깊이만큼의 탭으로 바꾼다. Notion 은 들여쓰기가 앞 블록보다 깊은지만 본다(2026-10-12
 *   실측, `nfm-to-blocks.ts`) — 목록 항목 아래 두 칸 · 네 칸 자식은 같은 자식 블록이다. 예전에는 글자로
 *   견줘, 두 칸으로 쓴 노트를 받으면 자식 줄이 네 칸으로 바뀌었다(임베드 4칸).
 *
 * 코드 · 수식 줄은 깊이 계산에서도 뺀다 — 자식을 갖지 못하는 블록이라 뒤 줄의 깊이를 정하지 않는다. 그
 * 줄의 들여쓰기는 그대로 둔다(펜스의 들여쓰기가 코드의 글을 바꿀 수 있다). 그래서 이 꼴이 다르면 Notion 에서
 * 다를 «수도» 있지만, 같으면 Notion 에서 같다.
 */
function canonicalBody(nfm: string): string {
  const inCode = codeLineMask(nfm);
  let inMath = false;
  /** 앞 줄들 가운데 지금 줄의 조상이 될 수 있는 줄의 들여쓰기 폭 — 탭 · 공백 하나가 한 폭(Notion). */
  const ancestors: number[] = [];
  const out: string[] = [];
  nfm.split("\n").forEach((line, i) => {
    if (inCode[i]) {
      out.push(line);
      return;
    }
    const mathFence = MATH_FENCE_RE.test(line);
    if (mathFence) inMath = !inMath;
    if (inMath || mathFence) {
      out.push(line);
      return;
    }
    if (line.trim() === "") return;
    const width = LEAD_RE.exec(line)![0].length;
    while (ancestors.length > 0 && ancestors[ancestors.length - 1]! >= width) ancestors.pop();
    out.push("\t".repeat(ancestors.length) + line.slice(width));
    ancestors.push(width);
  });
  return out.join("\n");
}

/** 객체의 키를 차례대로 — 안쪽 객체까지. 날짜 · 배열의 차례는 그대로다. */
/**
 * DB 행의 빈 값을 뺀 속성 — 행 push 는 frontmatter 에서 지운 키를 그 열을 비우는 것으로 보낸다(`diffRowProperties`). 그래서
 * `완료: false` · `마감:` · `태그: []` 와 키가 없는 것은 Notion 에서 같다(P29 — 사용자가 지운 키가 받을 때 되살아났다).
 */
function withoutEmptyValues(properties: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(properties).filter(
      ([, value]) =>
        value !== null &&
        value !== undefined &&
        value !== false &&
        value !== "" &&
        !(Array.isArray(value) && value.length === 0),
    ),
  );
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object" || value instanceof Date) return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sortKeys(record[key])]),
  );
}
