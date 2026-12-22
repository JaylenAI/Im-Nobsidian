/**
 * 무작위 볼트 노트 — 사람이 흔히 쓰는 블록을 섞는다(P28). 글자는 기호가 겹쳐 뜻이 바뀌지 않게 좁은 집합에서 고른다 —
 * 마크다운 기호 자체를 무작위로 섞는 것은 변환이 아니라 파서를 시험하게 된다.
 */
import fc from "fast-check";

const WORDS = ["가나", "다라", "마바", "alpha", "beta", "gamma", "123", "사아", "자차"] as const;

const word = fc.constantFrom(...WORDS);

const plainText = fc.array(word, { minLength: 1, maxLength: 5 }).map((w) => w.join(" "));

/** 코드에 흔한 기호 — 변환기가 아는 태그 · 마커 · escape 와 겹친다. */
const symbols = fc.constantFrom(
  "a\\|b",
  "<br>",
  "[[가나]]",
  '{color="red"}',
  "==다라==",
  "%%마바%%",
  "\\[x\\]",
  "![a](b.png)",
  "<details>",
);

/** 인라인 — 글 · 굵게 · 기울임(두 표기) · 취소선 · 코드 · 수식 · 링크 · 위키링크 · 주석. */
const inline = fc
  .array(
    fc.oneof(
      { weight: 5, arbitrary: plainText },
      { weight: 1, arbitrary: plainText.map((t) => `**${t}**`) },
      { weight: 1, arbitrary: plainText.map((t) => `*${t}*`) },
      { weight: 1, arbitrary: plainText.map((t) => `_${t}_`) },
      { weight: 1, arbitrary: plainText.map((t) => `__${t}__`) },
      { weight: 1, arbitrary: fc.tuple(word, word).map(([a, b]) => `**${a} _${b}_**`) },
      { weight: 1, arbitrary: plainText.map((t) => `~~${t}~~`) },
      { weight: 1, arbitrary: word.map((t) => `\`${t}\``) },
      { weight: 1, arbitrary: symbols.map((t) => `\`${t}\``) },
      // 글자인 기호 — escape 가 풀리면 서식이 된다.
      { weight: 1, arbitrary: word.map((t) => `\\_${t}\\_`) },
      { weight: 1, arbitrary: fc.constantFrom("$x_1 + y_2$", "a_b_c", "C:\\Users") },
      { weight: 1, arbitrary: word.map((t) => `[${t}](https://example.com/a_b_)`) },
      { weight: 1, arbitrary: word.map((t) => `[🔊 ${t}](https://example.com/a.mp3)`) },
      { weight: 1, arbitrary: word.map((t) => `[[${t}]]`) },
      { weight: 1, arbitrary: plainText.map((t) => `%%${t}%%`) },
    ),
    { minLength: 1, maxLength: 4 },
  )
  .map((parts) => parts.join(" "));

const paragraph = inline;
/** 줄 끝 `\` 로 줄을 바꾼 문단. */
const hardBreak = fc.tuple(plainText, plainText).map(([a, b]) => `${a}\\\n${b}`);
const media = plainText.map((t) => `[🎬 ${t}](https://example.com/v.mp4)`);
const heading = fc
  .tuple(fc.integer({ min: 1, max: 3 }), plainText)
  .map(([level, text]) => `${"#".repeat(level)} ${text}`);
const bullets = fc
  .array(fc.tuple(fc.boolean(), inline), { minLength: 1, maxLength: 4 })
  .map((items) =>
    items.map(([nested, text], i) => `${nested && i > 0 ? "\t" : ""}- ${text}`).join("\n"),
  );
/** 항목 바로 밑의 자식 문단 — 목록 자식은 그 뒤에 온다. */
const childParagraph = fc
  .tuple(plainText, plainText, fc.option(plainText))
  .map(([a, b, c]) => `- ${a}\n    ${b}${c === null ? "" : `\n    - ${c}`}`);
/** 글자인 블록 표지. */
const literalMarker = fc
  .tuple(fc.constantFrom("\\#", "\\-", "1\\."), plainText)
  .map(([marker, text]) => `${marker} ${text}`);
const numbered = fc
  .array(inline, { minLength: 1, maxLength: 3 })
  .map((items) => items.map((text, i) => `${i + 1}. ${text}`).join("\n"));
const tasks = fc
  .array(fc.tuple(fc.boolean(), plainText), { minLength: 1, maxLength: 3 })
  .map((items) => items.map(([done, text]) => `- [${done ? "x" : " "}] ${text}`).join("\n"));
