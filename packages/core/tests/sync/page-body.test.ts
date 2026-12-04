/**
 * S-03 — 자식 페이지 · 자식 DB 가 있는 페이지의 본문 push.
 *
 * 예전에는 자식이 있으면 본문 push 를 통째로 건너뛰고도 동기화됨으로 기록해, 폴더 노트에서
 * 고친 내용이 Notion 에 영영 가지 않았다. 이제는 삭제를 허용하지 않고 보내고(자식이 있으면
 * Notion 이 아무것도 바꾸지 않고 거절한다), 거절되면 자식 태그를 제자리에 되돌려 다시 보낸다.
 */
import { describe, it, expect, vi } from "vitest";
import { notionBodyToObsidian, replacePageBody } from "../../src/sync/page-body.js";
import { createDefaultPipeline } from "../../src/converter/pipeline-factory.js";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";
import { rewriteDbPlaceholders } from "../../src/sync/db-placeholder-rewriter.js";

const PAGE_ID = "3e813b18d38281a3a1f2c3d4e5f60eb0";
const DB_ID = "060db215aaaa4bbbbcccc1234567d466";
const PAGE_TAG = `<page url="https://app.notion.com/p/${PAGE_ID}">S03 자식 페이지</page>`;
const DB_TAG = `<database url="https://app.notion.com/p/${DB_ID}" inline="true" data-source-url="collection://16a332b6-0000-4000-8000-00000000dabd">S03 자식 DB</database>`;
/** Notion 이 돌려주는 본문 — 블록 사이 빈 줄 없이, 자식은 태그로. */
const REMOTE = `첫 문단 A\n## 제목 H\n둘째 문단 B\n${PAGE_TAG}\n${DB_TAG}\n`;

function validationError(message: string): Error {
  return Object.assign(new Error(message), { code: "validation_error", status: 400 });
}

const WOULD_DELETE = validationError(
  "This operation would delete 2 child page(s), database(s), or meeting note(s): …",
);

function clientWith(remote: string, ...replies: Array<Error | undefined>) {
  const replacePageMarkdown = vi.fn();
  for (const reply of replies) {
    if (reply) replacePageMarkdown.mockRejectedValueOnce(reply);
    else replacePageMarkdown.mockResolvedValueOnce({ markdown: "" });
  }
  return {
    replacePageMarkdown,
    getPageMarkdown: vi
      .fn()
      .mockResolvedValue({ markdown: remote, truncated: false, unknown_block_ids: [] }),
  };
}

