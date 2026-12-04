/**
 * Notion-Version 은 코드가 정한다 — SDK 기본값이 바뀌어도 요청 헤더가 따라가지 않는다(2026-12-04 감사 F2).
 */
import { describe, expect, it } from "vitest";
import { NotionClient } from "../../src/notion/client.js";
import { NOTION_API_VERSION } from "../../src/constants/notion-api.js";

describe("Notion-Version 고정", () => {
  it("모든 요청에 constants/notion-api 의 판을 싣는다", async () => {
    const versions: string[] = [];
    const fetch = (async (_url: string, init: { headers: Record<string, string> }) => {
      versions.push(init.headers["Notion-Version"] ?? init.headers["notion-version"] ?? "");
      return new Response(JSON.stringify({ object: "page", id: "p1", results: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof globalThis.fetch;
    const client = new NotionClient({
      token: "offline-test",
      rateLimitIntervalMs: 0,
      maxRetries: 0,
      fetch,
    });
    await client.getPage("p1");
    await client.getPageMarkdown("p1").catch(() => undefined);
    expect(versions.length).toBeGreaterThan(0);
    expect(new Set(versions)).toEqual(new Set([NOTION_API_VERSION]));
  });
});
