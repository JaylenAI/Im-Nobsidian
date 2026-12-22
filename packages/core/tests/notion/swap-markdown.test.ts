/** `swapPageMarkdown` — 본문이 읽은 원문 그대로일 때만 바꾼다(ADR-070). 거절 문구 · 크기 한도는 2026-12-22 실측. */
import { describe, expect, it } from "vitest";
import { NotionClient } from "../../src/notion/client.js";

type Body = Record<string, unknown>;
type Reply = { readonly status?: number; readonly json: Body };

function makeClient(reply: (method: string, body: Body | null) => Reply, version = "v2") {
  const seen: Array<{ method: string; body: Body | null }> = [];
  const fetch = (async (_url: string, init: { method: string; body?: string }) => {
    const body = init.body ? (JSON.parse(init.body) as Body) : null;
    seen.push({ method: init.method, body });
    const { status = 200, json } = reply(init.method, body);
    return new Response(JSON.stringify(json), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof globalThis.fetch;
  const client = new NotionClient({
    token: "offline-test",
    rateLimitIntervalMs: 0,
    maxRetries: 2,
    retryBaseDelayMs: 0,
    markdownVersion: version as "v1" | "v2",
    fetch,
  });
  return { client, seen };
}

const page = (markdown: string, extra: Body = {}): Reply => ({
  json: {
    object: "page_markdown",
    id: "p1",
    markdown,
    truncated: false,
    unknown_block_ids: [],
    ...extra,
  },
});
const refusal = (message: string): Reply => ({
  status: 400,
  json: { object: "error", status: 400, code: "validation_error", message },
});

describe("swapPageMarkdown", () => {
  it("읽은 v2 원문을 옛 글로, 새 글을 싣는다 — 자식은 지우지 않는다", async () => {
    const { client, seen } = makeClient(() => page("<b>굵게</b>"));
    const { raw, markdown } = await client.getPageMarkdown("p1");
    expect([raw, markdown]).toEqual(["<b>굵게</b>", "**굵게**"]);

    const written = await client.swapPageMarkdown("p1", raw!, "**새 글**");
    expect(written!.markdown).toBe("**굵게**");
    expect(seen[1]!.body).toMatchObject({
      type: "update_content",
      markdown_version: "v2",
      update_content: {
        content_updates: [{ old_str: "<b>굵게</b>", new_str: "**새 글**" }],
        allow_deleting_content: false,
      },
    });
  });

  it.each([
    'No matches found for "옛 글".',
    'Multiple matches found for "옛 글". Found 2 matches.',
  ])("옛 글을 찾지 못한 거절은 null — %s", async (message) => {
    const { client } = makeClient(() => refusal(message));
    expect(await client.swapPageMarkdown("p1", "옛 글", "새 글")).toBeNull();
  });

  it("다른 거절은 던지고, 모호한 실패는 스스로 다시 보내지 않는다", async () => {
    const children = makeClient(() => refusal("This operation would delete 1 child page"));
    await expect(children.client.swapPageMarkdown("p1", "옛 글", "새 글")).rejects.toThrow(
      "would delete",
    );
    const down = makeClient(() => ({
      status: 503,
      json: { object: "error", status: 503, code: "service_unavailable", message: "down" },
    }));
    await expect(down.client.swapPageMarkdown("p1", "옛 글", "새 글")).rejects.toThrow();
    expect(down.seen).toHaveLength(1);
  });

  it("옛 글까지 실으면 요청 한도를 넘는 페이지는 통째 교체로 보낸다", async () => {
    const { client, seen } = makeClient(() => page("x"));
    const big = "가".repeat(80_000);
    await client.swapPageMarkdown("p1", big, `${big}나`);
    expect(seen.map((request) => request.body!.type)).toEqual(["replace_content"]);
  });

  it("잘렸거나 읽지 못한 블록이 있는 본문 · v1 에는 원문이 없다", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const partial = makeClient(() =>
      page(`글\n<unknown url="https://www.notion.so/p/x#${id.replace(/-/g, "")}"/>`, {
        unknown_block_ids: [id],
      }),
    );
    expect(await partial.client.getPageMarkdown("p1")).not.toHaveProperty("raw");
    const v1 = makeClient(() => page("글"), "v1");
    expect(await v1.client.getPageMarkdown("p1")).not.toHaveProperty("raw");
  });
});