describe("replacePageBody — 자식을 지우지 않고 본문 교체 (S-03)", () => {
  it("자식이 없는 페이지는 한 번 보내고 끝 — 추가 조회 없음", async () => {
    const client = clientWith("", undefined);
    await replacePageBody(client as never, "p", "본문");
    expect(client.replacePageMarkdown).toHaveBeenCalledTimes(1);
    expect(client.getPageMarkdown).not.toHaveBeenCalled();
  });

  it("삭제 거절이면 지금 본문의 자식 태그를 제자리에 되돌려 다시 보낸다", async () => {
    const client = clientWith(REMOTE, WOULD_DELETE, undefined);
    const local = `첫 문단 A1\n\n[[S03 자식 페이지]]\n\n**S03 자식 DB** *(Notion DB)*%%im-nobsidian:child-database:id=${DB_ID}%%\n`;

    await replacePageBody(client as never, "p", local);

    expect(client.getPageMarkdown).toHaveBeenCalledWith("p");
    expect(client.replacePageMarkdown).toHaveBeenCalledTimes(2);
    expect(client.replacePageMarkdown.mock.calls[1]![1]).toBe(
      `첫 문단 A1\n\n${PAGE_TAG}\n\n${DB_TAG}\n`,
    );
  });

  it("다시 보내도 거절되면 Notion 이 말한 사유를 담아 실패로 올린다", async () => {
    const client = clientWith(
      REMOTE,
      WOULD_DELETE,
      validationError("Content exceeds the maximum length."),
    );
    await expect(replacePageBody(client as never, "p", "[[S03 자식 페이지]]\n")).rejects.toThrow(
      /본문 교체를 거절.*Content exceeds the maximum length\./,
    );
  });

  it("되돌릴 자식이 없으면 처음 거절을 그대로 올린다 — 사유를 뭉개지 않는다", async () => {
    const other = validationError("body.children should be defined");
    const client = clientWith("자식 없는 본문\n", other);
    await expect(replacePageBody(client as never, "p", "본문")).rejects.toBe(other);
    expect(client.replacePageMarkdown).toHaveBeenCalledTimes(1);
  });

  it("거절이 아닌 오류(5xx · 연결)는 되돌리기를 시도하지 않고 그대로 올린다", async () => {
    const outage = Object.assign(new Error("Bad Gateway"), { status: 502 });
    const client = clientWith(REMOTE, outage);
    await expect(replacePageBody(client as never, "p", "본문")).rejects.toBe(outage);
    expect(client.getPageMarkdown).not.toHaveBeenCalled();
  });

  it("자식이 컨테이너로 옮겨 가면 같은 본문을 한 번 더 보낸다 — Notion 이 그 컨테이너를 맨 위에 두는 일이 있다", async () => {
    // 실측(2026-10-04, S-28): 맨 바깥의 자식 DB 둘을 한 번에 콜아웃 · 토글로 옮기면 뒤 컨테이너가 페이지 맨
    // 위에 놓였다. 같은 본문을 다시 보내면 제자리로 갔다.
    const client = clientWith(REMOTE, WOULD_DELETE, undefined, undefined);
    const local = `첫 문단 A\n\n<callout icon="📝">\n\t[[S03 자식 페이지]]\n</callout>\n\n**S03 자식 DB** *(Notion DB)*%%im-nobsidian:child-database:id=${DB_ID}%%\n`;

    await replacePageBody(client as never, "p", local);

    const sent = `첫 문단 A\n\n<callout icon="📝">\n\t${PAGE_TAG}\n</callout>\n\n${DB_TAG}\n`;
    expect(client.replacePageMarkdown).toHaveBeenCalledTimes(3);
    expect(client.replacePageMarkdown.mock.calls[1]![1]).toBe(sent);
    expect(client.replacePageMarkdown.mock.calls[2]![1]).toBe(sent);
  });

  it(".base 임베드는 DB id 로 맞춘다 — 자식 DB 가 있을 때만, .base 경로만 묻는다", async () => {
    const client = clientWith(REMOTE, WOULD_DELETE, undefined);
    const databaseIdsOfBase = vi.fn().mockResolvedValue([DB_ID]);
    const local =
      "> 📎 다른 이름.base %% im-nobsidian:local-file:%ED%8F%B4%EB%8D%94%2F%EB%8B%A4%EB%A5%B8%20%EC%9D%B4%EB%A6%84.base %%\n\n[[S03 자식 페이지]]\n";

    await replacePageBody(client as never, "p", local, { databaseIdsOfBase });

    expect(databaseIdsOfBase).toHaveBeenCalledTimes(1);
    expect(databaseIdsOfBase).toHaveBeenCalledWith("폴더/다른 이름.base");
    expect(client.replacePageMarkdown.mock.calls[1]![1]).toBe(`${DB_TAG}\n\n${PAGE_TAG}\n`);
  });
});

describe("replacePageBody — 없는 블록을 가리키는 자리 태그 (N6)", () => {
  const KEPT = "40013b18d38281eb8e0ce29a40a3f12c";
  const GONE = "40013b18d3828129b5fed3bfecd776db";
  const url = (block: string) =>
    `https://app.notion.com/p/40013b18d3828172867ee65a5c4ace5e#${block}`;
  const tag = (block: string) => `<unknown url="${url(block)}" alt="bookmark"/>`;
  // 2026-10-21 실측 — 지금 본문에 없는 블록의 태그를 보내면 아무것도 바꾸지 않고 이렇게 거절한다.
  const CANNOT_CREATE = validationError(
    "The update page tool cannot safely create new `<unknown .../>` blocks.",
  );
  const fallbacks = new Map([
    [GONE, `<bookmark url="https://example.org/gone">지운 것</bookmark>`],
  ]);

  it("거절되면 지금 본문에 없는 블록의 태그만 볼트의 북마크로 바꿔 다시 보낸다", async () => {
    const client = clientWith(`앞\n${tag(KEPT)}\n`, CANNOT_CREATE, undefined);

    await replacePageBody(client as never, "p", `앞\n${tag(KEPT)}\n${tag(GONE)}\n`, {
      unknownTagFallbacks: fallbacks,
    });

    expect(client.replacePageMarkdown).toHaveBeenCalledTimes(2);
    expect(client.replacePageMarkdown.mock.calls[1]![1]).toBe(
      `앞\n${tag(KEPT)}\n<bookmark url="https://example.org/gone">지운 것</bookmark>\n`,
    );
  });

  it("자식 태그 되돌리기와 함께 — 한 번에 다시 보낸다", async () => {
    const client = clientWith(`${tag(KEPT)}\n${PAGE_TAG}\n`, WOULD_DELETE, undefined);

    await replacePageBody(client as never, "p", `${tag(GONE)}\n\n[[S03 자식 페이지]]\n`, {
      unknownTagFallbacks: fallbacks,
    });

    expect(client.replacePageMarkdown).toHaveBeenCalledTimes(2);
    expect(client.replacePageMarkdown.mock.calls[1]![1]).toBe(
      `<bookmark url="https://example.org/gone">지운 것</bookmark>\n\n${PAGE_TAG}\n`,
    );
  });

  it("모든 태그가 지금 본문에 있으면 거절 사유가 태그가 아니다 — 처음 거절을 그대로 올린다", async () => {
    const client = clientWith(`${tag(KEPT)}\n`, CANNOT_CREATE);
    await expect(
      replacePageBody(client as never, "p", `${tag(KEPT)}\n`, { unknownTagFallbacks: fallbacks }),
    ).rejects.toBe(CANNOT_CREATE);
    expect(client.replacePageMarkdown).toHaveBeenCalledTimes(1);
  });
});

