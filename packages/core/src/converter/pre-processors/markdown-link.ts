import type { Processor, ProcessorInput, ProcessorOutput } from "../../types/convert.js";
import { markdownEmbedsToWiki } from "../markdown-links.js";

/** 볼트 안을 가리키는 `![설명](그림.png)` 을 위키 임베드로 — 노트 링크를 푸는 `WikilinkResolver`(20)보다 앞이다(ADR-076). */
export class MarkdownEmbedNormalizer implements Processor {
  readonly name = "MarkdownEmbedNormalizer";
  readonly order = 18;

  process({ content, context, metadata }: ProcessorInput): ProcessorOutput {
    if (context.direction !== "push") return { content, metadata };
    return { content: markdownEmbedsToWiki(content, context.filePath), metadata };
  }
}
