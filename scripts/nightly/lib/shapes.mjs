/**
 * Notion 블록의 모양들 — 종류 × (글 · 빈 글 · 색 · 자식). 블록 API 로 만든다: 마크다운으로 만들면 마크다운이 못 적는 모양을
 * 시험하지 못한다. Notion 이 마크다운 모양을 바꾸면 이 묶음이 먼저 깨진다(2026-12-22 — 빈 항목 · 색 할 일).
 */
import { text } from "./notion.mjs";

const block = (type, data) => ({ type, [type]: data });
const para = (content, extra = {}) => block("paragraph", { rich_text: text(content), ...extra });
const run = (content, annotations, link) => ({
  type: "text",
  text: { content, ...(link ? { link: { url: link } } : {}) },
  annotations,
});
/** 모양 사이에 두는 문단 — 이웃 목록 · 인용끼리 붙지 않게. */
const spaced = (blocks) => blocks.flatMap((b, i) => [b, para(`사이 ${i + 1}`)]);

/**
 * 글 · 색 · 자식을 갖는 블록 하나의 변형 전부. `without` 은 마크다운이 옮기지 못해 빼는 변형이다.
 */
function variants(type, extra = {}, { children = true, without = [] } = {}) {
  const make = (content, more = {}) =>
    block(type, { rich_text: content ? text(content) : [], ...extra, ...more });
  const child = {
    children: [para("자식 문단"), block("bulleted_list_item", { rich_text: text("자식 항목") })],
  };
  const all = {
    글: make("글"),
    "빈 글": make(""),
    색: make("색", { color: "red" }),
    바탕색: make("바탕색", { color: "blue_background" }),
    "색 있는 빈 글": make("", { color: "red" }),
    ...(children && {
      자식: make("자식 있음", child),
      "글 없는 자식": make("", child),
      "색과 자식": make("색과 자식", { color: "green", ...child }),
    }),
  };
  return spaced(
    Object.entries(all)
      .filter(([name]) => !without.includes(name))
      .map(([, value]) => value),
  );
}

const IMAGE = "https://www.w3.org/assets/logos/w3c-2025-transitional/w3c-72x48.png";
const external = (url, caption) => ({
  type: "external",
  external: { url },
  ...(caption ? { caption: text(caption) } : {}),
});
const table = (rows, header) =>
  block("table", {
    table_width: rows[0].length,
    has_column_header: header.column,
    has_row_header: header.row,
    children: rows.map((cells) =>
      block("table_row", { cells: cells.map((cell) => (cell ? text(cell) : [])) }),
    ),
  });