describe("pull 이 만든 폴더 노트를 고쳐 push 하면 자식이 제자리로 돌아간다 (실제 변환기)", () => {
  const BASE_PATH = "S-03 프로브/S03-자식-DB/S03 자식 DB.base";
  const context = (direction: "push" | "pull") =>
    ({
      direction,
      path: "markdown-api",
      filePath: "S-03 프로브/S-03 프로브.md",
      parentMode: "page",
    }) as const;
  const resolveDb = (id: string) =>
    id === DB_ID ? { basePath: BASE_PATH, title: "S03 자식 DB" } : null;

  it("다시 받아도 .base 임베드 아래에 첨부 마커 줄이 남지 않는다 — push 가 저장한 마커", () => {
    const local = `첫 문단 A1\n\n## 제목 H\n\n둘째 문단 B\n\n![[${BASE_PATH}|S03 자식 DB]]`;
    const pipeline = createDefaultPipeline();
    const pushed = pipeline.convertToNotion(local, context("push"));
    // 전제: push 는 .base 임베드를 로컬 첨부로 보고 보존 마커를 남긴다(pull 때 되살릴 후보).
    expect(pushed.preserveMarkers.some((m) => m.type === "local-file")).toBe(true);

    // Notion 이 받은 본문 — 자리표시자 자리에 자식 DB 태그가 되돌아가 있다.
    const remote = `첫 문단 A1\n## 제목 H\n둘째 문단 B\n${DB_TAG}\n`;
    const pulled = pipeline.convertToMarkdown(notionEnhancedToObsidian(remote), context("pull"), {
      preserveMarkers: pushed.preserveMarkers,
    });
    const { content } = rewriteDbPlaceholders(pulled, resolveDb);

    expect(content).not.toContain("local-file");
    expect(content.trimEnd()).toBe(local);
  });

  it("[[자식]] · .base 임베드가 태그로, 고친 문단은 그대로", () => {
    // pull — Notion 본문 → 볼트 (인라인 DB 자리는 .base 임베드로 재작성)
    const pulled = rewriteDbPlaceholders(notionEnhancedToObsidian(REMOTE), resolveDb).content;
    expect(pulled).toContain("[[S03 자식 페이지]]");
    expect(pulled).toContain(`![[${BASE_PATH}|S03 자식 DB]]`);

    // 사용자가 옵시디언에서 첫 문단을 고친다
    const edited = pulled.replace("첫 문단 A", "첫 문단 A — 옵시디언에서 수정");

    // push — 볼트 → Notion 본문 (자식 페이지는 추적 중이라 멘션으로 해석된다)
    const pipeline = createDefaultPipeline({
      wikilinkResolver: (text) =>
        text === "S03 자식 페이지"
          ? {
              obsidianPath: "S-03 프로브/S03 자식 페이지.md",
              notionPageId: PAGE_ID,
              title: "S03 자식 페이지",
              aliases: [],
            }
          : null,
    });
    const converted = pipeline.convertToNotion(edited, {
      ...context("push"),
      path: pipeline.selectPath(edited),
    });
    const outgoing = obsidianToNotionEnhanced(converted.content);
    expect(outgoing).not.toContain("<page ");

    const client = clientWith(REMOTE, WOULD_DELETE, undefined);
    return replacePageBody(client as never, "p", outgoing).then(() => {
      const sent = client.replacePageMarkdown.mock.calls[1]![1] as string;
      const order = sent
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => (l === PAGE_TAG ? "PAGE" : l === DB_TAG ? "DB" : l));
      expect(order).toEqual([
        "첫 문단 A — 옵시디언에서 수정",
        "## 제목 H",
        "둘째 문단 B",
        "PAGE",
        "DB",
      ]);
    });
  });
});

