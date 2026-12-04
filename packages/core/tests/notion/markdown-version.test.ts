/**
 * ADR-059 — `conversion.markdownVersion: "v2"` 면 클라이언트가 Markdown API 경계에서 v2 ⇄ v1 을 옮긴다. 변환기는
 * v1 만 본다. 북마크는 v2 가 주소와 함께 보내므로 블록을 묻지 않고, 보낼 때는 `<bookmark source>` 로 다시 쓴다.
 */
import { describe, expect, it } from "vitest";
import { NotionClient } from "../../src/notion/client.js";
import { bookmarkBlockIds } from "../../src/converter/bookmark.js";
import type { MarkdownVersion } from "../../src/constants/notion-api.js";

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly body: Record<string, unknown> | null;
}

function makeClient(markdownVersion: MarkdownVersion, pageMarkdown: string) {
  const seen: Seen[] = [];
  const fetch = (async (url: string, init: { method: string; body?: string }) => {
    const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    seen.push({ method: init.method, url, body });
    const json = url.includes("/markdown")
      ? {
          object: "page_markdown",
          id: "p1",
          markdown: pageMarkdown,
          truncated: false,
          unknown_block_ids: [],
        }
      : { object: "page", id: "p1", properties: {} };
    return new Response(JSON.stringify(json), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof globalThis.fetch;
  const client = new NotionClient({
    token: "offline-test",
    rateLimitIntervalMs: 0,
    maxRetries: 0,
    markdownVersion,
    fetch,
  });
  return { client, seen };
}

const V2_PAGE = '<b>굵게</b>\n\n<bookmark source="https://example.com/a">\n캡션\n</bookmark>';

describe("Markdown API 의 판", () => {
  it("v1 — 판을 싣지 않고 글을 그대로", async () => {
    const { client, seen } = makeClient("v1", "**굵게**");
    expect((await client.getPageMarkdown("p1")).markdown).toBe("**굵게**");
    await client.replacePageMarkdown("p1", "**새 글**");
    expect(seen[0]!.url).not.toContain("markdown_version");
    expect(seen[1]!.body).not.toHaveProperty("markdown_version");
    expect((seen[1]!.body!.replace_content as { new_str: string }).new_str).toBe("**새 글**");
  });

  it("v2 — 받은 글은 v1 으로, 북마크는 블록을 묻지 않는다", async () => {
    const { client, seen } = makeClient("v2", V2_PAGE);
    const { markdown } = await client.getPageMarkdown("p1");
    expect(seen[0]!.url).toContain("markdown_version=v2");
    expect(markdown.split("\n")[0]).toBe("**굵게**");

    const ids = bookmarkBlockIds(markdown);
    expect(ids).toHaveLength(1);
    const bookmarks = await client.getBookmarks(ids);
    expect(bookmarks.get(ids[0]!)).toEqual({ url: "https://example.com/a", caption: "캡션" });
    expect(seen).toHaveLength(1);
  });

  it("v2 — 보낼 글은 v2 로, 받은 북마크는 `<bookmark source>` 로 다시 쓴다", async () => {
    const { client, seen } = makeClient("v2", V2_PAGE);
    const { markdown } = await client.getPageMarkdown("p1");
    await client.replacePageMarkdown("p1", markdown.replace("**굵게**", "**고침**"));
    const sent = seen[1]!.body!;
    expect(sent.markdown_version).toBe("v2");
    expect((sent.replace_content as { new_str: string }).new_str).toBe(
      '**고침**\n\n<bookmark source="https://example.com/a">캡션</bookmark>',
    );
  });

  it("v2 — 주소를 모르는 북마크 자리가 있으면 먼저 그 페이지를 읽는다", async () => {
    const { client, seen } = makeClient("v2", V2_PAGE);
    const { markdown } = await makeClient("v2", V2_PAGE).client.getPageMarkdown("p1");
    await client.replacePageMarkdown("p1", markdown);
    expect(seen.map((s) => s.method.toLowerCase())).toEqual(["get", "patch"]);
    expect((seen[1]!.body!.replace_content as { new_str: string }).new_str).toContain(
      '<bookmark source="https://example.com/a">',
    );
  });

  it("v2 — 페이지를 만들 때도 판을 싣는다", async () => {
    const { client, seen } = makeClient("v2", "");
    await client.createPageWithMarkdown({
      parentId: "root",
      parentType: "page",
      title: "t",
      markdown: "a\nb",
    });
    expect(seen[0]!.body).toMatchObject({ markdown: "a\n\nb", markdown_version: "v2" });
  });
});
