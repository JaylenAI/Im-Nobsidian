/**
 * 무작위 볼트 노트 — 사람이 흔히 쓰는 블록을 섞는다(P28). 글자는 기호가 겹쳐 뜻이 바뀌지 않게 좁은 집합에서 고른다 —
 * 마크다운 기호 자체를 무작위로 섞는 것은 변환이 아니라 파서를 시험하게 된다.
 */
import fc from "fast-check";

const WORDS = ["가나", "다라", "마바", "alpha", "beta", "gamma", "123", "사아", "자차"] as const;

const word = fc.constantFrom(...WORDS);

const plainText = fc.array(word, { minLength: 1, maxLength: 5 }).map((w) => w.join(" "));

/** 인라인 — 글 · 굵게 · 기울임 · 코드 · 위키링크 · 주석. */
const inline = fc
  .array(
    fc.oneof(
      { weight: 5, arbitrary: plainText },
      { weight: 1, arbitrary: plainText.map((t) => `**${t}**`) },
      { weight: 1, arbitrary: plainText.map((t) => `*${t}*`) },
      { weight: 1, arbitrary: word.map((t) => `\`${t}\``) },
      { weight: 1, arbitrary: word.map((t) => `[[${t}]]`) },
      { weight: 1, arbitrary: plainText.map((t) => `%%${t}%%`) },
    ),
    { minLength: 1, maxLength: 4 },
  )
  .map((parts) => parts.join(" "));

const paragraph = inline;
const heading = fc
  .tuple(fc.integer({ min: 1, max: 3 }), plainText)
  .map(([level, text]) => `${"#".repeat(level)} ${text}`);
const bullets = fc
  .array(fc.tuple(fc.boolean(), inline), { minLength: 1, maxLength: 4 })
  .map((items) =>
    items.map(([nested, text], i) => `${nested && i > 0 ? "\t" : ""}- ${text}`).join("\n"),
  );
const numbered = fc
  .array(inline, { minLength: 1, maxLength: 3 })
  .map((items) => items.map((text, i) => `${i + 1}. ${text}`).join("\n"));
const tasks = fc
  .array(fc.tuple(fc.boolean(), plainText), { minLength: 1, maxLength: 3 })
  .map((items) => items.map(([done, text]) => `- [${done ? "x" : " "}] ${text}`).join("\n"));
const quote = inline.map((text) => `> ${text}`);
const code = fc
  .tuple(
    fc.constantFrom("", "python", "typescript", "bash"),
    fc.array(plainText, { minLength: 1, maxLength: 3 }),
  )
  .map(([lang, lines]) => `\`\`\`${lang}\n${lines.join("\n")}\n\`\`\``);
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

/** 블록 1~6개를 빈 줄로 잇는다. 가로줄로 시작하지 않는다(frontmatter 로 읽힌다). */
export const vaultNote = fc
  .array(block, { minLength: 1, maxLength: 6 })
  .filter((blocks) => blocks[0] !== "---")
  .map((blocks) => `${blocks.join("\n\n")}\n`);
