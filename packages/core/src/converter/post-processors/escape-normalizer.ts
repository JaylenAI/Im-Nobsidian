import { mapOutsideCodeFences } from "../../utils/md-regions.js";

/**
 * Notion → md 산출물의 과잉 이스케이프를 정규화한다(F27·F30 계열).
 *
 * - `\:` → `:` — 콜론은 마크다운에서 이스케이프가 불필요하고(CommonMark 상
 *   `\:` 는 `:` 와 동일 의미), 이 이스케이프가 보존 마커
 *   (`%% im-nobsidian\:local-image\:... %%`)와 표 셀(`\:---\:`)을 깨뜨린다.
 * - `\[^1\]`/`\[^` → `[^1]`/`[^` — FootnoteGuard 가 push 때 이스케이프한
 *   각주 토큰을 원형으로 되돌린다(F25 왕복 복원).
 *
 * 코드와 수식을 가린 채(`maskCode`) 부른다 — 수식의 `\:` 는 간격이다(ADR-074). 예전에는 파이프라인의
 * 후처리기여서 수식과 인라인 코드의 `\:` 도 풀었다.
 */
export function normalizeEscapes(content: string): string {
  return mapOutsideCodeFences(content, (segment) =>
    segment
      .replace(/\\\[\^([^\]\\\n]+)\\\]/g, "[^$1]")
      .replace(/\\\[\^/g, "[^")
      .replace(/\\:/g, ":"),
  );
}
