import { describe, expect, it } from "vitest";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";
import { hoistInlineImages } from "../../src/converter/inline-forms.js";
import { nfmV1ToV2, nfmV2ToV1 } from "../../src/converter/nfm-v2.js";
import { nfmToBlocks } from "../../src/converter/nfm-to-blocks.js";
import { richTextToNfm } from "../../src/converter/blocks-to-nfm.js";

const IMG = "https://example.com/a.png";
const BADGE = `[![배지](${IMG})](https://example.com/p)`;
const CAPTION = `![[배지](https://example.com/p)](${IMG})`;

const send = (md: string): string => nfmV1ToV2(obsidianToNotionEnhanced(md)).trim();
const receive = (v2: string): string =>
  notionEnhancedToObsidian(nfmV2ToV1(v2, "1".repeat(32)).nfm).trim();

describe("Notion 이 그대로 받지 못하는 줄 안의 표기 (ADR-074)", () => {
  it("링크가 걸린 그림은 캡션에 링크를 건 그림으로 가고 그대로 돌아온다", () => {
    expect(send(BADGE)).toBe(CAPTION);
    expect(receive(CAPTION)).toBe(BADGE);
  });

  it("한 줄에 선 배지들은 저마다 한 블록이다 — 빈 문단이 남지 않는다", () => {
    expect(send(`${BADGE} ${BADGE}`)).toBe(`${CAPTION}\n\n${CAPTION}`);
  });

  it("Notion 이 맡은 파일은 링크로 감싸지 않는다", () => {
    const hosted =
      "https://prod-files-secure.s3.us-west-2.amazonaws.com/a/b/c.png?X-Amz-Signature=x";
    expect(receive(`![[글](https://example.com/p)](${hosted})`)).not.toContain("[![");
  });

  it("표 칸의 그림은 글자 ! 와 링크로 가고 그림으로 돌아온다", () => {
    const table = `| a | b |\n| --- | --- |\n| ![그림](${IMG}) | 글 |`;
    const sent = send(table);
    expect(sent).toContain(`<td>\\![그림](${IMG})</td>`);
    expect(receive(sent)).toBe(table);
  });

  it("표 칸의 배지는 그림으로 가는 ! 와 배지의 링크로 — 되돌아온다", () => {
    const table = `| a |\n| --- |\n| ${BADGE} [![](${IMG})](https://example.com/q) |`;
    expect(send(table)).toContain(`<td>[\\!](${IMG})[배지](https://example.com/p) `);
    expect(receive(send(table))).toBe(table);
  });

  it("웹 주소가 아닌 링크가 걸린 그림은 그림만 간다 — Notion 은 그 링크를 버린다", () => {
    expect(send(`[![배지](${IMG})](LICENSE)`)).toBe(`![배지](${IMG})`);
  });

  it("글 없는 링크는 주소를 글로 — 주소를 잃지 않는다", () => {
    expect(send("앞 [](https://example.com/x) 뒤")).toBe(
      "앞 [https://example.com/x](https://example.com/x) 뒤",
    );
    expect(send(`![](${IMG})`)).toBe(`![](${IMG})`);
  });

  it("없는 노트 링크 뒤의 괄호가 링크 주소로 읽히지 않는다", () => {
    const line = "가 [[없는 문서|이름]](`0.1`) 나";
    expect(send(line)).toBe("가 \\[\\[없는 문서|이름\\]\\](`0.1`) 나");
    expect(receive(send(line))).toBe(line);
    expect(send("말 [[1]](https://example.com/x)")).toBe("말 [[1]](https://example.com/x)");
  });

  it("줄을 넘는 인라인 코드는 한 줄로 이어진다 — 코드 펜스와 목록 경계는 그대로", () => {
    expect(send("- 가 `코드\n  이어짐` 나")).toBe("- 가 `코드 이어짐` 나");
    expect(send("```\n가 `코드\n이어짐` 나\n```")).toBe("```\n가 `코드\n이어짐` 나\n```");
    expect(send("- 가 `나\n- 다` 라")).toContain("\n- 다");
  });

  it("백틱 세 개만 든 인라인 코드가 옆 칸을 삼키지 않는다", () => {
    const table = "| a | b |\n| --- | --- |\n| ` ``` ` | `x` |\n| 나 | `y` |";
    expect(receive(send(table))).toBe(table);
  });

  it("글자인 \\![글](주소) 는 그림이 되지 않는다", () => {
    const line = `가 \\![그림](${IMG}) 나`;
    expect(receive(send(line))).toBe(line);
  });
});

