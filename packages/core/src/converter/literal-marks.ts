import { MARKER_TOKEN_RE } from "../constants/markers.js";
import { LookbehindRegExp, notAfter } from "../utils/lookbehind.js";
import { findComments } from "./comments.js";
import { mapOutsideMathAndCode } from "./literal-escapes.js";

/**
 * `==하이라이트==` — 같은 줄 안. 여는 `==` 뒤와 닫는 `==` 앞이 공백이면 Obsidian 은 글자로 그린다(1.12.4 실측) —
 * `a == b && c == d` 는 형광이 아니다.
 */
export const HIGHLIGHT_REGEX = new LookbehindRegExp(
  /==([^\s=](?:(?:[^=\n]|=(?!=))*[^\s=])?)==(?!=)/g,
  undefined,
  notAfter(/[=\\]/),
);

/**
 * pull — Notion 에 글자로 적힌 `==글==` · `%%글%%` 을 볼트에서도 글자로.
 *
 * Notion 에는 없는 표기라 escape 없이 온다. 그대로 두면 Obsidian 은 형광으로 칠하고, `%%` 사이는 주석으로 숨긴다 — 그
 * 노트를 고쳐 올리면 push 가 주석을 지워 Notion 의 글이 사라졌다(2026-12-22 실측). `=\=` · `%\%` 는 Obsidian 이 글자로
 * 그리고 Notion 은 `\` 를 escape 로 읽어, 다시 올려도 같은 글이다. 짝이 없어 글자로 보이는 것은 그대로 둔다.
 *
 * 변환기의 마커(`%%im-nobsidian:…%%`)를 만들기 전에 부른다.
 */
export function receiveLiteralMarks(markdown: string): string {
  const hidden = findComments(markdown).some((comment) => comment.style === "obsidian");
  if (!hidden && !markdown.includes("==")) return markdown;
  return mapOutsideMathAndCode(markdown, (text) => {
    const plain = text.replace(HIGHLIGHT_REGEX, (_m, body: string) => `=\\=${body}=\\=`);
    return hidden ? escapePercents(plain) : plain;
  });
}

function escapePercents(text: string): string {
  let out = "";
  let from = 0;
  for (const marker of text.matchAll(MARKER_TOKEN_RE)) {
    out += text.slice(from, marker.index).replace(/%%/g, "%\\%") + marker[0];
    from = marker.index + marker[0].length;
  }
  return out + text.slice(from).replace(/%%/g, "%\\%");
}
