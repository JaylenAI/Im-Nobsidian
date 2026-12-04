import type { Processor, ProcessorInput, ProcessorOutput } from "../../types/convert.js";

/**
 * 받은 노트는 줄바꿈 하나로 끝낸다(P29). 예전에는 frontmatter 가 있는 노트만 줄바꿈으로 끝나고 없는 노트는 줄바꿈 없이
 * 끝나, 같은 노트를 받은 볼트끼리 끝 한 글자가 달랐다. 실 볼트 노트 4,369개 중 4,306개(98.6%)가 줄바꿈으로 끝난다 — 흔한
 * 쪽에 맞추고, 줄바꿈 없이 끝나는 노트는 볼트가 받기 직전의 꼴이 있으면 로컬 꼴 되살리기(130)가, 없으면 메타 DB 가 되살린다.
 *
 * pull 전용, order 125 — 주석 되살리기(120) 뒤 · 로컬 꼴 되살리기(130) 앞.
 */
export class FinalNewline implements Processor {
  readonly name = "FinalNewline";
  readonly order = 125;

  process(input: ProcessorInput): ProcessorOutput {
    if (input.context.direction !== "pull" || input.content.trim() === "") {
      return { content: input.content, metadata: input.metadata };
    }
    return { content: `${input.content.replace(/\n+$/, "")}\n`, metadata: input.metadata };
  }
}