describe("글에 섞인 그림 (ADR-074)", () => {
  it.each([
    ["문단", `가 ![x](${IMG}) 나`, `가 나\n![x](${IMG})`],
    ["목록 항목", `- 가 ![x](${IMG})\n- 나`, `- 가\n\t![x](${IMG})\n- 나`],
    ["자식이 있는 항목", `- 가 ![x](${IMG})\n    - 자식`, `- 가\n    ![x](${IMG})\n    - 자식`],
    ["인용", `> 가 ![x](${IMG})`, `> 가\n\t![x](${IMG})`],
    ["제목", `## 가 ![x](${IMG})`, `## 가\n![x](${IMG})`],
    ["그림뿐인 제목", `## ![x](${IMG})`, `![x](${IMG})`],
    [
      "토글 제목",
      `## 가 ![x](${IMG}) {toggle="true"}\n\t글`,
      `## 가 {toggle="true"}\n\t![x](${IMG})\n\t글`,
    ],
    [
      "토글",
      `<details>\n<summary>가 ![x](${IMG})</summary>\n\t글\n</details>`,
      `<details>\n<summary>가</summary>\n\t![x](${IMG})\n\t글\n</details>`,
    ],
    ["코드 속", `가 \`![x](${IMG})\` 나`, `가 \`![x](${IMG})\` 나`],
    ["코드 블록 속", `\`\`\`\n가 ![x](${IMG})\n\`\`\``, `\`\`\`\n가 ![x](${IMG})\n\`\`\``],
    ["홀로 선 그림", `\t![x](${IMG})`, `\t![x](${IMG})`],
  ])("%s", (_name, nfm, expected) => {
    expect(hoistInlineImages(nfm)).toBe(expected);
  });

  it("블록 방식도 같은 자리의 그림 블록으로 만든다", () => {
    const [item] = nfmToBlocks(`- 가 ![x](${IMG})`) as unknown as [
      { bulleted_list_item: { rich_text: unknown[]; children: { type: string }[] } },
    ];
    expect(item.bulleted_list_item.rich_text).toHaveLength(1);
    expect(item.bulleted_list_item.children.map((b) => b.type)).toEqual(["image"]);
  });
});

describe("블록 방식으로 받은 글 (ADR-074)", () => {
  const text = (content: string, extra: object = {}) =>
    ({ type: "text", text: { content }, plain_text: content, ...extra }) as never;

  it("백틱이 든 코드는 없는 길이의 백틱으로 감싼다", () => {
    expect(richTextToNfm([text("```", { annotations: { code: true } })])).toBe("` ``` `");
  });

  it("링크 앞의 느낌표는 글자로 남는다", () => {
    const link = { type: "text", text: { content: "글", link: { url: IMG } }, plain_text: "글" };
    expect(richTextToNfm([text("와!"), link as never])).toBe(`와\\![글](${IMG})`);
  });
});

describe("받은 수식의 기호는 그대로다 (ADR-074)", () => {
  it.each([
    ["수식 뒤에 글자가 붙은 노름", "노름 $\\|x\\|$가 크고 $\\|y\\|$ 는 작다"],
    ["간격", "식 $a\\:b$ 와 $a\\:b$가"],
    ["블록 수식", "$$\n\\|x\\| \\: \\{a\\}\n$$"],
    ["콜아웃 속", "> [!note] 노름\n> $\\|x\\|$가 크다"],
    ["표 칸", "| a | b |\n| --- | --- |\n| $\\|x\\|$가 | 가\\|나 |"],
    ["수식 곁의 글 파이프", "가 | 나 $\\|x\\|$가 | 다"],
  ])("%s", (_name, note) => {
    expect(receive(send(note))).toBe(note);
  });

  it("받은 인라인 코드의 \\\\: 도 그대로다", () => {
    expect(receive("가 <code>a\\:b</code> 나")).toBe("가 `a\\:b` 나");
  });
});
