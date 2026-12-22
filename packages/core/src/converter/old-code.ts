/**
 * v0.24 까지의 push 가 바꿔 올린 인라인 코드 · 글자를 받을 때 — 로컬 표기를 지킨다(ADR-074).
 *
 * 예전 push 는 인라인 코드 안에도 escape 와 미디어 태그를 넣었다. Notion 에 `` `[^>]*` `` 는 `` `\[^>]*` ``, `` `[📄 a](b)` ``
 * 는 `` `<pdf src="b">a</pdf>` `` 로 있고, `==a = b==` 는 강조가 아닌 글자다. 그 페이지는 노트를 다시 올릴 때까지 그
 * 모양이다. 예전에는 보내는 꼴도 똑같이 바뀌어 두 글이 같아 보였지만, 지금의 push 는 로컬 글을 그대로 보내므로 Notion 에서
 * 다른 곳을 고치면 바뀐 코드가 로컬로 온다.
 *
 * 그래서 받은 코드가 로컬 코드를 예전 push 가 바꾼 꼴이고 로컬에 그 꼴의 코드가 따로 없으면 로컬 코드를 쓴다. 로컬에서
 * 바뀐 꼴로만 본다 — 로컬이 `\[` 인데 Notion 에서 `\` 를 지운 것은 사람이 고친 것이다.
 */
import { mapOutsideCodeFences, nextCodeSpan } from "../utils/md-regions.js";
import { MEDIA_LABELS } from "./media-labels.js";

/** 예전 push 가 코드 안에서도 태그로 바꾼 미디어 링크 — 그룹 1 = 표시, 2 = 글자, 3 = 주소. */
const LABEL_LINK_RE = new RegExp(
  `\\[(${Object.values(MEDIA_LABELS).join("|")})\\s*([^\\]]*)\\]\\(([^)]+)\\)`,
  "gu",
);
const KIND_OF: ReadonlyMap<string, string> = new Map(
  Object.entries(MEDIA_LABELS).map(([kind, icon]) => [icon, kind]),
);
/** 예전 push 가 코드 안에 넣은 escape. */
const ADDED_ESCAPE_RE = /\\(?=[[<])/g;
/** 강조가 아니라 글자로 남은 `==` 를 받은 꼴. */
const LITERAL_HIGHLIGHT_RE = /=\\=/g;

/** 예전 push 가 바꾼 코드 · `==` 를 로컬 표기로 — 없으면 받은 글 그대로. */
export function keepLocalCode(pulled: string, local: string): string {
  const own = pulled.includes("`") ? codeSpansOf(local) : new Set<string>();
  const oldForms = new Map([...own].map((span) => [taggedForm(span), span] as const));
  const code =
    own.size === 0
      ? pulled
      : mapCodeSpans(pulled, (span) => {
          if (own.has(span)) return span;
          const plain = span.replace(ADDED_ESCAPE_RE, "");
          return own.has(plain) ? plain : (oldForms.get(span) ?? span);
        });
  if (!code.includes("=\\=")) return code;
  const lines = new Set(local.split("\n"));
  return code
    .split("\n")
    .map((line) => {
      const plain = line.replace(LITERAL_HIGHLIGHT_RE, "==");
      return plain !== line && !lines.has(line) && lines.has(plain) ? plain : line;
    })
    .join("\n");
}

function taggedForm(span: string): string {
  return span.replace(LABEL_LINK_RE, (_link, icon: string, label: string, url: string) => {
    const kind = KIND_OF.get(icon)!;
    return `<${kind} src="${url}">${label}</${kind}>`;
  });
}

function codeSpansOf(note: string): Set<string> {
  const spans = new Set<string>();
  mapCodeSpans(note, (span) => {
    spans.add(span);
    return span;
  });
  return spans;
}

/** 코드 펜스 밖의 인라인 코드(백틱 포함)마다. */
function mapCodeSpans(note: string, replace: (span: string) => string): string {
  return mapOutsideCodeFences(note, (text) => {
    let out = "";
    let at = 0;
    for (let span = nextCodeSpan(text, 0); span !== null; span = nextCodeSpan(text, at)) {
      out += text.slice(at, span[0]) + replace(text.slice(span[0], span[1]));
      at = span[1];
    }
    return out + text.slice(at);
  });
}
