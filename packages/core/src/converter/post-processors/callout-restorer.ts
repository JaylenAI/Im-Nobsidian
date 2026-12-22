import type { Processor, ProcessorInput, ProcessorOutput } from "../../types/convert.js";
import { MARKER_BRAND_RE } from "../../constants/markers.js";

const CALLOUT_PRESERVE_REGEX = new RegExp(
  `%% ${MARKER_BRAND_RE}:callout:type=(\\w+)(?:&foldable=(open|closed))? %%`,
  "g",
);

/**
 * 콜아웃 보존 마커를 `[!종류]` 로. 이모지로 시작하는 인용(`> ⚠️ **글**`)은 인용으로 둔다 — 옛 블록 변환(notion-to-md)이
 * 콜아웃을 그 꼴로 적어 콜아웃으로 되돌렸는데, 지금은 블록 방식도 NFM 의 `<callout>` 을 거친다. 그 규칙은 진짜 인용을
 * 콜아웃으로 바꿨다(2026-12-22, 실볼트).
 */
export class CalloutRestorer implements Processor {
  readonly name = "CalloutRestorer";
  readonly order = 20;

  process(input: ProcessorInput): ProcessorOutput {
    const content = input.content.replace(
      CALLOUT_PRESERVE_REGEX,
      (_match, type: string, foldable?: string) => {
        if (foldable) {
          const foldChar = foldable === "open" ? "+" : "-";
          return `[!${type}]${foldChar}`;
        }
        return `[!${type}]`;
      },
    );

    return {
      content,
      metadata: input.metadata,
    };
  }
}
