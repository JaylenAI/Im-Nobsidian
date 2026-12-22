import type { Processor, ProcessorInput, ProcessorOutput } from "../../types/convert.js";
import { indentWidth, LIST_MARKER_SOURCE, mapOutsideCodeFences } from "../../utils/md-regions.js";

/** 글이 없는 항목 줄 — 1 = 인용 접두, 2 = 들여쓰기 · 표식 · 할 일 칸. 바로 아랫줄이 3 = 더 들여쓴 그림이다. */
const EMPTY_ITEM_MEDIA_RE = new RegExp(
  `^((?:[ \\t]*>)*)([ \\t]*${LIST_MARKER_SOURCE}(?:[ \\t]+\\[.\\])?)[ \\t]*\\n\\1([ \\t]+)(!\\[.*)$`,
  "gm",
);

/**
 * 글이 없는 목록 항목과 그 첫 자식 그림을 한 줄로 — `- ![[그림.png]]`(ADR-077).
 *
 * Notion 은 항목의 그림을 자식으로만 품어 두 줄로 받는다. Obsidian 은 글이 없는 할 일 항목 `- [ ]` 를 체크박스가 아니라
 * 글자로 그린다(2026-12-22 1.12.4 실측). push 는 두 모양을 같은 블록으로 보낸다.
 *
 * pull 전용, order 122 — 주석 되살리기(120) 뒤 · 로컬 꼴 되살리기(130) 앞.
 */
export class ItemMediaJoiner implements Processor {
  readonly name = "ItemMediaJoiner";
  readonly order = 122;

  process(input: ProcessorInput): ProcessorOutput {
    if (input.context.direction !== "pull") {
      return { content: input.content, metadata: input.metadata };
    }
    const content = mapOutsideCodeFences(input.content, (segment) =>
      segment.replace(
        EMPTY_ITEM_MEDIA_RE,
        (match, quote: string, head: string, indent: string, media: string) =>
          indentWidth(indent) > indentWidth(/^[ \t]*/.exec(head)![0])
            ? `${quote}${head} ${media}`
            : match,
      ),
    );
    return { content, metadata: input.metadata };
  }
}
