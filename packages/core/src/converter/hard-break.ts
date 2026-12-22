/**
 * 줄 끝 `\` 로 적은 줄바꿈(CommonMark hard break)에서 `\` 를 뗀다 (push).
 *
 * Obsidian 은 `가\` 다음 줄을 새 줄로 그리고 `\` 를 보이지 않는다. NFM 은 줄마다 블록이라 `\` 가 글자로 남아
 * Notion 에 `가\` 로 보였다. 문단이 이어지지 않는 줄의 `\`(글 끝 · 빈 줄 · 새 블록 앞)는 Obsidian 에서도 글자다.
 */
import { mapOutsideCodeFences, MATH_FENCE_RE } from "../utils/md-regions.js";

/** 홀수 개의 `\` 로 끝나는 줄 — 그룹 1 = 마지막 `\` 앞. */
const BACKSLASH_BREAK_RE = /^((?:[^\\]|\\[^\n])*)\\$/;
/** 줄머리의 인용 표시. */
const QUOTE_LEAD_RE = /^[ \t]*(?:>[ \t]?)*/;
/** 문단을 잇지 않는 줄 — 빈 줄 · 목록 · 제목 · 인용 · 표 · 펜스 · 수식 · 구분선 · 태그 · 주석. */
const NEW_BLOCK_RE =
  /^[ \t]*(?:$|[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)|#{1,6}(?:[ \t]|$)|>|\||`{3}|~{3}|\$\$|(?:[-*_][ \t]*){3,}$|<|%%)/;
/** `\` 를 뗄 수 있는 줄 — 제목 · 표의 줄바꿈은 없다. */
const NOT_PARAGRAPH_RE = /^[ \t]*(?:#{1,6}[ \t]|\|)/;

export function dropHardBreakBackslashes(content: string): string {
  if (!content.includes("\\\n")) return content;
  return mapOutsideCodeFences(content, (segment) => {
    const lines = segment.split("\n");
    let inMath = false;
    for (let i = 0; i < lines.length - 1; i++) {
      const line = lines[i]!;
      const lead = QUOTE_LEAD_RE.exec(line)![0];
      if (MATH_FENCE_RE.test(line.slice(lead.length))) inMath = !inMath;
      if (inMath || !line.endsWith("\\")) continue;
      const text = BACKSLASH_BREAK_RE.exec(line)?.[1];
      if (text === undefined || NOT_PARAGRAPH_RE.test(line.slice(lead.length))) continue;
      const next = lines[i + 1]!;
      const nextLead = QUOTE_LEAD_RE.exec(next)![0];
      if (quoteDepth(nextLead) !== quoteDepth(lead)) continue;
      if (!NEW_BLOCK_RE.test(next.slice(nextLead.length))) lines[i] = text;
    }
    return lines.join("\n");
  });
}

function quoteDepth(lead: string): number {
  return lead.split(">").length - 1;
}