describe("notionBodyToObsidian — 코드 속 펜스 줄 (S-22)", () => {
  const NESTED = "앞\n```markdown\nbefore\n```js\nnested();\n```\nafter\n```\n뒤";
  const CODE = "before\n```js\nnested();\n```\nafter";

  function reader(texts: Promise<string[]>) {
    return { getUserNames: vi.fn(), getCodeBlockTexts: vi.fn(() => texts) };
  }

  it("코드에 펜스 줄이 없으면 블록을 읽지 않는다", async () => {
    const client = reader(Promise.resolve([]));

    const md = await notionBodyToObsidian(client as never, "앞\n```js\nx\n```\n뒤", PAGE_ID);

    expect(md).toContain("```js\nx\n```");
    expect(client.getCodeBlockTexts).not.toHaveBeenCalled();
    expect(client.getUserNames).not.toHaveBeenCalled();
  });

  it("코드 범위를 가를 수 없으면 그 페이지의 코드 블록 글로 맞추고 경계 펜스를 넓힌다", async () => {
    const client = reader(Promise.resolve([CODE]));

    const md = await notionBodyToObsidian(client as never, NESTED, PAGE_ID);

    expect(client.getCodeBlockTexts).toHaveBeenCalledWith(PAGE_ID);
    expect(md).toContain(`\`\`\`\`markdown\n${CODE}\n\`\`\`\``);
  });

  it("코드 블록 글을 읽지 못하면 짐작해 쓰지 않고 실패한다", async () => {
    const client = reader(Promise.reject(new Error("rate limited")));

    await expect(notionBodyToObsidian(client as never, NESTED, PAGE_ID)).rejects.toThrow(
      "rate limited",
    );
  });
});

describe("notionBodyToObsidian — 북마크 (F-09)", () => {
  const BLOCK = "3ef13b1800014000800000000071c0e0";
  const TAG = `<unknown url="https://app.notion.com/p/${PAGE_ID}#${BLOCK}" alt="bookmark"/>`;

  function reader(bookmarks: Map<string, { url: string; caption: string }>) {
    return {
      getUserNames: vi.fn(),
      getCodeBlockTexts: vi.fn(),
      getBookmarks: vi.fn(async () => bookmarks),
    };
  }

  it("북마크가 없으면 블록을 읽지 않는다", async () => {
    const client = reader(new Map());

    await notionBodyToObsidian(client as never, "앞\n\n뒤", PAGE_ID);

    expect(client.getBookmarks).not.toHaveBeenCalled();
  });

  it("북마크 블록을 읽어 가시 링크에 그 주소를 넣는다", async () => {
    const client = reader(new Map([[BLOCK, { url: "https://example.com/", caption: "" }]]));

    const md = await notionBodyToObsidian(client as never, `앞\n\n${TAG}`, PAGE_ID);

    expect(client.getBookmarks).toHaveBeenCalledWith([BLOCK]);
    expect(md).toContain("[🔖 https://example.com/](https://example.com/)%%im-nobsidian:unknown:");
  });

  it("코드 속 ``` 줄이 있는 코드 뒤의 북마크도 찾는다 — 코드 범위를 정한 뒤에 코드 밖을 본다", async () => {
    const client = {
      ...reader(new Map([[BLOCK, { url: "https://example.com/", caption: "캡션" }]])),
      getCodeBlockTexts: vi.fn(async () => ["before\n```js\nnested();\n```\nafter"]),
    };

    const md = await notionBodyToObsidian(
      client as never,
      `앞\n\`\`\`markdown\nbefore\n\`\`\`js\nnested();\n\`\`\`\nafter\n\`\`\`\n${TAG}`,
      PAGE_ID,
    );

    expect(client.getBookmarks).toHaveBeenCalledWith([BLOCK]);
    expect(md).toContain("[🔖 캡션](https://example.com/)");
  });
});

describe("너무 큰 페이지 — 레코드 수 한도(2026-10-02 changelog)", () => {
  it("다시 읽지 않고 알아볼 수 있는 말로 던진다", async () => {
    const tooLarge = Object.assign(validationError("Page is too large"), {
      additional_data: { limit_kind: "page_record_count", limit: 20000 },
    });
    const client = clientWith(REMOTE, tooLarge);
    await expect(replacePageBody(client, PAGE_ID, "새 본문")).rejects.toThrow(
      "Notion 페이지가 너무 커서 본문을 바꾸지 못함(레코드 20000개 넘음)",
    );
    expect(client.getPageMarkdown).not.toHaveBeenCalled();
  });
});