export const SHAPES = {
  // 볼트의 빈 문단(`<br>`)에는 색을 적을 자리가 없다.
  문단: variants("paragraph", {}, { without: ["색 있는 빈 글"] }),
  글머리표: variants("bulleted_list_item"),
  번호: variants("numbered_list_item"),
  "할 일": variants("to_do", { checked: false }),
  "끝낸 할 일": variants("to_do", { checked: true }),
  인용: variants("quote"),
  토글: variants("toggle"),
  // 글 없는 콜아웃의 첫 자식을 Notion 의 마크다운은 콜아웃의 글과 같게 적는다.
  콜아웃: variants(
    "callout",
    { icon: { type: "emoji", emoji: "💡" } },
    { without: ["글 없는 자식"] },
  ),
  제목1: variants("heading_1", {}, { children: false }),
  제목2: variants("heading_2", {}, { children: false }),
  제목3: variants("heading_3", {}, { children: false }),
  "토글 제목": variants("heading_2", { is_toggleable: true }),
  "이어진 빈 항목": [
    ...["", "가", "", ""].map((c) => block("bulleted_list_item", { rich_text: c ? text(c) : [] })),
    para("사이"),
    ...["", "나", "", ""].map((c) => block("numbered_list_item", { rich_text: c ? text(c) : [] })),
    para("사이"),
    ...["", "다", "", ""].map((c) =>
      block("to_do", { rich_text: c ? text(c) : [], checked: false }),
    ),
  ],
  꾸밈: [
    block("paragraph", {
      rich_text: [
        run("굵게", { bold: true }),
        run(" 와 ", {}),
        run("기울임", { italic: true }),
        run(" 와 ", {}),
        run("취소", { strikethrough: true }),
        run(" 와 ", {}),
        run("밑줄", { underline: true }),
        run(" 와 ", {}),
        run("코드", { code: true }),
        run(" 와 ", {}),
        run("a\\|b <br> [[x]]", { code: true }),
        run(" 와 ", {}),
        run("`틱`", { code: true }),
        run(" 와 ", {}),
        run("모두", { bold: true, italic: true, strikethrough: true }),
        run(" 와 ", {}),
        run("빨강", { color: "red" }),
        run(" 와 ", {}),
        run("노랑 바탕", { color: "yellow_background" }),
        run(" 와 ", {}),
        run("링크", {}, "https://example.com/a?b=1&c=2"),
        run(" 와 ", {}),
        run("굵은 링크", { bold: true }, "https://example.com/"),
      ],
    }),
    block("paragraph", {
      rich_text: [
        ...text("식 "),
        { type: "equation", equation: { expression: "x_1 + y^2" } },
        ...text(" 끝"),
      ],
    }),
    para("첫 줄\n둘째 줄"),
  ],
  "글자인 기호": [
    "*별* _밑줄_ ~~물결~~ `틱`",
    "[대괄호](괄호) [[두 겹]] ![느낌]",
    "<b>태그</b> <br> &amp; & <",
    "$달러$ 5$ 와 6$",
    "==하이라이트== %%주석%%",
    "- 글머리표 아님",
    "1. 번호 아님",
    "# 제목 아님",
    "> 인용 아님",
    "---",
    "``` 펜스 아님",
    "| 표 | 아님 |",
    "C:\\Users\\",
  ].map((content) => para(content)),
  코드: [
    block("code", { language: "python", rich_text: text("def f():\n\treturn 1\n\n\nprint(f())") }),
    block("code", { language: "plain text", rich_text: text("```js\n안쪽 펜스\n```") }),
    // 코드의 설명(caption)은 Notion 의 마크다운에 없다.
    block("code", { language: "bash", rich_text: text("grep 'a\\|b' <x> [[y]] {color=\"red\"}") }),
    block("code", { language: "markdown", rich_text: text("> [!note] 제목\n> <br>\n---\n$`x`$") }),
    block("code", { language: "javascript", rich_text: [] }),
  ],
  "식 · 구분선": [
    block("equation", { expression: "\\int_0^1 x\\,dx" }),
    block("divider", {}),
    block("equation", { expression: "a = b \\\\\nc = d" }),
    para("끝"),
  ],
  표: [
    table(
      [
        ["가", "나"],
        ["1", "a|b"],
        ["", "끝"],
      ],
      { column: true, row: false },
    ),
    para("사이"),
    table(
      [
        ["가", "나"],
        ["1", "2"],
      ],
      { column: false, row: false },
    ),
    para("사이"),
    table(
      [
        ["가", "나"],
        ["1", "2"],
      ],
      { column: true, row: true },
    ),
  ],
  "링크 · 미디어": [
    block("bookmark", { url: "https://example.com/", caption: [] }),
    block("bookmark", { url: "https://example.com/b", caption: text("설명") }),
    block("embed", { url: "https://example.com/embed" }),
    block("image", external(IMAGE)),
    block("image", external(IMAGE, "그림 설명")),
    block("video", external("https://www.youtube.com/watch?v=aqz-KE-bpKQ")),
    block("audio", external("https://example.com/a.mp3")),
    block("pdf", external("https://example.com/a.pdf")),
    block("file", external("https://example.com/a.zip")),
    para("끝"),
  ],
  "콜아웃 속": [
    block("callout", {
      icon: { type: "emoji", emoji: "🔥" },
      rich_text: text("제목"),
      children: [
        block("code", { language: "javascript", rich_text: text("a()\n\nb()") }),
        para("코드 뒤 하나"),
        para("코드 뒤 둘"),
        block("quote", { rich_text: text("인용") }),
        block("to_do", { rich_text: text("할 일"), checked: true }),
        block("divider", {}),
        block("bulleted_list_item", { rich_text: [] }),
        block("bulleted_list_item", { rich_text: [] }),
      ],
    }),
  ],
  칼럼: [
    block("column_list", {
      children: ["왼쪽", "오른쪽"].map((side) =>
        block("column", { children: [para(side), para(`${side} 둘`)] }),
      ),
    }),
    para("끝"),
  ],
  "구분선으로 시작": [block("divider", {}), para("중요: 글"), block("divider", {}), para("끝")],
};
