import { mapOutsideCodeFences, nextCodeSpan, scanCodeFences } from "../utils/md-regions.js";

/**
 * 변환하는 동안 코드 속 기호를 가린다 — 코드의 글은 어느 쪽으로도 바뀌면 안 된다.
 *
 * 변환기는 태그 · 마커 · escape 를 정규식 수십 개로 바꾸는데, 저마다 코드를 비키게 하면 하나만 잊어도 코드가 조용히
 * 바뀐다. 2026-12-22 에 기호를 하나씩 코드에 넣어 보니 코드 블록 속 `> [!note]` 가 push 에서 진짜 콜아웃이 되고,
 * `{color="red"}` · `<page …>` · `grep 'a\|b'` 가 pull 에서 바뀌었다. 그래서 변환 앞에서 코드 속 ASCII 문장부호를 자리표
 * 글자로 바꾸고 끝에서 되돌린다 — 새 변환이 늘어도 코드는 그대로다.
 *
 * 줄 · 들여쓰기 · 인용 표시 · 펜스는 가리지 않는다 — 구조 변환이 그것으로 코드를 옮긴다. 표 칸을 가르는 `|` 와 그 escape
 * (`\|` · 그 앞에 잇단 `\`)도 두어 표 변환이 읽게 한다.
 */

/** 자리표 글자의 시작 — 사용자 영역 16면. 아이콘 글꼴은 기본 다국어면 · 15면을 쓴다. */
const MASK_BASE = 0x10e000;
const PUNCT_RE = /\\(?!\\*\|)|[!-/:-@[\]^_`{}~]/g;
const PUNCT_AND_PIPE_RE = /[!-/:-@[-`{-~]/g;
const MASKED_RE = /[\u{10e021}-\u{10e07e}]/gu;

/** 코드 글 하나의 문장부호를 자리표로 — {@link unmaskCode} 가 되돌린다. 표 밖의 글이면 `|` 도 가린다. */
export const maskText = (code: string, also?: "|"): string =>
  code.replace(also === undefined ? PUNCT_RE : PUNCT_AND_PIPE_RE, (ch) =>
    String.fromCodePoint(MASK_BASE + ch.charCodeAt(0)),
  );

/** 코드 펜스 안 · 인라인 코드의 문장부호를 자리표로. */
export function maskCode(content: string): string {
  if (!content.includes("`") && !content.includes("~~~")) return content;
  const lines = content.split("\n");
  for (const { open, code } of scanCodeFences(content)) {
    code.forEach((text, k) => {
      const line = lines[open + 1 + k]!;
      lines[open + 1 + k] = line.slice(0, line.length - text.length) + maskText(text);
    });
  }
  return mapOutsideCodeFences(lines.join("\n"), maskInlineCode);
}

function maskInlineCode(text: string): string {
  let out = "";
  let from = 0;
  for (let span = nextCodeSpan(text, 0); span; span = nextCodeSpan(text, span[1])) {
    const [start, end] = span;
    const ticks = /^`+/.exec(text.slice(start))![0].length;
    out += text.slice(from, start + ticks) + maskText(text.slice(start + ticks, end - ticks));
    from = end - ticks;
  }
  return out + text.slice(from);
}

/** {@link maskCode} 의 반대. */
export function unmaskCode(content: string): string {
  return content.replace(MASKED_RE, (ch) => String.fromCharCode(ch.codePointAt(0)! - MASK_BASE));
}
