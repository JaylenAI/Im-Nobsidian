/**
 * 야간 회귀가 Notion 을 직접 부르는 얇은 자리 — 검사 대상(core)과 다른 길로 만들고 읽어야, core 가 잘못 읽은 것을 core 로
 * 확인하지 않는다. 판(`Notion-Version`)은 core 의 상수를 읽는다.
 */
import { NOTION_API_VERSION } from "../../../packages/core/dist/index.js";

const PAUSE_MS = 350; // Notion 의 평균 3 req/s
const RETRIES = 6;
const RETRY_WAIT_MS = 2_000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function notion(method, path, body) {
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    const response = await fetch(`https://api.notion.com/v1/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
        "Notion-Version": NOTION_API_VERSION,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 429 || response.status >= 500) {
      await sleep(Number(response.headers.get("retry-after") ?? 0) * 1_000 || RETRY_WAIT_MS);
      continue;
    }
    await sleep(PAUSE_MS);
    const json = await response.json();
    if (!response.ok)
      throw new Error(`${method} ${path.split("/")[0]} ${response.status}: ${json.message}`);
    return json;
  }
  throw new Error(`${method} ${path.split("/")[0]}: ${RETRIES}번 다시 했지만 답이 없다`);
}

export const text = (content) => [{ type: "text", text: { content } }];

export async function createPage(parentId, title, children = []) {
  const page = await notion("POST", "pages", {
    parent: { page_id: parentId },
    properties: { title: { title: text(title) } },
    ...(children.length ? { children } : {}),
  });
  return page.id;
}

export const trashPage = (id) => notion("PATCH", `pages/${id}`, { in_trash: true });

export async function childrenOf(id) {
  const out = [];
  let cursor;
  do {
    const query = `page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`;
    const page = await notion("GET", `blocks/${id}/children?${query}`);
    out.push(...page.results);
    cursor = page.has_more ? page.next_cursor : undefined;
  } while (cursor);
  return out;
}

/** 하위 페이지 제목 → id. */
export async function childPages(id) {
  const pages = (await childrenOf(id)).filter((block) => block.type === "child_page");
  return new Map(pages.map((block) => [block.child_page.title, block.id]));
}

/** 견줄 필드 — 블록마다 다른 id · 시각 · 만든 이는 뺀다. */
const FIELDS = [
  "color",
  "checked",
  "language",
  "is_toggleable",
  "expression",
  "has_column_header",
  "has_row_header",
  "table_width",
];

/** 블록 트리 — 한 줄에 블록 하나. 두 페이지의 글이 같으면 Notion 에서 같은 모양이다. */
export async function treeOf(id, depth = 0) {
  const lines = [];
  for (const block of await childrenOf(id)) {
    lines.push("  ".repeat(depth) + describe(block));
    const referenced = block.type === "synced_block" && block.synced_block.synced_from !== null;
    if (block.has_children && !referenced && block.type !== "child_page") {
      lines.push(...(await treeOf(block.id, depth + 1)));
    }
  }
  return lines;
}

function describe(block) {
  const data = block[block.type] ?? {};
  const parts = [block.type];
  for (const field of FIELDS) {
    if (data[field] !== undefined && data[field] !== "default" && data[field] !== false) {
      parts.push(`${field}=${data[field]}`);
    }
  }
  if (data.icon?.emoji) parts.push(`icon=${data.icon.emoji}`);
  const url = data.url ?? data.external?.url;
  if (url) parts.push(`url=${url}`);
  if (data.rich_text) parts.push(richText(data.rich_text));
  if (data.caption?.length) parts.push(`caption=${richText(data.caption)}`);
  if (data.cells) parts.push(data.cells.map(richText).join(" | "));
  return parts.join(" ");
}

/** 꾸밈이 같은 이웃 조각은 잇는다 — Notion 은 같은 글을 다르게 쪼개 돌려준다. */
function richText(runs) {
  const merged = [];
  for (const run of runs) {
    const { color, ...marks } = run.annotations;
    const style = [
      ...Object.keys(marks).filter((mark) => marks[mark]),
      ...(color === "default" ? [] : [color]),
      ...(run.type === "text" ? [] : [run.type]),
      ...(run.href ? [run.href] : []),
    ].join(",");
    const last = merged.at(-1);
    if (last?.style === style) last.text += run.plain_text;
    else merged.push({ style, text: run.plain_text });
  }
  return merged
    .map(({ style, text }) => (style ? `[${JSON.stringify(text)} ${style}]` : JSON.stringify(text)))
    .join("");
}
