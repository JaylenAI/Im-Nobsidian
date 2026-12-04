/**
 * Notion-Version 은 코드가 정한다 — SDK 기본값이 바뀌어도 요청 헤더가 따라가지 않는다(2026-12-04 감사 F2).
 */
import { describe, expect, it } from "vitest";
import { NotionClient } from "../../src/notion/client.js";
import { NOTION_API_VERSION, NOTION_API_VERSIONS } from "../../src/constants/notion-api.js";

async function versionsSent(markdownVersion?: "v1" | "v2"): Promise<string[]> {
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
    ...(markdownVersion ? { markdownVersion } : {}),
  });
  await client.getPage("p1");
  await client.getPageMarkdown("p1").catch(() => undefined);
  return versions;
}

describe("Notion-Version 고정", () => {
  it("모든 요청에 constants/notion-api 의 판을 싣는다 — 기본은 2026-12-01", async () => {
    const versions = await versionsSent();
    expect(versions.length).toBeGreaterThan(0);
    expect(new Set(versions)).toEqual(new Set([NOTION_API_VERSION]));
    expect(NOTION_API_VERSION).toBe("2026-12-01");
  });

  // 2026-12-01 은 v1 을 400 으로 거절한다 — v1 으로 되돌리면 v1 을 받는 판으로 말한다.
  it("Markdown v1 은 v1 을 받는 판으로", async () => {
    expect(new Set(await versionsSent("v1"))).toEqual(new Set([NOTION_API_VERSIONS.v1]));
  });
});
