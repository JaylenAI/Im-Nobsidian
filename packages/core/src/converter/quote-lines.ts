/**
 * 인용의 줄과 인용 블록(P29) — 볼트와 Notion 이 「여러 줄 인용 하나」 와 「인용 여럿」 을 다르게 적는다.
 *
 * - 볼트: 빈 줄 없이 이은 `> a` `> b` 는 인용 하나(두 줄). 빈 줄로 띄운 `> a` · `> b` 는 인용 둘
 * - Notion v1: 줄마다 인용 블록이다. 한 인용 안의 줄바꿈은 `<br>` 로 온다(2026-12-04 실측: 블록 둘이 `> a\n> b`,
 *   글에 줄바꿈이 든 블록 하나가 `> a<br>b`)
 *
 * 예전에는 이 둘을 그대로 옮겨, 볼트의 두 줄 인용 하나가 Notion 에서 인용 블록 둘이 되고 Notion 의 인용 블록 둘이 볼트에서
 * 두 줄 인용 하나가 됐다. 여기서 둘을 맞춘다. 콜아웃 · 토글 · 칼럼 안의 인용은 그쪽 규칙(본문의 줄마다 블록)을 따르므로
 * 건드리지 않는다.
 */
import { codeLineMask, LIST_MARKER_SOURCE } from "../utils/md-regions.js";

/**
 * 인용 줄 안에 이어 붙여도 되는 글 — 목록 · 제목 · 표 · 펜스 · 겹인용 · 콜아웃 머리 · 태그 · 임베드(`![[…]]` · `![](…)`)로
 * 시작하거나 `%%` 주석 · 보존 마커를 품은 줄은 따로 둔다. 임베드는 미디어 블록이 되고, 마커는 제 줄에서 지워지거나 되살아난다.
 * 빈 목록 항목은 표시 하나로 끝난다(`-`).
 */
const JOINABLE_TEXT_RE = new RegExp(
  String.raw`^(?!${LIST_MARKER_SOURCE}(?:[ \t]|$)|#|\||\`{3}|~~~|\$\$|>|\[!|<|!\[)(?!.*%%)\S`,
);

const OBSIDIAN_QUOTE_RE = /^([ \t]*)>(?: (.*)|)$/;
const CALLOUT_HEAD_RE = /^\s*\[![^\]]*\]/;

/**
 * push — 빈 줄 없이 이은 평범한 인용 줄을 `<br>` 로 한 인용에 담는다. 콜아웃 본문은 둔다(콜아웃 머리 뒤 같은 들여쓰기의
 * `>` 줄).
 */
export function joinQuoteLines(content: string): string {
  const inCode = codeLineMask(content);
  const out: string[] = [];
  let calloutLead: string | null = null;
  let plainLead: string | null = null;
  for (const [i, line] of content.split("\n").entries()) {
    const m = OBSIDIAN_QUOTE_RE.exec(line);
    // 콜아웃 속 코드 — 그 뒤도 콜아웃 본문이다. 예전에는 코드에서 끊겨, 코드 뒤 본문 줄들이 한 문단으로 붙었다(P30).
    if (inCode[i] && m && m[1] === calloutLead) {
      out.push(line);
      continue;
    }
    if (inCode[i]) {
      calloutLead = null;
      plainLead = null;
      out.push(line);
      continue;
    }
    if (!m) {
      calloutLead = null;
      plainLead = null;
      out.push(line);
      continue;
    }
    const lead = m[1]!;
    const text = m[2] ?? "";
    if (CALLOUT_HEAD_RE.test(text)) {
      calloutLead = lead;
      plainLead = null;
      out.push(line);
      continue;
    }
    if (calloutLead !== null && lead === calloutLead) {
      out.push(line);
      continue;
    }
    calloutLead = null;
    const prev = out[out.length - 1];
    if (
      plainLead === lead &&
      prev !== undefined &&
      JOINABLE_TEXT_RE.test(text) &&
      JOINABLE_TEXT_RE.test(prev.slice(lead.length + 2))
    ) {
      out[out.length - 1] = `${prev}<br>${text}`;
      continue;
    }
    plainLead = JOINABLE_TEXT_RE.test(text) ? lead : null;
    out.push(line);
  }
  return out.join("\n");
}

const NFM_QUOTE_RE = /^([\t ]*)> (?!\[!)(.*)$/;
const CONTAINER_OPEN_RE = /^\s*<(callout|details|columns?|tabs|synced_block)\b[^>]*>\s*$/;
const CONTAINER_CLOSE_RE = /^\s*<\/(callout|details|columns?|tabs|synced_block)>\s*$/;
const BR_RE = /<br\s*\/?>/g;

/**
 * pull — Notion 의 인용 블록이 잇달아 오면 가르는 줄을 끼워 따로 된 인용으로, 한 인용 안의 `<br>` 은 `>` 줄로 편다. 컨테이너
 * 안(콜아웃 · 토글 · 칼럼 · 탭 · 동기화 블록)은 둔다.
 *
 * @param separator 가르는 줄의 글 — 변환 중에는 빈 줄이 콜아웃 본문 잇기에 지워지므로 자리 글자를 두고, 변환이 끝날 때
 *   빈 줄로 바꾼다(`enhanced-md-converter` 의 `QUOTE_AFTER_CONTAINER`).
 */
export function splitQuoteBlocks(nfm: string, separator = ""): string {
  const inCode = codeLineMask(nfm);
  const out: string[] = [];
  let depth = 0;
  let prevLead: string | null = null;
  // 인용 뒤의 빈 줄 — 다음 줄이 같은 깊이의 인용이면 가르는 줄 하나가 되고, 아니면 그대로 돌려놓는다.
  let blanks = 0;
  for (const [i, line] of nfm.split("\n").entries()) {
    if (inCode[i]) {
      for (; blanks > 0; blanks--) out.push("");
      prevLead = null;
      out.push(line);
      continue;
    }
    if (line.trim() === "" && prevLead !== null) {
      blanks++;
      continue;
    }
    if (CONTAINER_OPEN_RE.test(line)) depth++;
    else if (CONTAINER_CLOSE_RE.test(line)) depth = Math.max(0, depth - 1);
    const m: RegExpExecArray | null = depth === 0 ? NFM_QUOTE_RE.exec(line) : null;
    if (m && prevLead === m[1]!) {
      out.push(`${m[1]!}${separator}`);
    } else {
      for (; blanks > 0; blanks--) out.push("");
    }
    blanks = 0;
    if (!m) {
      prevLead = null;
      out.push(line);
      continue;
    }
    const lead: string = m[1]!;
    prevLead = lead;
    out.push(`${lead}> ${m[2]!.replace(BR_RE, `\n${lead}> `)}`);
  }
  for (; blanks > 0; blanks--) out.push("");
  return out.join("\n");
}
