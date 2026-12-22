import type {
  ConversionContext,
  ConversionPath,
  ConversionResult,
  Processor,
  ProcessorInput,
  ProcessorMetadata,
} from "../types/convert.js";
import { getLogger } from "../utils/logger.js";
import { MARKER_BRAND_RE } from "../constants/markers.js";

const INLINE_DB_PROBE = new RegExp(`%% ${MARKER_BRAND_RE}:inline-db`);

export class ConversionPipeline {
  private readonly preProcessors: Processor[] = [];
  private readonly postProcessors: Processor[] = [];

  registerPreProcessor(processor: Processor): void {
    this.preProcessors.push(processor);
    this.preProcessors.sort((a, b) => a.order - b.order);
  }

  registerPostProcessor(processor: Processor): void {
    this.postProcessors.push(processor);
    this.postProcessors.sort((a, b) => a.order - b.order);
  }

  /**
   * 토글 헤딩은 Markdown API 경로가 변환한다(`toggle-heading.ts`) — 블록 경로로 보내면 콜아웃이 옛 이모지 꼴로
   * 바뀐다(`CalloutTransformer`). 예전에 여기 있던 토글 헤딩 탐지는 띄어 쓴 마커를 찾아 한 번도 맞지 않았다.
   */
  selectPath(content: string): ConversionPath {
    const hasInlineDb = INLINE_DB_PROBE.test(content);
    const hasColumnLayout = />\s*\[!col\]/.test(content);

    if (hasInlineDb || hasColumnLayout) {
      return "block-api";
    }

    return "markdown-api";
  }

  convertToNotion(markdown: string, context: ConversionContext): ConversionResult {
    let input: ProcessorInput = {
      content: markdown,
      metadata: {},
      context,
    };

    for (const processor of this.preProcessors) {
      try {
        const output = processor.process(input);
        input = {
          content: output.content,
          metadata: output.metadata,
          context,
        };
      } catch (error) {
        logFailure(processor.name, context, error);
      }
    }

    return {
      content: input.content,
      properties: (input.metadata.properties as Record<string, unknown>) ?? {},
      images: input.metadata.images ?? [],
      preserveMarkers: input.metadata.preserveMarkers ?? [],
      deferredCode: input.metadata.deferredCode ?? [],
    };
  }

  convertToMarkdown(
    content: string,
    context: ConversionContext,
    metadata?: ProcessorMetadata,
  ): string {
    let input: ProcessorInput = {
      content,
      metadata: metadata ?? {},
      context,
    };

    for (const processor of this.postProcessors) {
      try {
        const output = processor.process(input);
        input = {
          content: output.content,
          metadata: output.metadata,
          context,
        };
      } catch (error) {
        logFailure(processor.name, context, error);
      }
    }

    return input.content;
  }
}

/**
 * 처리기의 실패를 남긴다 — 어느 노트인지와 이유 한 줄만. YAML 오류는 노트의 글을 통째로 들고 있어 그대로 남기면 로그에
 * 사용자의 글이 찍힌다.
 */
function logFailure(processor: string, context: ConversionContext, error: unknown): void {
  const reason = (error instanceof Error ? error.message : String(error)).split("\n")[0];
  getLogger().warn(`[${processor}] 변환 실패(${context.filePath}): ${reason}`);
}
