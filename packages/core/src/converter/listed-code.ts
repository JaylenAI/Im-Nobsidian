/**
 * 목록 표시와 같은 줄에서 시작하는 코드 펜스(`- ```js`) → 빈 항목의 자식 코드 (push).
 *
 * Obsidian 은 이것을 항목 안의 코드로 그린다. NFM 의 코드 블록은 제 줄에서 시작하므로 그대로 보내면 여는 줄은 항목의
 * 글이 되고 «닫는» 펜스가 새 코드를 열어, 노트의 나머지 글이 모두 코드 안으로 들어갔다(2026-12-22 실 Notion). 빈
 * 항목(`-`) 아래 들여쓴 펜스는 Notion 에서 같은 모양의 블록이다 — Notion 이 두 꼴을 똑같이 돌려준다(실측).
 *
 * 닫히지 않은 펜스는 그대로 둔다 — 어디까지가 코드인지 모른다.
 */
import { LIST_MARKER_SOURCE, scanCodeFences } from "../utils/md-regions.js";

/** 펜스 앞 — 그룹 1 = 인용 표시 · 들여쓰기, 2 = 목록 표시와 그 뒤 여백. */
const LISTED_LEAD_RE = new RegExp(String.raw`^([\t >]*)(${LIST_MARKER_SOURCE}[\t ]+)$`);

export function listedCodeToChildren(content: string): string {
  const lines = content.split("\n");
  for (const fence of scanCodeFences(content)) {
    if (fence.close === null) continue;
    const lead = LISTED_LEAD_RE.exec(fence.lead);
    if (!lead) continue;
    const [, before, marker] = lead as unknown as [string, string, string];
    const opening = lines[fence.open]!.slice(fence.lead.length);
    lines[fence.open] =
      `${before}${marker.trimEnd()}\n${before}${marker.replace(/\S/g, " ")}${opening}`;
  }
  return lines.join("\n");
}
