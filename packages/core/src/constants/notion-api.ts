/**
 * 이 엔진이 말하는 Notion API 의 판 — 판의 주인은 이 파일 하나다.
 *
 * 예전에는 판을 SDK 기본값에 맡겼다. `@notionhq/client` 를 `^5.x` 로 받으므로 SDK 가 기본 판을 올리는 날
 * 새로 설치한 CLI · 플러그인만 조용히 다른 판으로 말한다 — 시험한 판과 사용자가 쓰는 판이 갈린다
 * (2026-12-04 감사 F2). 2026-12-01 판은 마크다운 v1 을 400 으로 거부한다(실측).
 */

/**
 * Markdown API 의 판 — 받을 때 `markdown_version`, 보낼 때 본문의 같은 이름. v1(enhanced)은 퇴역 중이고
 * Notion-Version 2026-12-01 은 v1 을 거절한다. 변환기는 v1 을 읽고 쓰며 v2 는 API 경계에서 옮긴다(ADR-059).
 */
export const MARKDOWN_VERSIONS = ["v1", "v2"] as const;
export type MarkdownVersion = (typeof MARKDOWN_VERSIONS)[number];

/**
 * 요청 헤더 `Notion-Version` — Markdown 판마다 하나. v2 는 지금 판(2026-12-01), v1 은 v1 을 받는 마지막 판이다(ADR-060).
 * v1 은 v2 가 맞지 않는 볼트를 위한 되돌림 자리다 — Notion 이 v1 을 모든 판에서 퇴역시키면 함께 없어진다.
 * 바꾸려면 시험 묶음 전체와 실 Notion 회귀를 다시 돌린다.
 */
export const NOTION_API_VERSIONS: Readonly<Record<MarkdownVersion, string>> = {
  v2: "2026-12-01",
  v1: "2025-09-03",
};

/** 기본 판(`conversion.markdownVersion` 의 기본)의 `Notion-Version`. */
export const NOTION_API_VERSION = NOTION_API_VERSIONS.v2;

/**
 * 요청 한도 — 워크스페이스 요금제마다 60초 창에 보낼 수 있는 요청 수(https://developers.notion.com/reference/request-limits).
 * 창 안에서는 몰아 보내도 된다: 2026-12-04 실측(Free/Plus 워크스페이스)으로 간격 없이 180번은 13초에 모두 200,
 * 181번째부터 429 · Retry-After 는 창이 끝날 때까지(약 45초)였다.
 */
export const NOTION_PLANS = ["standard", "business"] as const;
export type NotionPlan = (typeof NOTION_PLANS)[number];

/** 요금제별 60초 창의 요청 수 — Free · Plus 는 standard, Business · Enterprise 는 business. */
export const NOTION_REQUESTS_PER_WINDOW: Readonly<Record<NotionPlan, number>> = {
  standard: 180,
  business: 600,
};

/** 요청 한도 창의 길이(ms). */
export const NOTION_RATE_WINDOW_MS = 60_000;

/**
 * 창 예산에서 남겨 두는 몫 — 같은 토큰을 쓰는 다른 기기 · 플러그인이 같은 창을 나눠 쓴다. 다 쓰면 429 를 맞고
 * 창이 끝날 때까지 모두 쉰다.
 */
export const NOTION_RATE_BUDGET_SHARE = 0.95;

/** 이 요금제에서 60초 창마다 실제로 보낼 요청 수. */
export function requestBudgetPerWindow(plan: NotionPlan): number {
  return Math.floor(NOTION_REQUESTS_PER_WINDOW[plan] * NOTION_RATE_BUDGET_SHARE);
}

/**
 * data source 조회(`POST /v1/data_sources/{id}/query`) 사이의 최소 간격(ms). 조회는 무거운 요청이라 창 예산과 별도로
 * 예전 간격(초당 약 3회)을 지킨다.
 */
export const DATA_SOURCE_QUERY_INTERVAL_MS = 350;

/**
 * 서로 기다릴 필요가 없는 읽기(블록 부모 오르기)를 한꺼번에 보내는 수. 요청 하나가 응답까지 약 0.27~0.4초라(2026-12-04 실측)
 * 차례로 보내면 창 한도(분당 171)의 절반도 못 쓴다. 한도는 {@link requestBudgetPerWindow} 가 따로 지킨다.
 */
export const PARALLEL_READS = 6;