const quote = inline.map((text) => `> ${text}`);
/** 코드로 적은 콜아웃 예제. */
const calloutLine = fc.constant("> [!note] 제목");
const code = fc
  .tuple(
    fc.constantFrom("", "python", "typescript", "bash"),
    fc.array(fc.oneof({ weight: 3, arbitrary: plainText }, symbols, calloutLine), {
      minLength: 1,
      maxLength: 3,
    }),
  )
  .map(([lang, lines]) => `\`\`\`${lang}\n${lines.join("\n")}\n\`\`\``);
/** 목록 표시와 같은 줄에서 시작하는 코드. */
const listedCode = fc
  .tuple(fc.constantFrom("-", "*", "1."), fc.array(plainText, { minLength: 1, maxLength: 3 }))
  .map(([marker, lines]) => {
    const pad = " ".repeat(marker.length + 1);
    return [`${marker} \`\`\`python`, ...lines.map((l) => pad + l), `${pad}\`\`\``].join("\n");
  });
const callout = fc
  .tuple(fc.constantFrom("note", "tip", "warning", "info"), plainText, inline)
  .map(([type, title, body]) => `> [!${type}] ${title}\n> ${body}`);
const table = fc
  .tuple(plainText, plainText, fc.array(fc.tuple(word, word), { minLength: 1, maxLength: 3 }))
  .map(
    ([a, b, rows]) =>
      `| ${a} | ${b} |\n| --- | --- |\n${rows.map(([x, y]) => `| ${x} | ${y} |`).join("\n")}`,
  );
const rule = fc.constant("---");

const block = fc.oneof(
  { weight: 6, arbitrary: paragraph },
  { weight: 1, arbitrary: hardBreak },
  { weight: 1, arbitrary: media },
  { weight: 1, arbitrary: listedCode },
  { weight: 1, arbitrary: childParagraph },
  { weight: 1, arbitrary: literalMarker },
  { weight: 2, arbitrary: heading },
  { weight: 2, arbitrary: bullets },
  { weight: 1, arbitrary: numbered },
  { weight: 1, arbitrary: tasks },
  { weight: 1, arbitrary: quote },
  { weight: 1, arbitrary: code },
  { weight: 1, arbitrary: callout },
  { weight: 1, arbitrary: table },
  { weight: 1, arbitrary: rule },
);

/** 접은 콜아웃 · 토글 — 안에 문단 · 목록 · 코드. */
const foldedCallout = fc
  .tuple(
    fc.constantFrom("[!note]-", "[!faq]+", "[!toggle]-"),
    plainText,
    fc.array(fc.oneof(paragraph, bullets, code), { minLength: 1, maxLength: 3 }),
  )
  .map(([head, title, body]) => {
    const lines = body.join("\n\n").split("\n");
    return [`${head} ${title}`, ...lines].map((line) => (line ? `> ${line}` : ">")).join("\n");
  });
const footnote = fc.tuple(plainText, plainText).map(([a, b]) => `${a}[^1]\n\n[^1]: ${b}`);

const richBlock = fc.oneof(
  { weight: 8, arbitrary: block },
  { weight: 1, arbitrary: foldedCallout },
  { weight: 1, arbitrary: footnote },
  { weight: 1, arbitrary: plainText.map((t) => `==${t}== 과 <u>${t}</u>`) },
);

const frontmatter = fc
  .record(
    {
      tags: fc.array(word, { minLength: 1, maxLength: 3 }).map((t) => `tags: [${t.join(", ")}]`),
      aliases: word.map((t) => `aliases:\n  - ${t}`),
      date: fc.constantFrom("date: 2026-12-22", "at: 2026-12-22T09:30"),
      text: plainText.map((t) => `메모: "${t}"`),
      done: fc.boolean().map((d) => `done: ${d}`),
    },
    { requiredKeys: [] },
  )
  .map((keys) => Object.values(keys))
  .map((lines) => (lines.length ? `---\n${lines.join("\n")}\n---\n` : ""));

/** 속성과 블록 1~6개를 빈 줄로 잇는다. 속성 없이 가로줄로 시작하면 앞에 빈 줄을 둔다 — 아니면 속성으로 읽힌다. */
export const vaultNote = fc
  .tuple(frontmatter, fc.array(block, { minLength: 1, maxLength: 6 }))
  .map(([head, blocks]) => {
    const body = `${blocks.join("\n\n")}\n`;
    return head !== "" || blocks[0] === "---" ? `${head}\n${body}` : body;
  });

/** 접은 콜아웃 · 각주 · 하이라이트까지 섞은 노트 — 같은 볼트 왕복에 쓴다. */
export const richNote = fc
  .tuple(frontmatter, fc.array(richBlock, { minLength: 1, maxLength: 6 }))
  .map(([head, blocks]) => {
    const body = `${blocks.join("\n\n")}\n`;
    return head !== "" || blocks[0] === "---" ? `${head}\n${body}` : body;
  });
