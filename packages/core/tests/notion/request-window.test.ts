/**
 * 요청 한도 창 — Notion 은 60초 창마다 N번(요금제별)을 받고, 창 안에서는 몰아 보내도 된다(2026-12-04 실측:
 * 180번 모두 200, 181번째부터 429). 예산 안에서는 바로 보내고, 다 쓰면 창이 지날 때까지 기다린다.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotionClient } from "../../src/notion/client.js";
import { requestBudgetPerWindow, type NotionPlan } from "../../src/constants/notion-api.js";

function clientFor(notionPlan: NotionPlan, started: number[]) {
  const client = new NotionClient({
    token: "ntn_test_fake_token",
    concurrency: 3,
    rateLimitIntervalMs: 0,
    notionPlan,
    maxRetries: 0,
  });
  (client as unknown as { client: { pages: unknown } }).client.pages = {
    retrieve: vi.fn(async ({ page_id }: { page_id: string }) => {
      started.push(Date.now());
      return { id: page_id };
    }),
  };
  return client;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("요청 한도 창", () => {
  it.each(["standard", "business"] as const)(
    "%s — 예산만큼은 바로 나가고 나머지는 창이 지난 뒤에 나간다",
    async (plan) => {
      vi.useFakeTimers();
      const budget = requestBudgetPerWindow(plan);
      const started: number[] = [];
      const client = clientFor(plan, started);
      const t0 = Date.now();
      const all = Promise.all(
        Array.from({ length: budget + 5 }, (_, i) => client.getPage(`p${i}`)),
      );

      await vi.advanceTimersByTimeAsync(1_000);
      expect(started).toHaveLength(budget);

      await vi.advanceTimersByTimeAsync(60_000);
      await all;
      expect(started).toHaveLength(budget + 5);
      expect(Math.min(...started.slice(budget)) - t0).toBeGreaterThanOrEqual(60_000);
    },
  );

  it("요금제 예산은 문서의 한도보다 조금 작다 — 같은 토큰의 다른 기기 몫을 남긴다", () => {
    expect(requestBudgetPerWindow("standard")).toBeLessThan(180);
    expect(requestBudgetPerWindow("standard")).toBeGreaterThanOrEqual(160);
    expect(requestBudgetPerWindow("business")).toBeLessThan(600);
    expect(requestBudgetPerWindow("business")).toBeGreaterThan(requestBudgetPerWindow("standard"));
  });
});
