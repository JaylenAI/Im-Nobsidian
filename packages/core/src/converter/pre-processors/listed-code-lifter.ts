import type { Processor, ProcessorInput, ProcessorOutput } from "../../types/convert.js";
import { listedCodeToChildren } from "../listed-code.js";

/**
 * 목록 표시와 같은 줄에서 시작하는 코드(`- ```js`)를 제 줄로 내린다 — 규칙은 {@link listedCodeToChildren}.
 *
 * 뒤 단계의 코드 판정은 줄머리의 펜스만 본다. 내리지 않으면 여는 줄을 놓치고 닫는 줄을 여는 것으로 읽어, 그 뒤 글의
 * 하이라이트 · 위키링크를 코드 속 글자로 보고 바꾸지 않았다(P30).
 */
export class ListedCodeLifter implements Processor {
  readonly name = "ListedCodeLifter";
  // CommentStripper(11) 뒤 — 주석의 자리는 사용자가 적은 줄에서 잡는다. 코드를 보는 나머지 단계보다 앞이다.
  readonly order = 12;

  process(input: ProcessorInput): ProcessorOutput {
    if (input.context.direction !== "push") {
      return { content: input.content, metadata: input.metadata };
    }
    return { content: listedCodeToChildren(input.content), metadata: input.metadata };
  }
}
