import { LogLevel, type Client } from "@notionhq/client";
import { QUERY_RESULTS_MAX } from "../constants/notion-limits.js";
import { Sema } from "async-sema";
import type {
  BlockObjectResponse,
  LanguageRequest,
  PageObjectResponse,
  PartialBlockObjectResponse,
  PageMarkdownResponse,
} from "@notionhq/client/build/src/api-endpoints.js";
import type {
  DataSourceViewObjectResponse,
  ListDatabaseViewsResponse,
} from "@notionhq/client/build/src/api-endpoints/views.js";
import {
  PropertyMapper,
  type DatabasePropertySchema,
  type WikilinkResolver,
} from "./property-mapper.js";
import { SdkClient, type NotificationMode } from "./sdk-client.js";
import type {
  ViewConfig,
  DatabaseViewsConfig,
  PageCover,
  PageIcon,
  BasePropertySchema,
  BasePropertyOption,
  BaseStatusGroup,
  ViewRequest,
  ViewUpdateRequest,
} from "../types/view.js";
import { DEFAULT_CONFIG, type Config } from "../types/config.js";
import type { BookmarkTarget } from "../types/convert.js";
import { getLogger } from "../utils/logger.js";
import { compactNotionId, normalizeNotionId, notionIdsEqual, shortNotionId } from "../utils/id.js";
import { bookmarkBlockIds } from "../converter/bookmark.js";
import type { AbortLike } from "../utils/pool.js";
import { throwIfAborted } from "../utils/abort.js";
import { fileUrlOfBlock } from "../utils/notion-file-url.js";
import { completeTruncatedMarkdown } from "./markdown-completion.js";
import { shapeAppendRequests, type BlockRequest } from "./block-tree.js";
import { richTextChunks } from "./rich-text.js";
import { iconValueOf } from "./decoration-values.js";
import { propertyDefinitionOf } from "../view/property-definition.js";
import {
  DATA_SOURCE_QUERY_INTERVAL_MS,
  NOTION_API_VERSIONS,
  NOTION_RATE_WINDOW_MS,
  PARALLEL_READS,
  requestBudgetPerWindow,
  type MarkdownVersion,
  type NotionPlan,
} from "../constants/notion-api.js";
import { nfmV1ToV2, nfmV2ToV1 } from "../converter/nfm-v2.js";

/**
 * Notion SDK 의 404(`object_not_found`) 판별 — 링크드 DB·미공유 데이터 소스·삭제된
 * 페이지/DB 의 **권위적 신호**다. 그래야 일시적/실제 오류(검증·rate limit·5xx)와 구분해
 * 행 동기화 불가를 정직히 강등(스택트레이스 대신 1줄 + denylist)할 수 있다.
 * SDK 의 `APIResponseError` 는 `code`/`status` 를 노출한다.
 */
export function isNotionObjectNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { code?: unknown; status?: unknown };
  return e.code === "object_not_found" || e.status === 404;
}

/** 이 통합에 권한이 없어 거절된 요청인가(403 `restricted_resource`). */
export function isNotionAccessDenied(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { code?: unknown; status?: unknown };
  return e.code === "restricted_resource" || e.status === 403;
}

/**
 * 페이지가 휴지통에 있는가. `archived` 는 API 2026-03-11 에서 빠지고 `in_trash` 만 남는다 — 지금 버전(2025-09-03)은
 * 둘 다 준다. 휴지통 판정을 이 함수 한 곳에 두어 버전을 올릴 때 여기만 고치게 한다.
 *
 * `in_trash` 가 있으면 그것만 본다 — 보관({@link isArchived})한 페이지를 `archived` 로 휴지통에 든 것으로 읽어 노트를 지우지 않게.
 */
export function isTrashedOrArchived(page: {
  readonly in_trash?: boolean;
  readonly archived?: boolean;
}): boolean {
  return (page.in_trash ?? page.archived) === true;
}

/**
 * 페이지를 보관했는가(`is_archived`) — 휴지통(`in_trash`)과 다르다. 보관한 페이지는 그대로 읽히지만 Notion 의 보기에서
 * 빠지고, 조회는 말하지 않으면 주지 않는다(2026-12-22 문서 «Archived pages»).
 */
export function isArchived(page: object): boolean {
  return (page as { readonly is_archived?: unknown }).is_archived === true;
}

/**
 * Notion 이 요청을 받지 않고 거절했다(HTTP 400) — 같은 요청을 다시 보내도 같다. 검증 오류(`validation_error`)
 * 밖의 잘못된 요청(`invalid_request` 등)도 든다.
 */
export function isNotionBadRequest(error: unknown): boolean {
  return notionStatusOf(error) === 400;
}

/**
 * Notion SDK 의 400(`validation_error`) 판별 — 요청이 **적용되지 않고** 거절됐다는 신호다.
 * 본문 교체가 자식 페이지 · 자식 DB 를 지우게 될 때도 이 코드로 거절된다
 * ({@link NotionClient.replacePageMarkdown}).
 */
export function isNotionValidationError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { code?: unknown }).code === "validation_error";
}

/**
 * 페이지가 너무 커서(레코드 수 한도) Notion 이 본문 편집을 거절했으면 그 한도. 2026-10-02 changelog: 약 20,000
 * 레코드를 넘는 페이지에서 읽히지 않은 블록을 고치려 하면 400 에 `additional_data.limit_kind:
 * "page_record_count"` 를 싣는다. 아니면 null.
 */
export function pageRecordLimitOf(error: unknown): number | null {
  if (!isNotionValidationError(error)) return null;
  const data = (error as { additional_data?: { limit_kind?: unknown; limit?: unknown } })
    .additional_data;
  if (data?.limit_kind !== "page_record_count") return null;
  return typeof data.limit === "number" ? data.limit : Number.NaN;
}

/**
 * API 가 읽지 못하는 보기 종류면 그 이름. 2026-10-23 실측: Notion 앱에서 만든 `page` 보기는 `views.retrieve` 가
 * 400 `Unsupported view type: page` 로 거절한다.
 */
function unsupportedViewTypeOf(error: unknown): string | null {
  if (!isNotionValidationError(error)) return null;
  const match = /^Unsupported view type: (\S+)/.exec((error as { message?: string }).message ?? "");
  return match ? match[1]! : null;
}

/**
 * markdown 이 `# H1` 으로 시작하는가(앞의 빈 줄은 건너뛴다).
 *
 * Notion 은 markdown 으로 페이지 · 행을 만들 때(`pages.create`) 맨 앞의 H1 을 버린다. 가운데 H1 ·
 * 맨 앞 `##` 는 남기고, 본문 교체(`replace_content`)는 맨 앞 H1 도 남긴다(N-04, 2026-09-27 실측).
 * `#태그` 처럼 `#` 뒤에 공백이 없으면 제목이 아니다.
 */
export function startsWithHeading1(markdown: string): boolean {
  const first = markdown.split("\n").find((line) => line.trim().length > 0);
  return first !== undefined && /^ {0,3}#[ \t]+\S/.test(first);
}

/**
 * 서브트리 직접 순회(getChildPagesRecursive) 비용이 시간 예산을 초과했을 때 던지는 신호.
 * 순회 비용은 **서브트리 전체 블록 수**에 비례(중첩 페이지 무손실 탐색을 위해 모든 블록을
 * 깊이 순회)하므로, 콘텐츠가 많은 대규모 서브트리에서는 워크스페이스 search 기반 디스커버리
 * (비용이 워크스페이스 페이지 수에 비례·예측가능)가 더 저렴하다. 이 오류를 받은 호출측은
 * search 기반 폴백(getPagesUnderRootViaSearch)으로 전환한다. 작은 볼트는 예산 안에서
 * 순회가 끝나 폴백 없이 빠르게 완료된다(이중 전략의 분기점).
 *
 * `partial` 은 **포기 시점까지 확정적으로 찾은 페이지**다(R12-A). 두 경로는 같은 집합을
 * 낸다고 가정할 수 없다 — search 는 워크스페이스 색인에 의존해 갓 만든 페이지가 빠질 수
 * 있고, 직접 순회는 예산 때문에 깊은 가지가 빠질 수 있다. 예전에는 어느 쪽이 도는지를 벽시계가
 * 정해(같은 볼트에서 첫 pull=search, 재 pull=순회) 결과를 **경합시키면** 실행마다 집합이 달라졌다.
 * 예산은 이제 요청 수다 — 다른 작업과 속도 한도를 나눠 느려져도 같은 서브트리는 같은 길로 간다. 그래서 부분 결과를 버리지 않고 실어 보내 호출측이 **합집합**을 만든다.
 * 이미 치른 순회 비용을 버리지 않는 것이라 추가 요청도 없다.
 */
export class DiscoveryTooLargeError extends Error {
  constructor(
    spentRequests: number,
    readonly partial: readonly PageObjectResponse[] = [],
  ) {
    super(`subtree discovery exceeded request budget (${spentRequests} requests)`);
    this.name = "DiscoveryTooLargeError";
  }
}

/**
 * 옛 글과 새 글을 함께 싣는 요청의 크기 한도 — Notion 은 요청이 500KB 안팎을 넘으면 413 으로 거절한다(2026-12-22
 * 실측: 합쳐 428KB 는 받고 514KB 는 거절).
 */
const SWAP_MAX_BYTES = 440_000;

/** 옛 글이 본문에 없거나 여럿이라 치환하지 않았다는 거절. */
const SWAP_MISMATCH_RE = /^(?:No|Multiple) matches found\b/i;

/**
 * 두 번 적용되면 결과가 달라지는 쓰기 — 모호한 실패(타임아웃 · 5xx)에서 다시 보내지 않는다.
 * 판정 기준은 {@link NotionClient} 의 `withRateLimit` 주석에 있다.
 */
const NOT_IDEMPOTENT = { idempotent: false } as const;
/** 블록을 새로 만드는 쓰기 — Free 워크스페이스 블록 한도에 막힌 동안은 보내지 않는다({@link NotionBlockLimitError}). */
const CREATES_BLOCKS = { idempotent: false, createsBlocks: true } as const;

/** data source 조회 — 창 예산에 더해 조회끼리의 간격을 지킨다. */
const DATA_SOURCE_QUERY = { dataSourceQuery: true } as const;

/** 읽은 페이지 본문 — `markdown` 은 이 도구 안에서 쓰는 판(v1)의 글이다. */
export type PageMarkdown = PageMarkdownResponse & {
  /**
   * Notion 이 돌려준 원문(v2) 전체 — {@link NotionClient.swapPageMarkdown} 이 «옛 글» 로 밝힌다. 잘렸거나 읽지 못한
   * 블록이 있으면 없다.
   */
  readonly raw?: string;
};

/** {@link NotionClient.searchRecentPages} 의 한 줄. */
export interface RecentPage {
  readonly id: string;
  readonly last_edited_time: string;
  readonly last_edited_by: { readonly id: string } | null;
  /**
   * DB 행이면 그 DB 의 id, 페이지면 null — 바뀐 행이 있는 DB 만 조회하는 데 쓴다(ADR-027). search 는 행의
   * 부모를 `data_source_id` 로 주면서 DB id 를 함께 싣는다(실측 2026-09-28).
   */
  readonly parentDatabaseId: string | null;
  /**
   * 부모와 제목 — search 는 페이지 객체를 통째로 준다(실측 2026-10-21: 부모 · 제목 속성 포함). 새 페이지가 받을
   * 것인지 가르는 데 쓴다. 예전에는 추적하지 않는 페이지마다 다시 읽어 이 둘을 얻었다 — 워크스페이스에서 최근
   * 고친 페이지가 많을수록 pull 마다 요청이 그만큼 늘었다(B8).
   */
  readonly parent: PageObjectResponse["parent"];
  readonly title: string;
}

/**
 * {@link NotionClient.searchRecentDataSources} 의 한 줄 — 속성(스키마) · 제목이 바뀐 data source. 행을 고쳐도
 * data source 의 수정 시각은 오르지 않는다(실측 2026-09-28) — 행의 변경은 {@link RecentPage} 로 본다.
 */
export interface RecentDataSource {
  readonly id: string;
  readonly last_edited_time: string;
  /** 이 data source 가 속한 DB. 모르면 null. */
  readonly databaseId: string | null;
}

/** 블록 API 의 블록 하나 — 자식이 있으면 `children` 에 담겨 온다({@link NotionClient.getBlockTree}). */
export type BlockTreeNode = BlockObjectResponse & { children?: BlockTreeNode[] };

/**
 * DB 하나를 한 번 받은 것 — 행 조회 · 스키마 · 제목이 같은 것을 다시 받지 않고 이것을 읽는다. 예전에는 DB 하나를
 * 받는 데 같은 DB 를 서너 번 다시 받아(요청 6~8회) 발견 DB 166개의 pull 이 분 단위였다.
 */
export interface DatabaseMeta {
  readonly databaseId: string;
  /** DB 제목. 없으면 "". */
  readonly title: string;
  /**
   * 행을 조회할 data source. 비었으면 옛 단일 소스 DB 다 — DB id 로 조회한다. `properties` 는 그 소스만의 속성
   * 스키마(읽지 못했으면 없다) — 속성 id 는 소스마다 따로 붙는다.
   */
  readonly dataSources: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly properties?: Readonly<Record<string, unknown>>;
  }>;
  /**
   * 속성 스키마 — 읽을 수 있는 모든 data source 의 속성을 합친 것(이름이 겹치면 앞의 것). 읽을 수 있는 data
   * source 가 없으면 DB 객체의 속성.
   */
  readonly properties: Readonly<Record<string, unknown>>;
  /** 페이지 본문 안에 놓인 인라인 DB 인가. */
  readonly isInline: boolean;
  /**
   * DB 가 바로 아래에 놓인 페이지 — 블록(토글 · 열) 안이거나 워크스페이스 맨 위면 null. 모르면(읽지 않았으면) 없다.
   * Notion 에서 DB 를 옮겨도 수정 시각이 그대로라, 받은 DB 의 부모로만 옮긴 것을 안다(ADR-047).
   */
  readonly parentPageId?: string | null;
  /** DB 의 아이콘 · 커버 · 설명 · 제목 표시 — 받은 그대로. */
  readonly appearance?: DatabaseAppearance;
  /** 휴지통에 있다 — 링크드 뷰 블록을 지우면 컨테이너가 이렇게 남는다. 아니면 없다. */
  readonly inTrash?: true;
}

/** DB 자체의 꾸밈 — 행이 아니라 DB 의 것이다. 값은 Notion 이 준 그대로(`icon` · `cover` 는 페이지와 같은 꼴). */
export interface DatabaseAppearance {
  readonly icon: unknown;
  readonly cover: unknown;
  readonly description: readonly unknown[];
  /** 보기 위에 DB 제목을 보이나(2026-10-20 changelog). */
  readonly showTitle: boolean;
}

/** 페이지가 DB 행이면 그 DB 의 id. */
/** 새 페이지의 부모 — 행은 data source 를 주면 그곳에, 아니면 DB 에. */
function rowParentOf(params: {
  readonly parentId: string;
  readonly parentType: "page" | "database";
  readonly dataSourceId?: string;
}):
  | { page_id: string }
  | { database_id: string }
  | { type: "data_source_id"; data_source_id: string } {
  if (params.parentType === "page") return { page_id: params.parentId };
  return params.dataSourceId
    ? { type: "data_source_id", data_source_id: params.dataSourceId }
    : { database_id: params.parentId };
}

function parentDatabaseIdOf(page: { readonly parent?: unknown }): string | null {
  const parent = page.parent as { type?: string; database_id?: string } | undefined;
  if (parent?.type !== "data_source_id" && parent?.type !== "database_id") return null;
  return parent.database_id ?? null;
}

/** 사람의 이메일 — 통합이 이메일을 읽을 수 있을 때만 있다. */
function emailOf(user: unknown): string | undefined {
  const email = (user as { person?: { email?: unknown } }).person?.email;
  return typeof email === "string" && email !== "" ? email : undefined;
}

/**
 * 사람을 보일 글 — 이름, 없으면 이메일. Notion-Version `2026-12-01` 부터 이름 없는 사람의 `name` 은 null 이다(그 전에는
 * 이메일이나 「Anonymous」 를 실었다).
 */
function displayNameOf(user: { name?: string | null }): string | null {
  return user.name || emailOf(user) || null;
}

/** 행 조회에 실을 속성 — {@link NotionClient.queryAllDatabasePages}. */
export type RowProperties = "all" | "title" | readonly string[];

/** Notion 에서 만든 data source 의 제목 속성 id. */
const TITLE_PROPERTY_ID = "title";

/** 스키마(이름 → 정의)에서 고른 속성 id — 제목은 늘 싣는다. 스키마가 비었으면 제목 id 를 `title` 로 본다. */
function idsOf(schema: Readonly<Record<string, unknown>>, properties: RowProperties): string[] {
  const defs = Object.values(schema) as Array<{ id?: unknown; type?: unknown } | null>;
  const idOf = (def: { id?: unknown } | null) =>
    typeof def?.id === "string" && def.id !== "" ? def.id : undefined;
  const all = defs.map(idOf).filter((id): id is string => id !== undefined);
  if (properties === "all" && all.length > 0) return all;
  const title = idOf(defs.find((def) => def?.type === "title") ?? null) ?? TITLE_PROPERTY_ID;
  const extra = properties === "all" || properties === "title" ? [] : properties;
  return [...new Set([title, ...extra])];
}

/** 행을 조회할 data source — 없으면(레거시 · 단일) DB id 하나로 폴백해 늘 1개 이상. */
function dataSourcesToQuery(
  meta: Pick<DatabaseMeta, "databaseId" | "dataSources">,
): Array<{ id: string; name: string }> {
  if (meta.dataSources.length === 0) return [{ id: meta.databaseId, name: "" }];
  return meta.dataSources.map((ds) => ({ id: ds.id, name: ds.name }));
}

export interface NotionClientOptions {
  readonly token: string;
  readonly concurrency?: number;
  readonly timeoutMs?: number;
  readonly rateLimitIntervalMs?: number;
  /** 워크스페이스 요금제 — 60초 창에 보낼 요청 수를 정한다(`advanced.notionPlan`). */
  readonly notionPlan?: NotionPlan;
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
  readonly retryBackoffFactor?: number;
  readonly pageSize?: number;
  readonly batchSize?: number;
  /** 잘린 Markdown 을 채우려고 다시 받는 블록 수 상한 (S-06) */
  readonly markdownCompletionMaxBlocks?: number;
  /** 페이지 속성의 날짜시각을 적을 시간대(`conversion.timeZone`) — 없으면 이 컴퓨터의 시간대. */
  readonly timeZone?: string;
  /** 쓰기가 알림을 보내나(`sync.notifications`). */
  readonly notifications?: NotificationMode;
  /** Markdown API 의 판(`conversion.markdownVersion`, ADR-059). */
  readonly markdownVersion?: MarkdownVersion;
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * 발견 단계가 읽은 DB 를 행 조회가 다시 쓰는 시한. 발견한 DB 는 같은 pull 에서 곧 받는다 — 이보다 오래된
 * 것(받지 않고 지나간 DB)은 버리고 새로 읽는다.
 */
const CHECKED_DATABASE_REUSE_MS = 10 * 60 * 1000;

/** 덧붙일 자리 — 블록 뒤(`after`) · 맨 앞(`atStart`). 없으면 맨 끝. */
export interface AppendPosition {
  readonly after?: string;
  readonly atStart?: boolean;
}

export class NotionClient {
  private readonly client: Client;
  private readonly sema: Sema;
  private readonly propertyMapper: PropertyMapper;

  private readonly minRequestInterval: number;
  /** 60초 창마다 보낼 요청 수({@link requestBudgetPerWindow}). */
  private readonly windowBudget: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryBackoffFactor: number;
  private readonly defaultPageSize: number;
  private readonly batchSize: number;
  private readonly markdownCompletionMaxBlocks: number;
  /** {@link getBotUserId} 가 받은 값 — 받는 중이면 그 약속. */
  private botUserId: Promise<string> | null = null;
  /** {@link getUserNames} 가 물은 사용자 이름 — 읽지 못한 사용자는 null. */
  private readonly userNames = new Map<string, string | null>();
  /**
   * {@link getDatabaseSyncability} 가 읽은 DB — 바로 뒤 {@link getDatabaseMeta} 가 한 번 쓰고 버린다.
   * 발견한 DB 는 곧장 행을 받으므로 같은 두 요청(DB · data source)을 되풀이하지 않는다.
   */
  private readonly checkedDatabases = new Map<string, { meta: DatabaseMeta; at: number }>();
  /** 보낸 요청 수(재시도는 세지 않는다) — 순회 예산을 잰다. */
  private requestsSent = 0;
  /**
   * Markdown API 의 판. v2 면 받은 글을 v1 으로, 보낼 글을 v2 로 옮긴다 — 변환기는 v1 만 안다(ADR-059).
   */
  private readonly markdownVersion: MarkdownVersion;
  /**
   * v2 로 받은 북마크 — 자리 태그의 블록 id(주소 · 캡션의 해시) → 주소 · 캡션. v2 는 북마크를 주소와 함께
   * 보내므로 {@link getBookmarks} 가 블록을 묻지 않고, 보낼 때는 이 값으로 `<bookmark source>` 를 다시 쓴다.
   */
  private readonly v2Bookmarks = new Map<string, BookmarkTarget>();

  constructor(options: NotionClientOptions) {
    // 빠진 값은 설정 기본값 한 벌(DEFAULT_CONFIG)에서 읽는다 — `init` 처럼 토큰만으로 만드는 경로도 같은 값.
    const defaults = DEFAULT_CONFIG.advanced;
    const markdownVersion = options.markdownVersion ?? DEFAULT_CONFIG.conversion.markdownVersion;
    this.client = new SdkClient(
      {
        auth: options.token,
        // 판은 SDK 기본값에 맡기지 않는다 — Markdown 판이 정한다(constants/notion-api.ts).
        notionVersion: NOTION_API_VERSIONS[markdownVersion],
        timeoutMs: options.timeoutMs ?? defaults.timeoutMs,
        logLevel: LogLevel.ERROR,
        // 재시도는 withRateLimit 한 곳에서만 한다. SDK 5.x 는 기본으로 429·529 를 2회
        // 재시도하는데, 켜 둔 채면 두 층이 곱해져 429 가 이어질 때 호출 1건이
        // (1+2)×(1+maxRetries) 번 나간다. SDK 쪽 대기는 rate limit 슬롯을 쥔 채,
        // 전역 쿨다운 밖에서, 로그 없이 흐른다.
        retry: false,
        // SDK 5.27+ 는 브라우저 환경(Obsidian 렌더러)에서 토큰을 받으면 던진다 — 남이 여는 페이지에 토큰이 실리는
        // 것을 막는 검사다. 플러그인의 토큰은 사용자 기기의 볼트 설정에 있다.
        dangerouslyAllowBrowser: true,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      },
      options.notifications ?? DEFAULT_CONFIG.sync.notifications,
    );
    this.sema = new Sema(options.concurrency ?? defaults.concurrency);
    this.minRequestInterval = options.rateLimitIntervalMs ?? defaults.minRequestIntervalMs;
    this.windowBudget = requestBudgetPerWindow(options.notionPlan ?? defaults.notionPlan);
    this.maxRetries = options.maxRetries ?? defaults.maxRetries;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? defaults.retryBaseDelayMs;
    this.retryBackoffFactor = options.retryBackoffFactor ?? defaults.retryBackoffFactor;
    this.defaultPageSize = options.pageSize ?? defaults.pageSize;
    this.batchSize = options.batchSize ?? defaults.batchSize;
    this.markdownCompletionMaxBlocks =
      options.markdownCompletionMaxBlocks ?? defaults.markdownCompletionMaxBlocks;
    this.propertyMapper = new PropertyMapper({ timeZone: options.timeZone });
    this.markdownVersion = markdownVersion;
  }

  /** config.advanced 의 운영 튜닝값으로 클라이언트를 생성한다 (매직넘버 단일 진실원). */
  static fromConfig(config: Config, fetch?: typeof globalThis.fetch): NotionClient {
    const a = config.advanced;
    return new NotionClient({
      token: config.notion.token,
      concurrency: a.concurrency,
      timeoutMs: a.timeoutMs,
      rateLimitIntervalMs: a.minRequestIntervalMs,
      notionPlan: a.notionPlan,
      maxRetries: a.maxRetries,
      retryBaseDelayMs: a.retryBaseDelayMs,
      retryBackoffFactor: a.retryBackoffFactor,
      pageSize: a.pageSize,
      batchSize: a.batchSize,
      markdownCompletionMaxBlocks: a.markdownCompletionMaxBlocks,
      timeZone: config.conversion.timeZone,
      notifications: config.sync.notifications,
      markdownVersion: config.conversion.markdownVersion,
      ...(fetch ? { fetch } : {}),
    });
  }

  getInternalClient(): Client {
    return this.client;
  }

  /**
   * 이 토큰의 봇 사용자 id(`GET /v1/users/me`). 이 통합이 고친 페이지는 `last_edited_by` 가 이
   * id 다 — 같은 분 안에서 우리 뒤에 누가 고쳤는지 가르는 데 쓴다(`sync/remote-observation.ts`).
   * 받은 값은 기억한다. 받지 못하면 던지고 기억하지 않는다 — 다음 호출이 다시 묻는다.
   */
  async getBotUserId(): Promise<string> {
    this.botUserId ??= this.withRateLimit(() => this.client.users.me({})).then((me) => me.id);
    try {
      return await this.botUserId;
    } catch (error) {
      this.botUserId = null;
      throw error;
    }
  }

  /**
   * 사용자 멘션에 보일 이름(`GET /v1/users/:id`). Markdown API 는 사용자 멘션을 이름 없는 태그로
   * 내보낸다(`converter/mention.ts`).
   *
   * 물은 사용자는 기억한다 — 같은 사람이 여러 노트에 나와도 한 번만 묻는다. 읽지 못한 사용자(권한 없는
   * 통합 · 나간 사용자)는 이유를 남기고 맵에서 뺀다. 그 멘션은 이름 대신 정해 둔 글로 보이지만, 멘션
   * 자체는 id 로 보존된다.
   */
  async getUserNames(ids: readonly string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (const id of new Set(ids)) {
      if (!this.userNames.has(id)) {
        try {
          const user = await this.withRateLimit(() => this.client.users.retrieve({ user_id: id }));
          this.userNames.set(id, displayNameOf(user));
        } catch (error) {
          getLogger().warn(
            `[Im-Nobsidian] 사용자 이름을 읽지 못함 (${id}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          this.userNames.set(id, null);
        }
      }
      const name = this.userNames.get(id);
      if (name) names.set(id, name);
    }
    return names;
  }

  /** 워크스페이스 사용자 전부(사람 · 봇) — 손님은 API 가 돌려주지 않는다. */
  async listUsers(): Promise<Array<{ id: string; name?: string | null; email?: string }>> {
    const users: Array<{ id: string; name?: string | null; email?: string }> = [];
    let cursor: string | undefined;
    do {
      const page = await this.withRateLimit(() =>
        this.client.users.list({
          page_size: this.defaultPageSize,
          ...(cursor ? { start_cursor: cursor } : {}),
        }),
      );
      for (const user of page.results) {
        const email = emailOf(user);
        users.push({ id: user.id, name: user.name ?? null, ...(email ? { email } : {}) });
      }
      cursor = page.has_more ? (page.next_cursor ?? undefined) : undefined;
    } while (cursor);
    return users;
  }

  // ─── Page CRUD ───

  async getPage(pageId: string): Promise<PageObjectResponse> {
    return this.withRateLimit(
      () => this.client.pages.retrieve({ page_id: pageId }) as Promise<PageObjectResponse>,
    );
  }

  async createPage(params: {
    parentId: string;
    parentType: "page" | "database";
    title: string;
    properties?: Record<string, unknown>;
    children?: BlockObjectResponse[];
    /** 행을 둘 data source — 데이터 소스가 여럿인 DB 는 이것이 있어야 만든다. */
    dataSourceId?: string;
  }): Promise<PageObjectResponse> {
    const parent = rowParentOf(params);

    const properties =
      params.parentType === "page"
        ? { title: { title: [{ text: { content: params.title } }] } }
        : ((params.properties as never) ?? {
            title: { title: [{ text: { content: params.title } }] },
          });

    return this.withRateLimit(
      () =>
        this.client.pages.create({
          parent,
          properties: properties as never,
          children: params.children as never,
        }) as Promise<PageObjectResponse>,
      CREATES_BLOCKS,
    );
  }

  /**
   * 페이지 아래에 DB 를 만든다(ADR-036). 같은 요청이 두 번 적용되면 DB 가 둘이 된다 — 다시 보내지 않는다.
   * 부른 쪽이 만들기 전에 자리를 적어 두고, 응답을 잃으면 다음 push 가 부모에서 찾는다.
   *
   * @returns 만든 DB 와 그 data source(DB 를 만들면 하나 생긴다)
   */
  async createDatabase(params: {
    parentPageId: string;
    title: string;
    isInline: boolean;
    properties: Record<string, unknown>;
    /** 아이콘 · 커버 · 설명 · 제목 표시 — 요청 꼴 그대로(`databases.create` 의 같은 이름 칸). */
    appearance?: Readonly<Record<string, unknown>>;
  }): Promise<{ databaseId: string; dataSourceId: string }> {
    const db = (await this.withRateLimit(
      () =>
        // SDK(5.28 까지)의 `databases.create` 는 `show_data_source_title` 을 몰라 걸러 낸다 — 그대로 보낸다.
        this.client.request({
          path: "databases",
          method: "post",
          body: {
            parent: { type: "page_id", page_id: params.parentPageId },
            title: [{ type: "text", text: { content: params.title } }],
            is_inline: params.isInline,
            initial_data_source: { properties: params.properties },
            ...params.appearance,
          },
        }),
      CREATES_BLOCKS,
    )) as unknown as { id: string; data_sources?: Array<{ id: string }> };
    const dataSourceId = db.data_sources?.[0]?.id ?? (await this.primaryDataSourceId(db.id));
    if (!dataSourceId) throw new Error(`만든 DB(${db.id})의 data source 를 알 수 없음`);
    return { databaseId: db.id, dataSourceId };
  }

  /** DB 의 첫 data source — 행 · 스키마가 사는 곳. 없으면 null. */
  async primaryDataSourceId(databaseId: string): Promise<string | null> {
    const db = (await this.withRateLimit(() =>
      this.client.databases.retrieve({ database_id: databaseId }),
    )) as unknown as { data_sources?: Array<{ id: string }> };
    return db.data_sources?.[0]?.id ?? null;
  }

  /**
   * data source 에 속성을 더하거나 바꾼다. 같은 이름이면 그 속성을 바꾼다 — 다시 보내도 결과가 같다.
   *
   * @returns 바꾼 뒤의 속성 전체(이름 → 정의)
   */
  async updateDataSourceProperties(
    dataSourceId: string,
    properties: Record<string, unknown>,
  ): Promise<Record<string, Record<string, unknown>>> {
    const ds = (await this.withRateLimit(() =>
      this.client.dataSources.update({
        data_source_id: dataSourceId,
        properties,
      } as never),
    )) as unknown as { properties?: Record<string, Record<string, unknown>> };
    return ds.properties ?? {};
  }

  /** data source 의 속성(이름 → 정의). */
  async getDataSourceProperties(
    dataSourceId: string,
  ): Promise<Record<string, Record<string, unknown>>> {
    const ds = (await this.withRateLimit(() =>
      this.client.dataSources.retrieve({ data_source_id: dataSourceId }),
    )) as unknown as { properties?: Record<string, Record<string, unknown>> };
    return ds.properties ?? {};
  }

  async createPageWithMarkdown(params: {
    parentId: string;
    parentType: "page" | "database";
    title: string;
    markdown: string;
    properties?: Record<string, unknown>;
    /** 행을 둘 data source — 데이터 소스가 여럿인 DB 는 이것이 있어야 만든다. */
    dataSourceId?: string;
  }): Promise<PageObjectResponse> {
    const parent = rowParentOf(params);

    const properties =
      params.parentType === "page"
        ? { title: { title: [{ text: { content: params.title } }] } }
        : ((params.properties as never) ?? {
            title: { title: [{ text: { content: params.title } }] },
          });

    return this.withRateLimit(
      () =>
        this.client.pages.create({
          parent,
          properties: properties as never,
          ...this.markdownBody(params.markdown),
        }) as Promise<PageObjectResponse>,
      CREATES_BLOCKS,
    );
  }

  /**
   * {@link createPageWithMarkdown} 이 버린 맨 앞 `# H1` 을 되살린다 — 그 markdown 이 H1 으로
   * 시작할 때만 같은 markdown 으로 본문을 한 번 바꾼다({@link startsWithHeading1}).
   *
   * 만든 직후, 하위 페이지를 만들기 전에 부른다 — 교체가 지울 자식이 없다. 호출측은 먼저 페이지
   * 매핑을 적어 둔다: 여기서 실패해도 다음 push 가 새로 만들지 않고 본문을 다시 보낸다.
   *
   * @returns 본문을 바꿨으면 true
   */
  async restoreLeadingHeading(pageId: string, markdown: string): Promise<boolean> {
    if (!startsWithHeading1(markdown)) return false;
    await this.replacePageMarkdown(pageId, markdown);
    return true;
  }

  async updatePageProperties(
    pageId: string,
    properties: Record<string, unknown>,
  ): Promise<PageObjectResponse> {
    return this.withRateLimit(
      () =>
        this.client.pages.update({
          page_id: pageId,
          properties: properties as never,
        }) as Promise<PageObjectResponse>,
    );
  }

  /**
   * 페이지의 아이콘 · 커버 · 보관만 바꾼다 — `null` 은 지운다. 값은 `notion/decoration-values.ts` 가 만든 객체다.
   * 모르는 아이콘 이름 · 색이면 Notion 이 `validation_error` 로 거절하고 아무것도 바꾸지 않는다.
   */
  async updatePageDecorations(
    pageId: string,
    decorations: {
      readonly icon?: unknown;
      readonly cover?: unknown;
      readonly is_archived?: unknown;
    },
  ): Promise<PageObjectResponse> {
    return this.withRateLimit(
      () =>
        this.client.pages.update({
          page_id: pageId,
          ...decorations,
        } as never) as Promise<PageObjectResponse>,
    );
  }

  /** 워크스페이스 사용자 이모지의 id — 이름이 꼭 같은 것. 없으면 null. */
  async findCustomEmojiId(name: string): Promise<string | null> {
    const response = await this.withRateLimit(() => this.client.customEmojis.list({ name }));
    const found = (response.results as Array<{ id: string; name: string }>).find(
      (emoji) => emoji.name === name,
    );
    return found?.id ?? null;
  }

  // ─── Markdown API ───

  /**
   * 페이지 마크다운. 블록이 많아 잘린 부분은 블록 ID 로 다시 받아 채운다(S-06 —
   * {@link completeTruncatedMarkdown}). 돌려준 `unknown_block_ids` 는 권한이 닿지 않아 끝내
   * 읽지 못한 블록이고, 그 자리는 원래 블록을 지키는 태그로 남아 있다.
   */
  async getPageMarkdown(pageId: string): Promise<PageMarkdown> {
    const first = await this.retrieveMarkdown(pageId);
    const { response, refetched } = await completeTruncatedMarkdown(
      first,
      (blockId) => this.retrieveMarkdown(blockId),
      { maxFetches: this.markdownCompletionMaxBlocks, isNotFound: isNotionObjectNotFound },
    );
    if (refetched > 0) {
      const left = response.unknown_block_ids.length;
      // 자리표시로 남긴 블록이 있으면 받지 못한 것이라 경고 — 다 채웠으면 정보.
      const logger = getLogger();
      (left > 0 ? logger.warn.bind(logger) : logger.info.bind(logger))(
        `[Im-Nobsidian] Markdown API 가 잘라 보낸 블록 ${refetched}개를 다시 받아 채움 (${pageId})` +
          (left > 0 ? ` — 권한이 없어 ${left}개는 자리표시로 남김` : ""),
      );
    }
    // 채워 넣은 본문은 Notion 이 돌려준 한 덩어리가 아니다 — 옛 글로 밝힐 수 없다.
    const { raw, ...rest } = response as PageMarkdown;
    const whole = raw && !first.truncated && (first.unknown_block_ids ?? []).length === 0;
    return whole ? { ...rest, raw } : rest;
  }

  private async retrieveMarkdown(id: string): Promise<PageMarkdown> {
    if (this.markdownVersion === "v1") {
      return this.withRateLimit(() => this.client.pages.retrieveMarkdown({ page_id: id }));
    }
    const response = await this.withRateLimit(() =>
      this.client.pages.retrieveMarkdown({ page_id: id, markdown_version: "v2" }),
    );
    return { ...this.fromV2(response, id), raw: response.markdown };
  }

  /** v2 응답 → v1 글. 북마크의 주소 · 캡션은 {@link v2Bookmarks} 에 둔다. */
  private fromV2(response: PageMarkdownResponse, id: string): PageMarkdownResponse {
    const read = nfmV2ToV1(response.markdown, id);
    for (const [blockId, target] of read.bookmarks) this.v2Bookmarks.set(blockId, target);
    return { ...response, markdown: read.nfm };
  }

  /** 보낼 본문 — v2 면 옮겨 판을 밝힌다. */
  private markdownBody(markdown: string): { markdown: string; markdown_version?: "v2" } {
    if (this.markdownVersion === "v1") return { markdown };
    return { markdown: this.toV2(markdown), markdown_version: "v2" };
  }

  private toV2(markdown: string): string {
    return nfmV1ToV2(markdown, { bookmarkOf: (blockId) => this.v2Bookmarks.get(blockId) });
  }

  /**
   * v2 로 보낼 본문의 북마크 자리 가운데 주소를 모르는 것이 있으면 그 페이지를 한 번 읽어 채운다 — 자리 태그를
   * 그대로 보내면 v2 는 «새로 만들 수 없는 블록» 으로 본문 전체를 거절한다(실측). 대개 push 가 방금 읽은
   * 페이지라 요청이 없다.
   */
  private async learnBookmarks(pageId: string, markdown: string): Promise<void> {
    if (this.markdownVersion === "v1") return;
    const unknown = bookmarkBlockIds(markdown).some(
      (id) => !this.v2Bookmarks.has(compactNotionId(id)),
    );
    if (unknown) await this.retrieveMarkdown(pageId);
  }

  /**
   * 본문을 통째로 바꾼다. 자식 페이지 · 자식 DB 는 **지우지 않는다**(S-03).
   *
   * `allow_deleting_content: true` 로 보내면 새 본문에 `<page>` · `<database>` 태그가 없는
   * 자식을 Notion 이 휴지통으로 보낸다. 삭제를 허용하지 않으면 무엇이 지워질지 나열하며
   * `validation_error` 로 거절하고 아무것도 바꾸지 않는다(2026-09-27 실측) — 호출측이
   * 자식 태그를 되돌려 놓고 다시 보낸다(`sync/page-body.ts`).
   */
  async replacePageMarkdown(pageId: string, markdown: string): Promise<PageMarkdownResponse> {
    await this.learnBookmarks(pageId, markdown);
    const body = this.markdownBody(markdown);
    const response = await this.withRateLimit(() =>
      this.client.pages.updateMarkdown({
        page_id: pageId,
        type: "replace_content",
        replace_content: {
          new_str: body.markdown,
          allow_deleting_content: false,
        },
        ...(body.markdown_version ? { markdown_version: body.markdown_version } : {}),
      }),
    );
    return body.markdown_version ? this.fromV2(response, pageId) : response;
  }

  /**
   * 본문이 `raw`({@link PageMarkdown.raw}) 그대로일 때만 통째로 바꾼다 — 견주기와 쓰기를 Notion 이 한 번에 한다.
   *
   * `raw` 를 «옛 글» 로 밝힌 부분 치환이다. 본문이 바뀌어 옛 글을 찾지 못하면 Notion 은 거절하고 아무것도 쓰지 않는다.
   * 전체를 치환해도 바뀌지 않은 블록의 id 는 남는다(2026-12-22 실측). 옛 글까지 실어 요청이 크기 한도를 넘을 페이지는
   * 견주지 않고 {@link replacePageMarkdown} 으로 바꾼다.
   *
   * @returns 바꾼 뒤의 본문. 본문이 `raw` 와 달라 쓰지 않았으면 null.
   */
  async swapPageMarkdown(
    pageId: string,
    raw: string,
    markdown: string,
  ): Promise<PageMarkdownResponse | null> {
    await this.learnBookmarks(pageId, markdown);
    const update = { old_str: raw, new_str: this.toV2(markdown) };
    if (new TextEncoder().encode(JSON.stringify(update)).length > SWAP_MAX_BYTES) {
      return this.replacePageMarkdown(pageId, markdown);
    }
    try {
      // 모호한 실패를 여기서 다시 보내면, 이미 쓴 본문과 견주어 «바뀌었다» 고 답한다 — 부르는 쪽이 가른다.
      const response = await this.withRateLimit(
        () =>
          this.client.pages.updateMarkdown({
            page_id: pageId,
            type: "update_content",
            markdown_version: "v2",
            update_content: { content_updates: [update], allow_deleting_content: false },
          }),
        NOT_IDEMPOTENT,
      );
      return this.fromV2(response, pageId);
    } catch (error) {
      if (isNotionValidationError(error) && SWAP_MISMATCH_RE.test((error as Error).message)) {
        return null;
      }
      throw error;
    }
  }

  async updatePageMarkdownPartial(
    pageId: string,
    patches: Array<{ oldStr: string; newStr: string; replaceAll?: boolean }>,
  ): Promise<PageMarkdownResponse> {
    // 조각마다 옮긴다 — 조각이 블록 경계에서 끊겨야 v2 에서도 같은 글이다(부르는 쪽의 몫).
    const v2 = this.markdownVersion === "v2";
    const text = (fragment: string): string => (v2 ? this.toV2(fragment) : fragment);
    const response = await this.withRateLimit(
      () =>
        this.client.pages.updateMarkdown({
          page_id: pageId,
          type: "update_content",
          ...(v2 ? { markdown_version: "v2" as const } : {}),
          update_content: {
            content_updates: patches.map((p) => ({
              old_str: text(p.oldStr),
              new_str: text(p.newStr),
              replace_all_matches: p.replaceAll ?? false,
            })),
            // 부분 치환도 자식을 지우지 않는다 — 이유는 replacePageMarkdown 과 같다.
            allow_deleting_content: false,
          },
        }),
      NOT_IDEMPOTENT,
    );
    return v2 ? this.fromV2(response, pageId) : response;
  }

  // ─── Page Move ───

  /**
   * 페이지를 다른 페이지 아래로 옮긴다 — `POST /v1/pages/{id}/move`.
   *
   * 페이지 갱신(pages.update)은 부모를 바꾸지 않는다 — `parent` 를 보내도 오류 없이 무시한다.
   * 예전 movePage 가 그 길을 써서, 옮긴 노트의 Notion 부모가 한 번도 바뀌지 않았다(S-11).
   * 같은 부모로 다시 옮겨도 결과가 같아 모호한 실패는 다시 보낸다.
   */
  async movePage(pageId: string, parentPageId: string): Promise<void> {
    await this.withRateLimit(() =>
      this.client.pages.move({
        page_id: pageId,
        parent: { type: "page_id", page_id: parentPageId },
      }),
    );
  }

  /**
   * 페이지 · 행을 DB 의 data source 로 옮긴다 — 같은 `pages.move`. 페이지는 행이 되고, 다른 DB 의 행은 이 DB 의
   * 행이 된다. id · 본문 · 자식은 그대로다(2026-10-27 실측). `database_id` 부모는 400 이라 data source 로만 옮긴다.
   * 다른 DB 에서 오면 값이 있는 속성 가운데 이 DB 에 없는 것은 Notion 이 열로 더한다(2026-10-30 실측).
   */
  /**
   * DB 의 지금 자리 — 부모와 제목. 볼트에서 옮긴 DB 폴더를 Notion 에서도 옮길지 정할 때 읽는다(ADR-047). 메타 캐시를 쓰지
   * 않는다 — 옮기기 직전의 자리여야 한다.
   *
   * @returns 부모가 페이지면 `pageId`, 블록(토글 · 열 안의 인라인 DB) · 워크스페이스면 null.
   */
  async getDatabasePlacement(databaseId: string): Promise<{
    readonly parentType: string;
    readonly pageId: string | null;
    readonly title: string;
  }> {
    const db = (await this.withRateLimit(() =>
      this.client.databases.retrieve({ database_id: databaseId }),
    )) as unknown as {
      parent?: { type?: string; page_id?: string };
      title?: Array<{ plain_text: string }>;
    };
    return {
      parentType: db.parent?.type ?? "",
      pageId: db.parent?.type === "page_id" ? (db.parent.page_id ?? null) : null,
      title: Array.isArray(db.title) ? db.title.map((t) => t.plain_text).join("") : "",
    };
  }

  /**
   * DB 를 다른 페이지 아래로 옮기거나 제목을 바꾼다(`databases.update`). 2026-10-30 실측 — 부모를 바꾸면 200 이고 DB id ·
   * 행 · 보기는 그대로다. 같은 요청을 다시 보내도 결과가 같다.
   */
  async updateDatabasePlacement(
    databaseId: string,
    change: { readonly parentPageId?: string; readonly title?: string },
  ): Promise<void> {
    const body: Record<string, unknown> = {};
    if (change.parentPageId) body.parent = { type: "page_id", page_id: change.parentPageId };
    if (change.title !== undefined)
      body.title = [{ type: "text", text: { content: change.title } }];
    if (Object.keys(body).length === 0) return;
    await this.withRateLimit(() =>
      this.client.request({ path: `databases/${databaseId}`, method: "patch", body }),
    );
  }

  /**
   * 페이지 · 행을 DB 의 행으로 옮긴다. `missingProperties` 가 `omit` 이면 대상 DB 에 없는 속성의 열을 더하지 않는다 —
   * 값은 Notion 이 숨겨 두고 원래 DB 로 되돌리면 다시 보인다(2026-12-04 실측). 기본(`add`)은 보내지 않는다(Notion 기본).
   */
  async movePageToDataSource(
    pageId: string,
    dataSourceId: string,
    missingProperties: "add" | "omit" = "add",
  ): Promise<void> {
    await this.withRateLimit(() =>
      this.client.pages.move({
        page_id: pageId,
        parent: { type: "data_source_id", data_source_id: dataSourceId },
        ...(missingProperties === "omit" ? { missing_properties: "omit" as const } : {}),
      }),
    );
  }

  // ─── Database / DataSource ───

  /**
   * 데이터베이스 1개를 신 모델(2025-09-03 data source 분리)로 조회한다 — DB 1회 + data source 마다 1회.
   * - title · data source 목록: database 객체에 그대로 존재한다.
   * - properties(스키마): 신 모델에선 data source 에 있으므로 data source 를 조회해 채운다.
   *   data source 접근 불가(링크드 DB 등)면 database 객체의 properties 로 폴백한다(제목은 보존).
   *
   * 같은 DB 의 행 조회 · 스키마 · 제목은 받은 것({@link DatabaseMeta})을 넘겨 다시 받지 않는다.
   *
   * 폐기한 레거시 raw fetch(`GET /v1/databases/{id}`, Notion-Version 2022-06-28)는 신 모델로
   * 업그레이드된 다수 DB에 400 을 반환해 자동 발견 DB 가 통째 드롭(내용 손실)되던 원인이었다.
   * SDK(`databases.retrieve`/`dataSources.retrieve`)는 동일 토큰으로 정상 동작한다.
   */
  async getDatabaseMeta(databaseId: string): Promise<DatabaseMeta> {
    const key = normalizeNotionId(databaseId);
    const checked = this.checkedDatabases.get(key);
    if (checked) {
      this.checkedDatabases.delete(key);
      if (Date.now() - checked.at < CHECKED_DATABASE_REUSE_MS) return checked.meta;
    }
    return (await this.readDatabase(databaseId)).meta;
  }

  /** DB 와 그 data source 들을 읽는다 — `owners` 는 data source 마다 그 부모 DB(읽지 못했으면 undefined). */
  private async readDatabase(
    databaseId: string,
  ): Promise<{ meta: DatabaseMeta; owners: Array<string | undefined> }> {
    const db = (await this.withRateLimit(() =>
      this.client.databases.retrieve({ database_id: databaseId }),
    )) as unknown as {
      title?: Array<{ plain_text: string }>;
      properties?: Record<string, unknown>;
      data_sources?: Array<{ id: string; name?: string }>;
      is_inline?: boolean;
      parent?: { type?: string; page_id?: string };
      icon?: unknown;
      cover?: unknown;
      description?: unknown[];
      show_data_source_title?: boolean;
      in_trash?: boolean;
      archived?: boolean;
    };

    // 신 모델(2025-09-03): 한 database 가 2개 이상의 data source 를 가질 수 있고, 각 data
    // source 가 자체 스키마(properties)를 갖는다. 1차 data source 만 읽으면 2번째+ 의 컬럼이
    // 침묵 유실되므로 접근 가능한 전 data source 의 properties 를 union 병합한다(이름 충돌은
    // 첫 정의 우선 — 동일 컬럼이 여러 소스에 중복돼도 안정적). 어떤 data source 도 접근
    // 불가하면 database 객체의 properties 로 폴백(제목은 이미 확보).
    const dataSources = db.data_sources ?? [];
    const merged: Record<string, unknown> = {};
    const owners: Array<string | undefined> = [];
    const own = new Map<string, Record<string, unknown>>();
    let anyAccessible = false;
    for (const ds of dataSources) {
      try {
        const dsObj = (await this.withRateLimit(() =>
          this.client.dataSources.retrieve({ data_source_id: ds.id }),
        )) as unknown as {
          properties?: Record<string, unknown>;
          parent?: { type?: string; database_id?: string };
        };
        owners.push(dsObj.parent?.database_id);
        if (dsObj.properties && Object.keys(dsObj.properties).length > 0) {
          anyAccessible = true;
          own.set(ds.id, dsObj.properties);
          for (const [name, prop] of Object.entries(dsObj.properties)) {
            if (!(name in merged)) merged[name] = prop;
          }
        }
      } catch {
        // 접근 불가 data source 건너뜀 — 나머지 소스로 계속.
        owners.push(undefined);
      }
    }

    const meta: DatabaseMeta = {
      databaseId,
      title: Array.isArray(db.title) ? (db.title[0]?.plain_text ?? "") : "",
      dataSources: dataSources.map((ds) => ({
        id: ds.id,
        name: ds.name ?? "",
        ...(own.has(ds.id) ? { properties: own.get(ds.id) } : {}),
      })),
      properties: anyAccessible ? merged : (db.properties ?? {}),
      isInline: db.is_inline === true,
      parentPageId: db.parent?.type === "page_id" ? (db.parent.page_id ?? null) : null,
      appearance: {
        icon: db.icon ?? null,
        cover: db.cover ?? null,
        description: Array.isArray(db.description) ? db.description : [],
        showTitle: db.show_data_source_title !== false,
      },
      ...(db.in_trash === true || db.archived === true ? { inTrash: true as const } : {}),
    };
    return { meta, owners };
  }

  /** `from` 이 이 DB 를 받은 것이면 그것을, 아니면 새로 받는다. */
  private async metaOf(databaseId: string, from: DatabaseMeta | undefined): Promise<DatabaseMeta> {
    return from && notionIdsEqual(from.databaseId, databaseId)
      ? from
      : this.getDatabaseMeta(databaseId);
  }

  /** @param from 이미 받은 이 DB — 주면 다시 받지 않는다. */
  async getDatabaseTitle(databaseId: string, from?: DatabaseMeta): Promise<string> {
    return (await this.metaOf(databaseId, from)).title;
  }

  /**
   * 발견된 DB 가 **동기화 가능한지**(접근 가능한 data source 가 있는지) 판별한다.
   * 신 모델(2025-09-03)에서 링크드 DB·미공유 데이터 소스·삭제 DB 는 `data_sources` 가
   * 비어, 행 조회(`dataSources.query`)가 404 로 실패하고 그 전에 생성된 빈 폴더/`.base` 만
   * 남긴다. 발견 단계에서 미리 걸러 **빈 폴더/.base 오염 + 매 pull 의 404 노이즈**를 차단한다.
   * 제목은 함께 반환해 호출처가 추가 조회 없이 폴더명을 잡게 한다.
   *
   * F25: 원본이 같은 공유 범위에 있으면 linked view 컨테이너도 `data_sources` 가 **채워져**
   * 온다(실측 — 워크스페이스 8건). 이때 data source 의 parent database 는 원본이므로,
   * 첫 소스의 parent 가 자신이 아니면 `linkedOriginalDbId` 로 알려 컨테이너가 원본과 같은
   * 행 집합을 이중 pull(폴더 릴레이 재배치 churn)하는 것을 발견 단계에서 차단한다.
   */
  async getDatabaseSyncability(
    databaseId: string,
  ): Promise<{ title: string; queryable: boolean; linkedOriginalDbId?: string }> {
    const { meta, owners } = await this.readDatabase(databaseId);
    const title = meta.title;
    if (meta.dataSources.length === 0) return { title, queryable: false };
    // 첫 소스의 소유를 읽지 못했으면 원본으로 본다 — 일시 오류로 컨테이너를 오강등하지 않는다.
    const ownerDbId = owners[0];
    if (ownerDbId && !notionIdsEqual(ownerDbId, databaseId)) {
      return { title, queryable: true, linkedOriginalDbId: ownerDbId };
    }
    this.checkedDatabases.set(normalizeNotionId(databaseId), { meta, at: Date.now() });
    return { title, queryable: true };
  }

  /**
   * linked database view 컨테이너를 원본 DB 로 해소한다.
   * 컨테이너 자체는 `data_sources` 가 비어 행 조회가 불가능하지만(getDatabaseSyncability
   * queryable=false), Views API 의 뷰 상세에는 원본 `data_source_id` 가 실리고 그 data source
   * 의 parent 가 원본 database 다. 해소 실패(뷰 없음/권한 없음/자기참조)는 null — 호출처가
   * 기존대로 접근 불가 처리한다.
   */
  async resolveLinkedDatabase(
    databaseId: string,
  ): Promise<{ originalDbId: string; viewName: string } | null> {
    try {
      const views = await this.listDatabaseViews(databaseId);
      for (const view of views) {
        if (!view.dataSourceId) continue;
        const ds = (await this.withRateLimit(() =>
          this.client.dataSources.retrieve({ data_source_id: view.dataSourceId as string }),
        )) as unknown as { parent?: { type?: string; database_id?: string } };
        const originalDbId = ds.parent?.database_id;
        if (!originalDbId) continue;
        // 자기 자신을 가리키면 linked 가 아니라 원본이 정말 소스 없는 상태 — 해소 불가.
        if (originalDbId.replace(/-/g, "") === databaseId.replace(/-/g, "")) continue;
        return { originalDbId, viewName: view.name ?? "" };
      }
      return null;
    } catch (error) {
      // 없거나 · 권한이 없거나 · 거절된 요청만 「해소 불가」 다. 429 · 5xx · 시간 초과까지 null 로 바꾸면
      // 호출처가 이 DB 를 접근 불가로 영구 거부 목록에 올린다(`--force` 전까지 다시 보지 않는다).
      if (
        isNotionObjectNotFound(error) ||
        isNotionAccessDenied(error) ||
        isNotionValidationError(error)
      ) {
        return null;
      }
      throw error;
    }
  }

  /** @param from 이미 받은 이 DB — 주면 다시 받지 않는다. */
  async getDatabaseSchema(
    databaseId: string,
    from?: DatabaseMeta,
  ): Promise<Record<string, DatabasePropertySchema>> {
    const properties = (await this.metaOf(databaseId, from)).properties as Record<
      string,
      { id: string; type: string; relation?: { database_id?: string; data_source_id?: string } }
    >;
    const schema: Record<string, DatabasePropertySchema> = {};
    for (const [name, prop] of Object.entries(properties)) {
      const targets = [prop.relation?.database_id, prop.relation?.data_source_id].filter(
        (id): id is string => typeof id === "string" && id !== "",
      );
      schema[name] = {
        id: prop.id,
        type: prop.type,
        ...(targets.length > 0 ? { relationTargets: targets } : {}),
      };
    }
    return schema;
  }

  /**
   * DB 속성 스키마 전체(선택지·status 그룹 포함).
   *
   * 옵션 `id` 까지 그대로 실어 보낸다 — 산출물에는 안 나가지만, status 뷰 필터가
   * 옵션명이 아니라 **그룹명**(`To-do` 등)으로 오기 때문에 `groups[].optionIds` 를
   * 옵션명으로 되돌리려면 이 id 가 있어야 한다. 예전엔 여기서 id 를 떨궈,
   * 그룹으로 필터링된 뷰를 Bases 로 옮길 방법이 아예 없었다.
   *
   * @param from 이미 받은 이 DB — 주면 다시 받지 않는다.
   */
  async getDatabaseSchemaFull(
    databaseId: string,
    from?: DatabaseMeta,
  ): Promise<Record<string, BasePropertySchema>> {
    const properties = (await this.metaOf(databaseId, from)).properties as Record<
      string,
      Record<string, unknown>
    >;

    const schema: Record<string, BasePropertySchema> = {};
    for (const [name, prop] of Object.entries(properties)) {
      schema[name] = {
        id: prop.id as string,
        type: prop.type as string,
        ...extractPropertyChoices(prop),
        ...definitionField(prop),
      };
    }
    return schema;
  }

  /** 특정 data source 1개를 직접 쿼리한다(저수준). 다중 data source 순회의 빌딩블록. */
  private async queryDataSource(
    dataSourceId: string,
    options?: {
      startCursor?: string;
      pageSize?: number;
      filter?: unknown;
      sorts?: unknown;
      /** 받을 속성 id — 없으면 판의 기본(2026-12-01 은 제목만). */
      filterProperties?: readonly string[];
    },
  ): Promise<{ results: PageObjectResponse[]; nextCursor: string | null; incomplete: boolean }> {
    const response = await this.withRateLimit(
      () =>
        this.client.dataSources.query({
          data_source_id: dataSourceId,
          ...(options?.filterProperties
            ? { filter_properties: [...options.filterProperties] }
            : {}),
          start_cursor: options?.startCursor,
          page_size: options?.pageSize ?? this.defaultPageSize,
          filter: options?.filter as never,
          sorts: options?.sorts as never,
          // 말하지 않으면 보관한 행을 빼고 준다 — 새 볼트가 그 행을 받지 못하고, 받아 둔 행은 DB 에서 사라진 것으로
          // 보인다. 휴지통의 행은 여전히 빠진다(2026-12-22 실측 — 두 판 모두 받는다).
          archive_status: "all",
        }),
      DATA_SOURCE_QUERY,
    );
    // DB 안에 둔 DB 는 결과에 `object: "data_source"` 로 섞여 온다 — 행이 아니므로 뺀다.
    // 페이지로 받으면 `object_not_found` 로 pull 마다 실패로 남았다(2026-10-22 실데이터 E2E).
    const status = (response as { request_status?: { type?: string } }).request_status;
    return {
      results: response.results.filter(
        (result) => result.object !== "data_source",
      ) as PageObjectResponse[],
      nextCursor: response.next_cursor,
      incomplete: status?.type === "incomplete",
    };
  }

  /**
   * data source 하나의 행을 모두 읽는다. 조회 하나는 결과 10,000건에서 멈추고 `request_status.incomplete` 를
   * 단다(API 2026-04-20) — 그러면 만든 시각 차례로 처음부터 다시 읽되, 한도에 걸릴 때마다 마지막 행의 만든 시각부터
   * 새 조회를 연다(SDK `iterateAllDataSourceRows` 와 같은 방법 — 그 도우미는 속도 제한을 거치지 않는다).
   * 한도 밑이면 예전처럼 정렬 없이 한 번 읽는다 — 행 차례(같은 제목의 파일 이름)가 그대로다.
   */
  private async queryAllRowsOf(
    dataSourceId: string,
    filter: unknown,
    filterProperties: readonly string[],
  ): Promise<PageObjectResponse[]> {
    const rows: PageObjectResponse[] = [];
    let cursor: string | undefined;
    do {
      const response = await this.queryDataSource(dataSourceId, {
        startCursor: cursor,
        pageSize: this.defaultPageSize,
        filter,
        filterProperties,
      });
      if (response.incomplete) {
        return this.queryRowsByCreatedTime(dataSourceId, filter, filterProperties);
      }
      rows.push(...response.results);
      cursor = response.nextCursor ?? undefined;
    } while (cursor);
    return rows;
  }

  private async queryRowsByCreatedTime(
    dataSourceId: string,
    filter: unknown,
    filterProperties: readonly string[],
  ): Promise<PageObjectResponse[]> {
    const rows: PageObjectResponse[] = [];
    const seen = new Set<string>();
    let since: string | undefined;
    for (;;) {
      const window = since
        ? { timestamp: "created_time", created_time: { on_or_after: since } }
        : undefined;
      const windowed = window && filter ? { and: [filter, window] } : (window ?? filter);
      let cursor: string | undefined;
      let incomplete = false;
      let last: string | undefined;
      do {
        const response = await this.queryDataSource(dataSourceId, {
          startCursor: cursor,
          pageSize: this.defaultPageSize,
          filter: windowed,
          sorts: [{ timestamp: "created_time", direction: "ascending" }],
          filterProperties,
        });
        for (const row of response.results) {
          last = row.created_time;
          const key = normalizeNotionId(row.id);
          if (seen.has(key)) continue;
          seen.add(key);
          rows.push(row);
        }
        incomplete = response.incomplete;
        cursor = response.nextCursor ?? undefined;
      } while (cursor);
      if (!incomplete) return rows;
      if (last === undefined || last === since) {
        // 같은 분에 만든 행이 한도보다 많다 — 시각만으로는 더 나눌 수 없다. 일부만 돌려주면 나머지를 «지운 행» 으로 읽는다.
        throw new Error(
          `data source ${dataSourceId}: 같은 시각(${since ?? "?"})에 만든 행이 조회 한도(${QUERY_RESULTS_MAX.toLocaleString("en-US")}건)보다 많아 모두 읽지 못했다`,
        );
      }
      since = last;
    }
  }

  /**
   * database 의 1차 data source 1페이지를 쿼리한다(증분 detect 등 단일 소스 경로용).
   * 전 행을 빠짐없이 받으려면 {@link queryAllDatabasePages} 를 쓴다(전 data source 순회).
   */
  async queryDatabase(
    databaseId: string,
    options?: { startCursor?: string; pageSize?: number; filter?: unknown },
  ): Promise<{ results: PageObjectResponse[]; nextCursor: string | null }> {
    const dsId = await this.getDataSourceId(databaseId);
    return this.queryDataSource(dsId, options);
  }

  /**
   * database 의 **모든 data source** 행을 빠짐없이 조회한다(2025-09-03 신 모델).
   * 한 database 가 2개 이상의 data source(각자 행 집합)를 가질 수 있어, 1차 data source 만
   * 페이지네이션하면 2번째+ 의 행이 통째 침묵 유실된다. 전 data source 를 순회·페이지네이션
   * 하고 page_id 로 디듀프(소스 간 동일 페이지 방어)한 뒤 합친다. 다중 소스면 1회 경고해
   * "소스별 탭 구분이 한 폴더로 병합"되는 점을 비침묵으로 알린다.
   *
   * @param from 이미 받은 이 DB — 주면 data source 목록을 다시 받지 않는다.
   * @param properties 행에 실을 속성. `"title"` 은 제목만 — 행을 찾기만 하는 곳은 이것으로 Notion 이 수식 · 롤업 ·
   *   관계를 계산하지 않게 한다. `"all"` 은 모든 속성(Notion-Version 2026-12-01 은 말하지 않으면 제목만 준다).
   *   목록은 그 속성 id 와 제목.
   */
  async queryAllDatabasePages(
    databaseId: string,
    filter?: unknown,
    from?: DatabaseMeta,
    properties: RowProperties = "all",
  ): Promise<PageObjectResponse[]> {
    const metas =
      from && notionIdsEqual(from.databaseId, databaseId)
        ? dataSourcesToQuery(from)
        : await this.getDataSourceMetas(databaseId);
    if (metas.length > 1) {
      const label = metas.map((m) => m.name || m.id).join(", ");
      getLogger().warn(
        `[Notion] DB ${shortNotionId(databaseId)} 에 data source ${metas.length}개 발견 — 전 소스 행을 한 폴더로 병합 동기화합니다 (${label}). 소스별 탭 구분은 .base 뷰에 보존되지 않습니다.`,
      );
    }

    const all: PageObjectResponse[] = [];
    const seen = new Set<string>();
    const known = from && notionIdsEqual(from.databaseId, databaseId) ? from : undefined;
    for (const meta of metas) {
      const picked = await this.rowPropertyIds(meta.id, properties, known);
      let rows: PageObjectResponse[];
      try {
        rows = await this.queryAllRowsOf(meta.id, filter, picked);
      } catch (error) {
        // 동기화 소스는 제목 id 가 `title` 이 아니다 — 스키마를 모르고 그 id 를 보냈으면 스키마에서 다시 고른다.
        if (!isNotionValidationError(error) || known || properties === "all") throw error;
        const schema = await this.getDataSourceProperties(meta.id);
        const ids = idsOf(schema, properties);
        rows = await this.queryAllRowsOf(meta.id, filter, ids);
      }
      for (const page of rows) {
        const key = normalizeNotionId(page.id);
        if (seen.has(key)) continue;
        seen.add(key);
        all.push(page);
      }
    }

    return all;
  }

  /**
   * 행 조회에 실을 속성 id. `"all"` 은 그 data source 의 스키마에서 — 받아 둔 것이 없으면 한 번 받는다. 제목의 id 는
   * Notion 에서 만든 소스는 `title` 이고 동기화 소스는 다르지만, 스키마에 그 id 가 그대로 있다.
   */
  private async rowPropertyIds(
    dataSourceId: string,
    properties: RowProperties,
    known: DatabaseMeta | undefined,
  ): Promise<readonly string[]> {
    // data source 가 없는 옛 DB 는 DB 의 속성이 그 행의 스키마다.
    const schema =
      known && known.dataSources.length === 0
        ? known.properties
        : known?.dataSources.find((ds) => notionIdsEqual(ds.id, dataSourceId))?.properties;
    if (properties !== "all") return schema ? idsOf(schema, properties) : idsOf({}, properties);
    return idsOf(schema ?? (await this.getDataSourceProperties(dataSourceId)), "all");
  }

  /** database 의 1차 data source id(없으면 databaseId 폴백). 단일 소스 경로 호환용. */
  async getDataSourceId(databaseId: string): Promise<string> {
    const metas = await this.getDataSourceMetas(databaseId);
    return metas[0]?.id ?? databaseId;
  }

  /**
   * database 의 전 data source 메타(id + 이름)를 반환한다. data source 가 없으면(레거시/단일)
   * databaseId 자체를 단일 소스로 폴백해 호출처가 항상 ≥1 개를 받게 한다.
   */
  async getDataSourceMetas(databaseId: string): Promise<Array<{ id: string; name: string }>> {
    const db = (await this.withRateLimit(() =>
      this.client.databases.retrieve({ database_id: databaseId }),
    )) as unknown as { data_sources?: Array<{ id: string; name?: string }> };
    return dataSourcesToQuery({
      databaseId,
      dataSources: (db.data_sources ?? []).map((ds) => ({ id: ds.id, name: ds.name ?? "" })),
    });
  }

  async archivePage(pageId: string): Promise<void> {
    // `archived` 는 SDK 에서 deprecated · API 2026-03-11 에서 빠진다. `in_trash` 는 지금 버전에서도 받는다(실측 2026-10-28).
    await this.withRateLimit(() => this.client.pages.update({ page_id: pageId, in_trash: true }));
  }

  /**
   * 파일 블록의 지금 받을 수 있는 주소. 블록이 없거나 볼 수 없으면 null 이다.
   * 그 밖의 실패(일시 오류 등)는 던진다 — 예전에는 모두 null 로 삼켜 이유가 남지 않았다.
   */
  async getFileBlockUrl(blockId: string): Promise<string | null> {
    try {
      const block = await this.withRateLimit(() =>
        this.client.blocks.retrieve({ block_id: blockId }),
      );
      return fileUrlOfBlock(block as { type?: string });
    } catch (error) {
      if (isNotionObjectNotFound(error) || isNotionAccessDenied(error)) return null;
      throw error;
    }
  }

  /**
   * 북마크 블록의 주소와 캡션(F-09). Markdown API 는 북마크를 주소 없는 자리 태그로만 보낸다
   * (`converter/bookmark.ts`) — 블록마다 한 번 읽는다.
   *
   * 읽지 못한 블록은 이유를 남기고 맵에서 뺀다. 그 북마크는 Notion 의 블록을 가리키는 링크로 보이고,
   * 블록 자체는 마커로 보존된다. 북마크가 아닌 블록도 뺀다.
   */
  async getBookmarks(blockIds: readonly string[]): Promise<Map<string, BookmarkTarget>> {
    const bookmarks = new Map<string, BookmarkTarget>();
    for (const id of new Set(blockIds)) {
      // v2 로 받은 북마크는 주소를 이미 안다 — 블록을 묻지 않는다(그 id 는 블록 id 도 아니다).
      const known = this.v2Bookmarks.get(compactNotionId(id));
      if (known) {
        bookmarks.set(id, known);
        continue;
      }
      try {
        const block = await this.withRateLimit(() => this.client.blocks.retrieve({ block_id: id }));
        if ("type" in block && block.type === "bookmark") {
          bookmarks.set(id, {
            url: block.bookmark.url,
            caption: block.bookmark.caption.map((t) => t.plain_text).join(""),
          });
        }
      } catch (error) {
        getLogger().warn(
          `[Im-Nobsidian] 북마크 블록을 읽지 못해 Notion 블록 링크로 둠 (${id}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return bookmarks;
  }

  async getBlock(blockId: string): Promise<BlockObjectResponse> {
    return this.withRateLimit(() =>
      this.client.blocks.retrieve({ block_id: blockId }),
    ) as Promise<BlockObjectResponse>;
  }

  // ─── Block CRUD ───

  async listChildren(
    blockId: string,
    options?: { startCursor?: string; pageSize?: number },
  ): Promise<{
    results: (BlockObjectResponse | PartialBlockObjectResponse)[];
    nextCursor: string | null;
  }> {
    const response = await this.withRateLimit(() =>
      this.client.blocks.children.list({
        block_id: blockId,
        start_cursor: options?.startCursor,
        page_size: options?.pageSize ?? this.defaultPageSize,
      }),
    );
    return {
      results: response.results,
      nextCursor: response.next_cursor,
    };
  }

  async fetchAllChildren(blockId: string): Promise<BlockObjectResponse[]> {
    const blocks: BlockObjectResponse[] = [];
    let cursor: string | undefined;

    do {
      const response = await this.listChildren(blockId, { startCursor: cursor });
      blocks.push(...response.results.filter((b): b is BlockObjectResponse => "type" in b));
      cursor = response.nextCursor ?? undefined;
    } while (cursor);

    return blocks;
  }

  private static readonly CONTAINER_BLOCK_TYPES = new Set([
    "column_list",
    "column",
    "callout",
    "toggle",
    "quote",
  ]);

  async fetchAllChildrenDeep(blockId: string): Promise<BlockObjectResponse[]> {
    const directChildren = await this.fetchAllChildren(blockId);
    const allBlocks: BlockObjectResponse[] = [...directChildren];

    const toExpand = directChildren.filter((b) => {
      if (!b.has_children) return false;
      if (b.type === "child_page" || b.type === "child_database") return false;
      if (NotionClient.CONTAINER_BLOCK_TYPES.has(b.type)) return true;
      if (b.type === "synced_block") {
        const sb = b as unknown as { synced_block: { synced_from: { block_id: string } | null } };
        return sb.synced_block?.synced_from === null;
      }
      return true;
    });

    for (const container of toExpand) {
      try {
        const nested = await this.fetchAllChildrenDeep(container.id);
        allBlocks.push(...nested);
      } catch {
        // 접근 권한 없는 블록 무시
      }
    }

    return allBlocks;
  }

  /**
   * 블록 트리 — 자식이 있는 블록은 `children` 에 자식을 담는다. 자식 페이지 · DB 는 열지 않는다. 동기화
   * 참조 블록은 Notion 이 원본의 자식을 돌려주므로 그대로 담는다(Markdown API 도 원본 내용을 싣는다).
   *
   * 블록 하나라도 읽지 못하면 던진다 — 빠진 채로 노트를 쓰면 다음 push 가 그 블록을 Notion 에서 지운다.
   */
  async getBlockTree(blockId: string): Promise<BlockTreeNode[]> {
    const blocks: BlockTreeNode[] = await this.fetchAllChildren(blockId);
    for (const block of blocks) {
      if (!block.has_children || block.type === "child_page" || block.type === "child_database") {
        continue;
      }
      block.children = await this.getBlockTree(block.id);
    }
    return blocks;
  }

  /**
   * 자식 블록을 덧붙인다. `options.after` 를 주면 그 블록 **바로 뒤**에, `options.atStart` 면 맨 앞에 삽입한다
   * (기본은 맨 끝). 자리표시자를 실제 미디어 블록으로 제자리 교체할 때 필요하다.
   *
   * 실측(2025-09-03): position 삽입 응답의 `results` 는 방금 넣은 블록뿐 아니라
   * 삽입 지점 이후의 형제까지 함께 돌려준다. 앞에서부터 batch 길이만큼이 새 블록이므로
   * 배치를 이어 붙일 때는 그 마지막 id 를 다음 기준점으로 삼는다.
   */
  async appendChildren(
    blockId: string,
    children: unknown[],
    options?: AppendPosition,
  ): Promise<string[]> {
    return (await this.appendChildBlocks(blockId, children, options)).map((b) => b.id);
  }

  /**
   * {@link appendChildren} 과 같되 새로 만든 블록을 통째로 돌려준다. 파일을 붙인 미디어 블록은
   * 응답에 Notion 이 저장한 파일의 URL 이 실려 온다 — 다시 조회하지 않고 그 파일을 알아 둔다(S-05).
   */
  async appendChildBlocks(
    blockId: string,
    children: unknown[],
    options?: AppendPosition,
  ): Promise<(BlockObjectResponse | PartialBlockObjectResponse)[]> {
    const batchSize = this.batchSize;
    const created: (BlockObjectResponse | PartialBlockObjectResponse)[] = [];
    let after = options?.after;
    // 맨 앞은 첫 배치만 — 다음 배치는 앞 배치의 마지막 블록 뒤에 넣어야 순서가 그대로다.
    let atStart = after === undefined && options?.atStart === true;
    for (let i = 0; i < children.length; i += batchSize) {
      const batch = children.slice(i, i + batchSize);
      const position = after
        ? { position: { type: "after_block" as const, after_block: { id: after } } }
        : atStart
          ? { position: { type: "start" as const } }
          : {};
      const response = await this.withRateLimit(
        () =>
          this.client.blocks.children.append({
            block_id: blockId,
            children: batch as never,
            ...position,
          }),
        CREATES_BLOCKS,
      );
      const blocks = response.results.slice(0, batch.length);
      created.push(...blocks);
      if ((after || atStart) && blocks.length > 0) {
        after = blocks[blocks.length - 1]!.id;
        atStart = false;
      }
    }
    return created;
  }

  /**
   * 깊이 제한 없는 블록 트리를 맨 끝에 덧붙인다 — 요청 한도(깊이 두 단계 · 100 개 · 1000 블록)를 넘는
   * 자식은 부모를 만든 뒤 그 아래에 마저 붙인다({@link shapeAppendRequests}). 더 깊은 블록의 id 는
   * 응답에 없어 부모의 자식 목록을 읽어 찾는다.
   *
   * `options.atStart` 면 맨 위 블록을 맨 앞에 넣는다 — 본문 뒤에 둘 블록(폴더 첨부)을 남기고 본문만 바꿀 때.
   *
   * 중간에 실패하면 그때까지 만든 블록은 남는다 — 호출측이 실패로 알린다.
   */
  async appendBlockTree(
    parentId: string,
    blocks: readonly BlockRequest[],
    options?: { readonly atStart?: boolean },
  ): Promise<void> {
    const listed = new Map<string, string[]>();
    const childIds = async (id: string): Promise<string[]> => {
      let ids = listed.get(id);
      if (ids === undefined) {
        ids = (await this.fetchAllChildren(id)).map((b) => b.id);
        listed.set(id, ids);
      }
      return ids;
    };
    const queue: Array<{ parentId: string; blocks: readonly BlockRequest[]; top?: boolean }> = [
      { parentId, blocks, top: true },
    ];
    // 맨 앞에 넣는 맨 위 블록의 다음 자리 — 앞 요청의 마지막 블록 뒤
    let topAfter: string | undefined;
    while (queue.length > 0) {
      const next = queue.shift()!;
      for (const request of shapeAppendRequests(next.blocks)) {
        const position: AppendPosition | undefined =
          next.top && options?.atStart
            ? topAfter
              ? { after: topAfter }
              : { atStart: true }
            : undefined;
        const created = await this.appendChildren(
          next.parentId,
          request.map((shaped) => shaped.body),
          position,
        );
        if (position) topAfter = created[created.length - 1] ?? topAfter;
        for (const [k, shaped] of request.entries()) {
          for (const pending of shaped.pending) {
            let id = created[k]!;
            for (const step of pending.path) {
              const ids = await childIds(id);
              if (ids[step] === undefined) {
                throw new Error(`방금 만든 블록의 자식을 찾지 못함 (${id} 의 ${step + 1}번째)`);
              }
              id = ids[step]!;
            }
            queue.push({ parentId: id, blocks: pending.children });
          }
        }
      }
    }
  }

  async deleteBlock(blockId: string): Promise<void> {
    await this.withRateLimit(() => this.client.blocks.delete({ block_id: blockId }));
  }

  /**
   * 코드 블록의 글을 바꾼다 — Markdown API 로 보낼 수 없는 코드(코드 속 ``` 줄, S-22)를 블록으로
   * 채운다. 긴 코드는 rich text 여럿에 나눠 담는다. 같은 글로 다시 보내도 결과가 같아 모호한 실패는
   * 다시 보낸다.
   */
  async updateCodeBlockText(
    blockId: string,
    code: string,
    language: LanguageRequest,
  ): Promise<void> {
    const chunks = richTextChunks(code);
    if (chunks === null) {
      throw new Error(`코드가 너무 길어 Notion 코드 블록 하나에 담을 수 없음 (${code.length}자)`);
    }
    await this.withRateLimit(() =>
      this.client.blocks.update({
        block_id: blockId,
        code: {
          language,
          rich_text: chunks.map((content) => ({ type: "text" as const, text: { content } })),
        },
      }),
    );
  }

  /**
   * 페이지 코드 블록의 글 — 컨테이너 안까지. 받은 markdown 만으로 코드 범위를 가를 수 없을 때(코드 속
   * ``` 줄, S-22) 블록의 글로 맞춘다.
   */
  async getCodeBlockTexts(pageId: string): Promise<string[]> {
    return (await this.fetchAllChildrenDeep(pageId)).flatMap((block) =>
      block.type === "code" ? [block.code.rich_text.map((t) => t.plain_text).join("")] : [],
    );
  }

  // ─── File Upload ───

  /** single_part 업로드 상한 (Notion API 규격 20MB) */
  private static readonly SINGLE_PART_MAX_BYTES = 20 * 1024 * 1024;
  /** multi_part 파트 크기 — 규격상 마지막 파트 제외 5~20MB, 10MB 고정 사용 */
  private static readonly MULTI_PART_CHUNK_BYTES = 10 * 1024 * 1024;

  async uploadFile(fileData: Blob, filename: string, contentType: string): Promise<string> {
    // create 에 선언한 content_type 과 Blob 자체 타입이 다르면 send 가 400 으로 거부된다
    // (실측: "Current file content type ... does not match the original content type").
    // 호출자가 타입 없는 Blob 을 넘겨도 동작하도록 여기서 정합을 보장한다.
    if (fileData.type !== contentType) {
      fileData = new Blob([fileData], { type: contentType });
    }
    if (fileData.size > NotionClient.SINGLE_PART_MAX_BYTES) {
      return this.uploadFileMultiPart(fileData, filename, contentType);
    }

    const upload = await this.withRateLimit(() =>
      this.client.fileUploads.create({ filename, content_type: contentType }),
    );

    const fileUploadId = (upload as unknown as { id: string }).id;

    const sendResult = await this.withRateLimit(() =>
      this.client.fileUploads.send({
        file_upload_id: fileUploadId,
        file: { data: fileData, filename },
      }),
    );

    const status = (sendResult as unknown as { status: string }).status;
    if (status === "pending") {
      await this.withRateLimit(() =>
        this.client.fileUploads.complete({ file_upload_id: fileUploadId }),
      );
    }

    return fileUploadId;
  }

  /** 20MB 초과 파일의 multi_part 업로드 — part_number 는 API 규격상 문자열("1"부터) */
  private async uploadFileMultiPart(
    fileData: Blob,
    filename: string,
    contentType: string,
  ): Promise<string> {
    const chunkSize = NotionClient.MULTI_PART_CHUNK_BYTES;
    const numberOfParts = Math.ceil(fileData.size / chunkSize);

    const upload = await this.withRateLimit(() =>
      this.client.fileUploads.create({
        mode: "multi_part",
        number_of_parts: numberOfParts,
        filename,
        content_type: contentType,
      }),
    );

    const fileUploadId = (upload as unknown as { id: string }).id;

    for (let part = 1; part <= numberOfParts; part++) {
      const chunk = fileData.slice((part - 1) * chunkSize, part * chunkSize, contentType);
      await this.withRateLimit(() =>
        this.client.fileUploads.send({
          file_upload_id: fileUploadId,
          part_number: String(part),
          file: { data: chunk, filename },
        }),
      );
    }

    await this.withRateLimit(() =>
      this.client.fileUploads.complete({ file_upload_id: fileUploadId }),
    );

    return fileUploadId;
  }

  // ─── Search & Navigation ───

  async search(params: {
    query?: string;
    filter?: { property: "object"; value: "page" | "data_source" };
    startCursor?: string;
    pageSize?: number;
  }): Promise<{ results: PageObjectResponse[]; nextCursor: string | null }> {
    const response = await this.withRateLimit(() =>
      this.client.search({
        query: params.query,
        filter: params.filter,
        start_cursor: params.startCursor,
        page_size: params.pageSize ?? this.defaultPageSize,
      }),
    );
    return {
      results: response.results as PageObjectResponse[],
      nextCursor: response.next_cursor,
    };
  }

  /**
   * `since` 뒤에 고친 페이지 — 최근 것부터. DB 행도 온다. 누가 마지막으로 고쳤는지도 싣는다: 수정
   * 시각은 분 단위라 같은 분 안의 편집은 편집자로만 가를 수 있다(N-05).
   */
  async searchRecentPages(since: string, signal?: AbortLike): Promise<RecentPage[]> {
    const results: RecentPage[] = [];
    let cursor: string | undefined;
    const sinceDate = new Date(since);

    outer: do {
      throwIfAborted(signal);
      const response = await this.withRateLimit(() =>
        this.client.search({
          filter: { property: "object", value: "page" },
          sort: { direction: "descending", timestamp: "last_edited_time" },
          start_cursor: cursor,
          page_size: this.defaultPageSize,
        }),
      );

      for (const page of response.results) {
        const p = page as PageObjectResponse;
        if (new Date(p.last_edited_time) <= sinceDate) {
          break outer;
        }
        results.push({
          id: p.id,
          last_edited_time: p.last_edited_time,
          last_edited_by: p.last_edited_by ? { id: p.last_edited_by.id } : null,
          parentDatabaseId: parentDatabaseIdOf(p),
          parent: p.parent,
          title: this.extractTitle(p),
        });
      }

      cursor = response.next_cursor ?? undefined;
    } while (cursor);

    return results;
  }

  /**
   * `since` 뒤에 속성(스키마) · 제목이 바뀐 data source — 최근 것부터. 속성을 더하거나 이름을 바꾸면 행은
   * 그대로라도 그 DB 의 `.base` 와 행의 frontmatter 가 바뀐다.
   */
  async searchRecentDataSources(since: string, signal?: AbortLike): Promise<RecentDataSource[]> {
    const results: RecentDataSource[] = [];
    let cursor: string | undefined;
    const sinceDate = new Date(since);

    outer: do {
      throwIfAborted(signal);
      const response = await this.withRateLimit(() =>
        this.client.search({
          filter: { property: "object", value: "data_source" },
          sort: { direction: "descending", timestamp: "last_edited_time" },
          start_cursor: cursor,
          page_size: this.defaultPageSize,
        }),
      );

      for (const result of response.results) {
        const ds = result as unknown as {
          id: string;
          last_edited_time: string;
          parent?: { database_id?: string };
        };
        if (new Date(ds.last_edited_time) <= sinceDate) break outer;
        results.push({
          id: ds.id,
          last_edited_time: ds.last_edited_time,
          databaseId: ds.parent?.database_id ?? null,
        });
      }

      cursor = response.next_cursor ?? undefined;
    } while (cursor);

    return results;
  }

  /**
   * 페이지 바로 아래의 DB 가운데 제목이 `title` 인 것 — 없으면 null. 메타 DB 를 찾는다(ADR-061). 검색은 방금 만든 DB 를
   * 몇 분 동안 내놓지 않아(색인 지연) 다른 볼트가 찾지 못했다 — 부모의 블록을 읽는다.
   */
  async findChildDatabase(
    parentPageId: string,
    title: string,
  ): Promise<{ databaseId: string; dataSourceId: string } | null> {
    const children = await this.fetchAllChildren(parentPageId);
    for (const block of children) {
      if (block.type !== "child_database" || block.child_database.title !== title) continue;
      const meta = await this.getDatabaseMeta(block.id);
      const dataSourceId = meta.dataSources[0]?.id;
      if (dataSourceId && !meta.inTrash) return { databaseId: block.id, dataSourceId };
    }
    return null;
  }

  async getChildPages(parentId: string): Promise<PageObjectResponse[]> {
    const blocks = await this.fetchAllChildrenDeep(parentId);
    const childPageBlocks = blocks.filter((b) => b.type === "child_page");

    if (childPageBlocks.length === 0) return [];

    const pages = await Promise.all(childPageBlocks.map((b) => this.getPage(b.id)));
    // 휴지통/아카이브된 페이지 제외: 부모 블록에는 child_page 참조가 남아 있어도
    // 대상 페이지가 삭제(in_trash)·보관(archived)된 경우 블록 조회 시 object_not_found가
    // 발생하므로 동기화 대상에서 사전 제거한다. (재귀 스캔의 무한·실패 전파 차단)
    return pages.filter((p) => !isTrashedOrArchived(p));
  }

  async getChildDatabaseIds(parentId: string): Promise<string[]> {
    const children = await this.fetchAllChildren(parentId);
    return children.filter((b) => b.type === "child_database").map((b) => b.id);
  }

  /**
   * root 서브트리를 직접 BFS 순회해 하위 페이지를 모두 수집한다(중첩 깊이 무관·무손실).
   * 비용은 서브트리 전체 블록 수에 비례한다.
   *
   * @param opts.maxRequests 이 순회가 쓸 요청 수. 각 페이지 처리 전 초과를 검사해
   *   초과 시 {@link DiscoveryTooLargeError}를 던진다(대규모 서브트리 → search 폴백 유도).
   *   **그때까지 찾은 페이지는 에러의 `partial` 에 실어 보낸다** — 버리면 호출측이 두
   *   경로를 경합시키게 되고, 어느 쪽이 이기는지를 벽시계가 정하게 된다(R12-A).
   *   미지정 시 무제한(기존 동작 유지 — 테스트 mock 경로는 영향 없음).
   * @param opts.signal 취소되면 다음 페이지로 가기 전에 `OperationAbortedError` 로 멈춘다.
   */
  async getChildPagesRecursive(
    parentId: string,
    opts?: { maxRequests?: number; signal?: AbortLike },
  ): Promise<PageObjectResponse[]> {
    const all: PageObjectResponse[] = [];
    let currentLevel: string[] = [parentId];
    const start = this.requestsSent;

    while (currentLevel.length > 0) {
      const nextLevel: string[] = [];

      for (const id of currentLevel) {
        throwIfAborted(opts?.signal);
        const spent = this.requestsSent - start;
        if (opts?.maxRequests !== undefined && spent >= opts.maxRequests) {
          throw new DiscoveryTooLargeError(spent, all);
        }
        let children: PageObjectResponse[];
        try {
          children = await this.getChildPages(id);
        } catch (error) {
          // 한 서브트리가 접근 불가(공유 해제·삭제 등)여도 전체 스캔이 중단되지 않도록
          // 해당 노드만 건너뛴다. 형제·다른 가지의 페이지 손실을 방지한다.
          getLogger().warn(
            `[Im-Nobsidian] 하위 페이지 스캔 건너뜀 (${id}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          continue;
        }
        for (const child of children) {
          all.push(child);
          nextLevel.push(child.id);
        }
      }

      currentLevel = nextLevel;
    }

    return all;
  }

  /**
   * 블록 → 그 블록을 품은 페이지(정규화 id). 페이지가 아니면(DB · 워크스페이스) null. 실행을 넘어 상태 메타에 둔다
   * ({@link exportBlockOwners}) — API 로는 블록을 다른 페이지로 옮길 수 없다. 화면에서 옮긴 블록이 id 를 지키는지는 확인하지
   * 못했다 — 그래서 `--force` 는 이 표를 비우고 처음부터 묻는다.
   * 예전에는 전체 대조마다 워크스페이스의 블록 부모를 처음부터 다시 물었다(2026-12-04 실측: 대조 한 번에 47번).
   */
  private readonly blockOwners = new Map<string, string | null>();
  private readonly blockOwnersInFlight = new Map<string, Promise<string | null>>();

  /** 아직 주인 페이지를 모르는 블록 — 오르려면 블록마다 요청이 든다. */
  unknownBlockOwners(blockIds: Iterable<string>): string[] {
    return [...new Set([...blockIds].map(normalizeNotionId))].filter(
      (id) => !this.blockOwners.has(id),
    );
  }

  /**
   * 페이지 안(블록 속까지)에 든 자식 DB 블록 id — 자식 페이지 안으로는 내려가지 않는다. 요청은 페이지 하나와 자식이 있는
   * 블록마다 한 번.
   */
  async getNestedChildDatabaseIds(pageId: string): Promise<string[]> {
    const ids: string[] = [];
    const walk = (nodes: BlockTreeNode[]): void => {
      for (const node of nodes) {
        if (node.type === "child_database") ids.push(node.id);
        if (node.children) walk(node.children);
      }
    };
    walk(await this.getBlockTree(pageId));
    return ids;
  }

  /** 상태 메타에 둘 블록 → 페이지 표. */
  exportBlockOwners(): Record<string, string | null> {
    return Object.fromEntries(this.blockOwners);
  }

  /** 지난 실행이 둔 블록 → 페이지 표를 읽는다. 모르는 모양은 버린다. */
  importBlockOwners(entries: unknown): void {
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) return;
    for (const [block, owner] of Object.entries(entries as Record<string, unknown>)) {
      if (typeof owner === "string" || owner === null) this.blockOwners.set(block, owner);
    }
  }

  /**
   * 블록을 품은 페이지까지 블록 부모를 거슬러 오른다. 거쳐 간 블록을 모두 적는다 — 한 컬럼 묶음의 다른 열에 든 형제
   * 페이지가 같은 사슬을 다시 오르지 않는다. 읽지 못하면 null 이고 적지 않는다(다음에 다시 묻는다).
   */
  /**
   * 여러 블록의 주인 페이지를 한꺼번에 알아 둔다 — 서로 기다릴 필요가 없어 {@link PARALLEL_READS} 개씩 보낸다. 예전에는
   * 하나씩 차례로 올라 전체 대조 한 번에 블록 부모 177번이 48초였다(2026-12-04 실측, `--force`). 알아 둔 것은
   * {@link resolveBlockOwnerPage} 가 표에서 바로 답한다.
   */
  async prefetchBlockOwners(blockIds: Iterable<string>, signal?: AbortLike): Promise<void> {
    const pending = [
      ...new Set([...blockIds].filter((id) => !this.blockOwners.has(normalizeNotionId(id)))),
    ];
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < pending.length) {
        throwIfAborted(signal);
        await this.resolveBlockOwnerPage(pending[next++]!);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_READS, pending.length) }, worker));
  }

  async resolveBlockOwnerPage(blockId: string, depth = 0): Promise<string | null> {
    const key = normalizeNotionId(blockId);
    const cached = this.blockOwners.get(key);
    if (cached !== undefined) return cached;
    // 같은 블록을 다른 갈래가 이미 묻고 있으면 그 답을 기다린다 — 한꺼번에 오를 때 같은 사슬을 두 번 묻지 않게.
    const inFlight = this.blockOwnersInFlight.get(key);
    if (inFlight) return inFlight;
    if (depth >= 20) return null;
    const asking = (async (): Promise<string | null> => {
      let bp: { type: string; page_id?: string; block_id?: string };
      try {
        bp = ((await this.getBlock(blockId)) as unknown as { parent: typeof bp }).parent;
      } catch (error) {
        // 부모 해소 실패 = 이 블록에 중첩된 페이지 · DB 가 결과에서 조용히 빠진다는 뜻이다 — 알린다(R12-B).
        // 적어 두지 않는다 — 다음에 다시 묻는다.
        getLogger().warn(
          `[Im-Nobsidian] 부모 블록 해소 실패 (${blockId}) — 이 블록에 중첩된 페이지 · DB 는 ` +
            `이번 search 디스커버리에서 제외됨: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      }
      let owner: string | null;
      if (bp?.type === "page_id" && bp.page_id) owner = bp.page_id;
      else if (bp?.type === "block_id" && bp.block_id) {
        owner = await this.resolveBlockOwnerPage(bp.block_id, depth + 1);
        // 위 사슬을 읽지 못했으면(표에 없음) 이 블록도 적지 않는다.
        if (owner === null && !this.blockOwners.has(normalizeNotionId(bp.block_id))) return null;
      } else owner = null; // data_source_id/database_id/workspace → 페이지 소유자 아님
      this.blockOwners.set(key, owner);
      return owner;
    })();
    this.blockOwnersInFlight.set(key, asking);
    try {
      return await asking;
    } finally {
      this.blockOwnersInFlight.delete(key);
    }
  }

  /**
   * 워크스페이스의 data source 를 bulk search 로 열거한다(100/요청) — DB 발견용. 휴지통은 뺀다. 한 DB 의 data source 가
   * 여럿이면 DB 는 한 번만 싣는다.
   */
  async searchAllDatabases(
    signal?: AbortLike,
  ): Promise<
    Array<{ databaseId: string; parent: { type: string; page_id?: string; block_id?: string } }>
  > {
    const byDatabase = new Map<
      string,
      { databaseId: string; parent: { type: string; page_id?: string; block_id?: string } }
    >();
    let cursor: string | undefined;
    do {
      throwIfAborted(signal);
      const r = await this.withRateLimit(() =>
        this.client.search({
          filter: { property: "object", value: "data_source" },
          start_cursor: cursor,
          page_size: this.defaultPageSize,
        }),
      );
      for (const result of r.results as unknown as Array<{
        in_trash?: boolean;
        archived?: boolean;
        parent?: { type?: string; database_id?: string };
        database_parent?: { type: string; page_id?: string; block_id?: string };
      }>) {
        if (result.in_trash || result.archived) continue;
        const databaseId = result.parent?.database_id;
        if (!databaseId || !result.database_parent) continue;
        byDatabase.set(normalizeNotionId(databaseId), {
          databaseId: normalizeNotionId(databaseId),
          parent: result.database_parent,
        });
      }
      cursor = r.has_more ? (r.next_cursor ?? undefined) : undefined;
    } while (cursor);
    return [...byDatabase.values()];
  }

  /**
   * 휴지통에 있는 페이지 · DB 를 수정 시각 최신순으로 받는다 — `stopAt` 보다 먼저 고친 것이 나오면 멈춘다. 휴지통에 넣으면
   * 그 페이지의 수정 시각이 넣은 때로 바뀐다(2026-12-04 실측). 2025-09-03 판에서 `filter: { in_trash: true }` 는 이제
   * 200 이다(2026-10-28 에는 400 이었다 — ADR-058).
   *
   * 색인은 몇십 초 늦을 수 있고 «모두 돌려준다» 는 보장이 없다 — 부른 쪽이 후보를 페이지 조회로 확인하고, 하나씩 묻는
   * 차례(deletion-sweep)를 보정으로 남긴다.
   *
   * @param maxRequests 이만큼 받고 멈춘다 — 처음 보는 휴지통이 커도 비용을 묶는다.
   * @returns 압축하지 않은 정규화 id 의 집합과 다 받았는지
   */
  async searchTrashedPages(
    stopAt: string | null,
    maxRequests: number,
    signal?: AbortLike,
  ): Promise<{ readonly ids: Set<string>; readonly complete: boolean }> {
    const ids = new Set<string>();
    const stopMs = stopAt === null ? NaN : Date.parse(stopAt);
    let cursor: string | undefined;
    for (let sent = 0; sent < maxRequests; sent++) {
      throwIfAborted(signal);
      const r = await this.withRateLimit(() =>
        this.client.search({
          filter: { in_trash: true } as never,
          sort: { direction: "descending", timestamp: "last_edited_time" },
          start_cursor: cursor,
          page_size: this.defaultPageSize,
        }),
      );
      let reachedStop = false;
      for (const result of r.results as unknown as Array<{
        id: string;
        last_edited_time?: string;
      }>) {
        const edited = result.last_edited_time ? Date.parse(result.last_edited_time) : NaN;
        if (Number.isFinite(stopMs) && Number.isFinite(edited) && edited < stopMs) {
          reachedStop = true;
          break;
        }
        ids.add(normalizeNotionId(result.id));
      }
      if (reachedStop || !r.has_more || !r.next_cursor) return { ids, complete: true };
      cursor = r.next_cursor;
    }
    return { ids, complete: false };
  }

  /** 워크스페이스에서 통합에 공유된 모든 페이지를 bulk search 로 열거한다(100/요청). */
  async searchAllPages(signal?: AbortLike): Promise<PageObjectResponse[]> {
    const pages: PageObjectResponse[] = [];
    let cursor: string | undefined;
    do {
      throwIfAborted(signal);
      const r = await this.search({
        filter: { property: "object", value: "page" },
        startCursor: cursor,
      });
      pages.push(...r.results);
      cursor = r.nextCursor ?? undefined;
    } while (cursor);
    return pages;
  }

  /**
   * root 하위 페이지를 **search 기반**으로 디스커버리한다(대규모 서브트리용 폴백).
   *
   * 전략: 워크스페이스 전체 페이지를 1회 bulk search 로 열거(비용 ∝ 워크스페이스 페이지 수,
   * 예측가능·유한)한 뒤, 각 페이지의 부모 체인을 따라 root 도달 여부를 판정한다. page_id
   * 부모는 메모리 맵으로 추가 호출 없이 즉시 해석하고, block_id 부모(컬럼·토글 등 레이아웃에
   * 중첩된 페이지)만 getBlock 으로 소유 페이지를 해석(memo)한다. search 는 중첩 깊이와 무관하게
   * 모든 페이지를 반환하므로 직접 순회와 동일하게 **무손실**이다.
   *
   * getChildPagesRecursive 와 동일 집합을 보장하기 위해:
   *  - DB 행(parent=data_source_id/database_id)은 child_page 로 도달 불가 → 제외
   *  - 휴지통/보관(in_trash/archived) 페이지 제외
   *  - root 자신은 제외(직접 순회도 root 의 *자식*부터 수집)
   */
  async getPagesUnderRootViaSearch(
    rootId: string,
    signal?: AbortLike,
  ): Promise<PageObjectResponse[]> {
    const all = await this.searchAllPages(signal);
    const rootN = normalizeNotionId(rootId);
    const byId = new Map<string, PageObjectResponse>();
    for (const p of all) byId.set(normalizeNotionId(p.id), p);

    type Parent = {
      type: string;
      page_id?: string;
      block_id?: string;
      data_source_id?: string;
      database_id?: string;
    };

    const resolveBlockOwner = (blockId: string) => this.resolveBlockOwnerPage(blockId);

    // pageId(normalized) → root 하위 여부. 체인 전체를 한 번에 memo 한다.
    const memo = new Map<string, boolean>();
    const isUnderRoot = async (startId: string): Promise<boolean> => {
      const chain: string[] = [];
      let cur: string | null = normalizeNotionId(startId);
      const seen = new Set<string>();
      let result = false;
      while (cur && !seen.has(cur)) {
        if (cur === rootN) {
          result = true;
          break;
        }
        const cached = memo.get(cur);
        if (cached !== undefined) {
          result = cached;
          break;
        }
        seen.add(cur);
        chain.push(cur);
        const pg = byId.get(cur);
        if (!pg) break; // 부모가 열거 집합 밖(root 위/미공유) → root 하위 아님
        const parent = pg.parent as Parent;
        if (parent.type === "page_id" && parent.page_id) {
          cur = normalizeNotionId(parent.page_id);
        } else if (parent.type === "block_id" && parent.block_id) {
          const owner = await resolveBlockOwner(parent.block_id);
          cur = owner ? normalizeNotionId(owner) : null;
        } else {
          cur = null; // workspace/data_source_id/database_id → 체인 종료
        }
      }
      for (const c of chain) memo.set(c, result);
      return result;
    };

    // 블록 안에 둔 페이지의 주인을 먼저 한꺼번에 알아 둔다 — 아래 차례 판정은 표에서 답을 얻는다.
    await this.prefetchBlockOwners(
      all.flatMap((p) => {
        const parent = p.parent as Parent;
        return parent.type === "block_id" && parent.block_id && !isTrashedOrArchived(p)
          ? [parent.block_id]
          : [];
      }),
      signal,
    );

    const out: PageObjectResponse[] = [];
    for (const p of all) {
      throwIfAborted(signal);
      const pid = normalizeNotionId(p.id);
      if (pid === rootN) continue; // root 자신 제외
      const ptype = (p.parent as Parent).type;
      if (ptype === "data_source_id" || ptype === "database_id") continue; // DB 행 제외
      if (isTrashedOrArchived(p)) continue;
      if (await isUnderRoot(p.id)) out.push(p);
    }
    return out;
  }

  // ─── Views API ───

  async listDatabaseViews(databaseId: string): Promise<ViewConfig[]> {
    const allViews: ViewConfig[] = [];
    let cursor: string | undefined;

    do {
      const response = await this.withRateLimit(() =>
        this.client.views.list({
          database_id: databaseId,
          start_cursor: cursor,
          page_size: this.defaultPageSize,
        }),
      );

      const viewRefs = (response as ListDatabaseViewsResponse).results;
      // 보기 하나를 읽지 못하면 통째로 실패한다 — 빠진 목록으로 `.base` · 사이드카를 다시 쓰면 그 보기가
      // 볼트에서 사라진다. 부른 쪽이 받아 둔 보기를 쓴다. API 가 모르는 보기 종류만 건너뛴다 — 언제 물어도
      // 읽지 못하므로 볼트에 있던 적이 없다.
      for (const ref of viewRefs) {
        let detail: ViewConfig | null;
        try {
          detail = await this.getView(ref.id as string);
        } catch (error) {
          const type = unsupportedViewTypeOf(error);
          if (type === null) throw error;
          getLogger().warn(`[Im-Nobsidian] API 가 읽지 못하는 보기 종류(${type})라 건너뜀`);
          continue;
        }
        if (detail) allViews.push(detail);
      }

      cursor = (response as ListDatabaseViewsResponse).next_cursor as string | undefined;
    } while (cursor);

    return allViews;
  }

  /** DB 에 보기를 만든다. 다시 보내면 같은 보기가 둘 생긴다 — 재시도하지 않는다. @returns 만든 보기 id */
  async createView(params: {
    databaseId: string;
    dataSourceId: string;
    request: ViewRequest;
  }): Promise<string> {
    const view = await this.withRateLimit(
      () =>
        this.client.views.create({
          ...params.request,
          database_id: params.databaseId,
          data_source_id: params.dataSourceId,
        } as never),
      NOT_IDEMPOTENT,
    );
    return (view as { id: string }).id;
  }

  /** 보기를 지운다. DB 의 마지막 보기는 지우지 못한다(400). */
  async deleteView(viewId: string): Promise<void> {
    await this.withRateLimit(() => this.client.views.delete({ view_id: viewId }));
  }

  /**
   * 보기를 고친다(ADR-046). 보내지 않은 항목은 그대로 두고 null 은 지운다. `configuration.properties` 는 통째로 바뀐다 —
   * 목록에 없는 속성은 숨겨지고 목록 차례가 열 차례다(2026-10-29 실측).
   */
  async updateView(viewId: string, request: ViewUpdateRequest): Promise<void> {
    await this.withRateLimit(() =>
      this.client.views.update({ ...request, view_id: viewId } as never),
    );
  }

  async getView(viewId: string): Promise<ViewConfig | null> {
    const view = await this.withRateLimit(() => this.client.views.retrieve({ view_id: viewId }));

    const v = view as DataSourceViewObjectResponse;
    if (!v.type) return null;

    return parseViewResponse(v);
  }

  async getDatabaseViewsConfig(databaseId: string): Promise<DatabaseViewsConfig> {
    const views = await this.listDatabaseViews(databaseId);
    return {
      databaseId,
      lastSynced: new Date().toISOString(),
      views,
    };
  }

  // ─── Cover / Icon Extraction ───

  extractCover(page: PageObjectResponse): PageCover | null {
    const raw = page as unknown as {
      cover?: {
        type: string;
        file?: { url: string; expiry_time?: string };
        external?: { url: string };
      };
    };
    if (!raw.cover) return null;

    if (raw.cover.type === "file" && raw.cover.file) {
      return {
        type: "file",
        url: raw.cover.file.url,
        expiryTime: raw.cover.file.expiry_time,
      };
    }
    if (raw.cover.type === "external" && raw.cover.external) {
      return { type: "external", url: raw.cover.external.url };
    }
    return null;
  }

  /** 페이지 아이콘 — `value` 는 frontmatter 에 적는 꼴이다(`notion/decoration-values.ts`). */
  extractIcon(page: PageObjectResponse): PageIcon | null {
    const raw = (page as unknown as { icon?: { type?: string; icon?: { color?: string } } }).icon;
    const icon = iconValueOf(raw);
    if (!raw || !icon) return null;
    return {
      type: raw.type as PageIcon["type"],
      value: icon.value,
      ...(raw.type === "icon" && raw.icon?.color ? { color: raw.icon.color } : {}),
    };
  }

  // ─── Property Extraction ───

  extractTitle(page: PageObjectResponse): string {
    const props = page.properties as Record<
      string,
      { type: string; title?: Array<{ plain_text?: string }> }
    >;
    for (const prop of Object.values(props)) {
      // 빈 제목 행은 Notion 이 title 을 배열이 아닌 빈 객체({})로 돌려주기도 한다.
      // Array.isArray 가드 없이 .map 을 호출하면 "title.map is not a function" 으로
      // 그 행 전체가 pull 실패→손실되고 매 pull 마다 churn 이 남는다(멱등성 위반).
      if (prop.type === "title" && Array.isArray(prop.title)) {
        const joined = prop.title.map((t) => t.plain_text ?? "").join("");
        if (joined) return joined;
      }
    }
    return "제목 없음";
  }

  /**
   * 페이지 모드 pull(extractProperties)의 relation/people 속성을 raw Notion UUID 가
   * 아니라 [[제목]] 위키링크로 해소하도록 resolver 를 주입한다. 주입하지 않으면 매
   * pull 마다 relation 이 raw UUID 로 재생성돼, 후처리(resolveNotionLinks)에만 의존하는
   * 2-write churn 이 남는다(M1). DB 모드는 orchestrator/DatabaseSyncer 의 자체 mapper 가
   * 이미 resolver 를 주입받아 면역이다.
   */
  setWikilinkResolver(resolver: WikilinkResolver): void {
    this.propertyMapper.setWikilinkResolver(resolver);
  }

  extractProperties(page: PageObjectResponse): Record<string, unknown> {
    return this.propertyMapper.fromNotionProperties(page.properties as Record<string, unknown>);
  }

  // ─── Internal ───

  /**
   * 다음 요청이 나갈 수 있는 가장 이른 시각(epoch ms). 요청마다 이 자리를 «먼저 잡고» 기다린다 — 동시 칸
   * (`concurrency`)이 여럿이어도 시작 간격이 `minRequestInterval` 아래로 내려가지 않는다. 예전에는 칸마다 마지막 요청
   * 시각을 같이 읽고 같이 잔 뒤 한꺼번에 나가, 350ms 간격(초당 약 3회)이 실제로는 초당 8회 남짓이 되어 큰 볼트의 첫
   * push 가 429 를 거듭 맞았다(P10 실측 — 1,000 노트에서 Retry-After 40초).
   */
  private nextRequestAt = 0;

  /**
   * 429 이후 **클라이언트 전체**가 쉬어야 하는 시각(epoch ms).
   *
   * rate limit 은 요청 하나의 문제가 아니라 워크스페이스 전체에 걸린 신호다. 그러니
   * 429 를 맞은 요청만 기다리게 두면 나머지 슬롯이 곧바로 다시 두드려 429 를 재생산한다.
   * 슬롯을 붙잡아 남을 막는 대신, 다 같이 보는 이 게이트로 쉬게 한다.
   */
  private cooldownUntil = 0;

  /**
   * Free 워크스페이스 블록 한도에 막힌 거절과 그 시각. 막힌 동안 블록을 만드는 요청은 보내지 않고 이 거절을 그대로
   * 돌려준다 — 플랜을 올리기 전에는 풀리지 않으므로 노트마다 같은 거절을 받으러 가지 않는다. 그 사이 플랜을
   * 올렸을 수 있어 {@link BLOCK_LIMIT_RECHECK_MS} 가 지나면 다시 보내 본다.
   */
  private blockLimit: { readonly error: NotionBlockLimitError; readonly at: number } | null = null;

  /**
   * 요청 1건을 rate limit 슬롯 안에서 실행하고, 재시도 가능한 실패는 백오프 후 다시 시도한다.
   *
   * 백오프 대기는 **슬롯을 놓은 뒤** 한다. 예전 구현은 `sema.acquire()` 안에서 재시도
   * 전체(최대 60초 x 5회)를 돌려, 불운한 요청 하나가 동시성 한 칸을 최대 5분 점유했다.
   * 동시성 기본값이 3이므로 그런 요청 3건이면 클라이언트 전체가 멈춘다. 게다가 재시도는
   * 로그를 한 줄도 남기지 않아, 겉보기에는 죽은 프로세스와 구분되지 않았다 — 실제로
   * 268페이지 pull 이 진행 로그가 멈춘 채 수 분씩 정지하는 것으로 나타났다(R9).
   * 그래서 (1) 대기 중에는 슬롯을 반납하고, (2) 429 는 {@link cooldownUntil} 전역
   * 게이트로 함께 쉬고, (3) 모든 재시도를 경고로 남긴다.
   *
   * `idempotent: false` 는 두 번 적용되면 결과가 달라지는 쓰기다(페이지 생성 · 블록
   * 덧붙이기 · 부분 치환). 이런 요청은 서버가 «처리하지 않았다» 고 분명히 말한 실패만
   * 다시 보낸다. 타임아웃 · 연결 끊김 · 5xx 는 요청이 이미 적용됐을 수 있고 Notion 은
   * 멱등 키를 받지 않으므로, 다시 보내면 같은 페이지 · 같은 블록이 두 벌 생긴다.
   * 그런 실패는 호출측으로 올린다 — 페이지 생성은 WAL(pending_operations)이 부모에서
   * 제목으로 찾아 입양한다.
   */
  private async withRateLimit<T>(
    fn: () => Promise<T>,
    options?: {
      readonly idempotent?: boolean;
      readonly createsBlocks?: boolean;
      /** data source 조회 — 창 예산과 함께 {@link DATA_SOURCE_QUERY_INTERVAL_MS} 간격도 지킨다. */
      readonly dataSourceQuery?: boolean;
    },
  ): Promise<T> {
    const idempotent = options?.idempotent ?? true;
    if (options?.createsBlocks && this.blockLimit) {
      if (Date.now() - this.blockLimit.at < BLOCK_LIMIT_RECHECK_MS) throw this.blockLimit.error;
      this.blockLimit = null;
    }
    this.requestsSent++;
    // 슬롯을 놓은 뒤에 기다리므로 대기값은 루프 밖에서 이어받는다(0 = 첫 시도).
    let backoffMs = 0;

    for (let attempt = 0; ; attempt++) {
      await this.sema.acquire();
      try {
        await this.waitForTurn(options?.dataSourceQuery ?? false);
        return await fn();
      } catch (error: unknown) {
        if (isWorkspaceBlockLimit(error)) {
          const limited = new NotionBlockLimitError(error);
          this.blockLimit = { error: limited, at: Date.now() };
          getLogger().warn(`[Im-Nobsidian] ${limited.message}`);
          throw limited;
        }
        if (!isRetryable(error, idempotent) || attempt >= this.maxRetries) throw error;

        // Retry-After 는 서버가 정한 **최소** 대기다. 예전처럼 0.5~1.0 배 지터로 깎으면
        // 절반은 서버가 말한 시각보다 일찍 두드려 429 를 다시 부른다. 서버 지정값은
        // 위로만 흔들고(1.0~1.25배), 지수 백오프에만 기존 지터를 유지한다.
        const retryAfterMs = extractRetryAfter(error);
        backoffMs =
          retryAfterMs !== null
            ? retryAfterMs * (1 + Math.random() * 0.25)
            : this.retryBaseDelayMs *
              Math.pow(this.retryBackoffFactor, attempt) *
              (0.5 + Math.random() * 0.5);

        // 429 · 529 는 요청 하나가 아니라 워크스페이스(또는 서비스) 전체에 걸린 신호다 —
        // 전원 대기로 승격한다. 판정 기준은 `Retry-After` 의 유무가 아니라 **상태 코드**다.
        // 헤더는 게이트웨이가 떼어먹을 수도, 노션이 안 실어 줄 수도 있는데 그때 쿨다운이
        // 통째로 사라지면 나머지 슬롯이 곧바로 다시 두드려 429 를 재생산한다.
        if (isExplicitRejection(error)) {
          this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + backoffMs);
        }

        getLogger().warn(
          `Notion API 재시도 ${attempt + 1}/${this.maxRetries} — ${Math.round(backoffMs)}ms 대기 (${describeRetryCause(error)})`,
        );
      } finally {
        this.sema.release();
      }

      await sleep(backoffMs);
    }
  }

  /**
   * 지난 60초 창 안에 나간 요청의 발사 시각(오름차순). 창 예산({@link windowBudget})을 넘지 않게 센다.
   *
   * Notion 의 한도는 «60초 창마다 N번» 이다 — 창 안에서는 몰아 보내도 된다(2026-12-04 실측). 예전에는 모든 요청을
   * 350ms 간격으로 고르게 늘어놓아, 요청 60번짜리 동기화도 21초가 걸렸다. 이제 창 예산 안에서는 바로 보내고,
   * 예산을 다 쓰면 가장 오래된 요청이 창을 벗어날 때까지 기다린다.
   */
  private readonly sentAt: number[] = [];

  /** 다음 data source 조회가 나갈 수 있는 가장 이른 시각(epoch ms). */
  private nextQueryAt = 0;

  /** 슬롯을 쥔 뒤의 발사 대기 — 전역 쿨다운(429) · 창 예산 · 최소 요청 간격을 함께 지킨다. */
  private async waitForTurn(dataSourceQuery: boolean): Promise<void> {
    for (;;) {
      const cooldownMs = this.cooldownUntil - Date.now();
      if (cooldownMs > 0) await sleep(cooldownMs);

      // 창을 벗어난 기록을 버리고, 예산이 찼으면 가장 오래된 요청이 창을 벗어날 때까지 기다린다.
      const windowStart = Date.now() - NOTION_RATE_WINDOW_MS;
      while (this.sentAt.length > 0 && this.sentAt[0]! <= windowStart) this.sentAt.shift();
      if (this.sentAt.length >= this.windowBudget) {
        await sleep(this.sentAt[0]! + NOTION_RATE_WINDOW_MS - Date.now() + 1);
        continue;
      }

      // 기다리기 «전에» 자리를 잡는다 — 잠든 사이 다른 칸이 같은 자리를 잡지 못한다.
      const now = Date.now();
      let at = Math.max(now, this.nextRequestAt);
      if (dataSourceQuery) at = Math.max(at, this.nextQueryAt);
      this.nextRequestAt = at + this.minRequestInterval;
      if (dataSourceQuery) this.nextQueryAt = at + DATA_SOURCE_QUERY_INTERVAL_MS;
      this.sentAt.push(at);
      if (at > now) await sleep(at - now);
      // 기다리는 사이 다른 칸이 429 를 맞았으면 쿨다운 뒤로 다시 줄을 선다
      if (this.cooldownUntil <= Date.now()) return;
    }
  }
}

/**
 * select/multi_select/status 속성에서 선택지·그룹을 뽑아낸다.
 *
 * status 만 `groups` 를 가지며, 그룹은 소속 옵션을 `option_ids` 로 가리킨다 —
 * 그래서 옵션의 `id` 도 함께 실어야 그룹을 이름으로 되돌릴 수 있다.
 */
function extractPropertyChoices(prop: Record<string, unknown>): {
  options?: BasePropertyOption[];
  groups?: BaseStatusGroup[];
} {
  const type = prop.type as string;
  if (type !== "select" && type !== "multi_select" && type !== "status") return {};

  const typeData = prop[type] as
    | {
        options?: Array<{ id?: string; name: string; color?: string }>;
        groups?: Array<{ name: string; color?: string; option_ids?: string[] }>;
      }
    | undefined;
  if (!typeData) return {};

  const result: { options?: BasePropertyOption[]; groups?: BaseStatusGroup[] } = {};
  if (typeData.options) {
    result.options = typeData.options.map((o) => ({ id: o.id, name: o.name, color: o.color }));
  }
  if (typeData.groups) {
    result.groups = typeData.groups.map((g) => ({
      name: g.name,
      color: g.color,
      optionIds: g.option_ids,
    }));
  }
  return result;
}

function definitionField(prop: Record<string, unknown>): {
  definition?: Readonly<Record<string, unknown>>;
} {
  const definition = propertyDefinitionOf(prop);
  return definition ? { definition } : {};
}

/** 실패의 HTTP 상태 — SDK 오류가 아니라 상태가 없으면 null. */
export function notionStatusOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : null;
}

/**
 * 서버가 요청을 «처리하지 않고» 거절했다고 분명히 말한 실패 — rate limit(429) ·
 * 서비스 과부하(529). 어떤 요청이든 다시 보내도 중복이 생기지 않는다. 이 요청만이 아니라
 * 클라이언트 전체가 쉬어야 하는 신호이기도 하다.
 */
function isExplicitRejection(error: unknown): boolean {
  const status = notionStatusOf(error);
  return status === 429 || status === 529;
}

/**
 * 요청이 서버에 적용됐는지 알 수 없는 실패 — 응답을 받지 못했거나(타임아웃 · 연결 끊김)
 * 서버가 처리 도중 넘어졌다(5xx). Notion 문서도 503 을 "60초 안에 응답하지 못함" 으로
 * 적는다. 두 번 적용해도 결과가 같은 요청만 다시 보낸다.
 */
export function isAmbiguousFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  if (code === "notionhq_client_request_timeout" || code === "ECONNRESET" || code === "ETIMEDOUT") {
    return true;
  }
  const status = notionStatusOf(error);
  return status === 500 || status === 502 || status === 503 || status === 504;
}

/**
 * Notion 이 이 연결의 API 접근을 막았다 — 429 이지만 쉬어도 풀리지 않는다. request-limits 문서(2026-09-24
 * changelog): `rate_limit_reason: "public_api_request_blocked"` 는 다시 보내지 말고 지원팀에 문의한다.
 * 다시 보내면 요청마다 대기를 다 채운 뒤에야 실패해 멈춘 것처럼 보인다.
 */
export function isRequestBlocked(error: unknown): boolean {
  return rateLimitReasonOf(error) === "public_api_request_blocked";
}

/**
 * 429 가 어느 한도에 걸렸는지(`additional_data.rate_limit_reason`). 연결 하나 · 워크스페이스 공용 · 엔드포인트 ·
 * 막힌 연결을 가른다 — 할 일이 다르다. 429 가 아니거나 실리지 않았으면 null.
 */
function rateLimitReasonOf(error: unknown): string | null {
  if (notionStatusOf(error) !== 429) return null;
  const data = (error as { additional_data?: { rate_limit_reason?: unknown } }).additional_data;
  return typeof data?.rate_limit_reason === "string" ? data.rate_limit_reason : null;
}

/**
 * Free 워크스페이스의 블록 한도에 막힌 거절인가(workspace-block-limits 문서, 2026-09-01) — 403
 * `restricted_resource` 에 `additional_data.block_limit` 이 실린다. 문서는 메시지 글자가 아니라 이 칸으로
 * 가르라고 한다. 권한이 없는 403 과 달리 플랜을 올리면 풀린다.
 */
export function isWorkspaceBlockLimit(error: unknown): boolean {
  if (notionStatusOf(error) !== 403) return false;
  const data = (error as { additional_data?: { block_limit?: unknown } }).additional_data;
  return data?.block_limit !== undefined && data.block_limit !== null;
}

/** 블록 한도에 막힌 동안 블록을 만드는 요청을 다시 보내 보기까지의 시간. */
const BLOCK_LIMIT_RECHECK_MS = 5 * 60_000;

/**
 * Free 워크스페이스 블록 한도에 막혀 새 내용을 만들 수 없다. Notion 이 준 사유를 그대로 싣고, 할 일을 앞에 붙인다.
 * 상태 코드(403)와 코드(`restricted_resource`)를 지켜 403 으로 판정하는 호출처가 그대로 알아본다.
 */
export class NotionBlockLimitError extends Error {
  readonly status = 403;
  readonly code = "restricted_resource";

  constructor(cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `Notion 워크스페이스가 무료 블록 한도를 다 써서 새 내용을 만들 수 없음 — Notion 에서 플랜을 올리면 풀린다 (Notion: ${reason})`,
      { cause },
    );
    this.name = "NotionBlockLimitError";
  }
}

function isRetryable(error: unknown, idempotent: boolean): boolean {
  if (isRequestBlocked(error)) return false;
  return isExplicitRejection(error) || (idempotent && isAmbiguousFailure(error));
}

/**
 * 재시도 사유를 로그 한 줄로 요약한다.
 *
 * 재시도 로그의 목적은 "왜 멈춘 것처럼 보였는가"에 답하는 것이다 — 429(rate limit)인지,
 * 5xx(노션 장애)인지, 소켓 끊김인지에 따라 운영자가 할 일이 전혀 다르므로 status·code 를
 * 모두 싣는다. 메시지는 토큰 같은 비밀을 담지 않는 SDK 요약문이라 그대로 붙여도 안전하다.
 */
export function describeRetryCause(error: unknown): string {
  if (typeof error !== "object" || error === null) return String(error);
  const e = error as { status?: unknown; code?: unknown; message?: unknown };
  const parts: string[] = [];
  if (typeof e.status === "number") parts.push(`status ${e.status}`);
  if (typeof e.code === "string") parts.push(e.code);
  const reason = rateLimitReasonOf(error);
  if (reason) parts.push(reason);
  if (typeof e.message === "string" && e.message) parts.push(e.message.slice(0, 120));
  return parts.length > 0 ? parts.join(" · ") : "알 수 없는 오류";
}

/**
 * `Retry-After` 를 존중하되 대기 상한을 둔다. 서버가 3600(=1시간)을 주면 프로세스가
 * 아무 말 없이 한 시간 멈춘다 — 그 위는 지수 백오프에 맡기고 재시도는 계속 이어간다.
 */
const MAX_RETRY_AFTER_MS = 60_000;

/**
 * 워크스페이스의 연결들이 함께 쓰는 한도(`public_api_space_request_rate_limit`)의 대기 상한. 문서는 이 대기가
 * 1분을 넘을 수 있다고 적는다 — 1분에서 자르면 서버가 말한 시각보다 먼저 두드려 429 를 다시 맞고 재시도만 버린다.
 * 그래도 한 시간씩 말없이 멈추지 않게 위는 막는다. 대기마다 재시도 로그가 남는다.
 */
const MAX_SHARED_RETRY_AFTER_MS = 5 * 60_000;

/**
 * 응답 헤더 컨테이너에서 헤더 하나를 꺼낸다 — **모양을 가정하지 않는다.**
 *
 * `@notionhq/client` 의 `APIResponseError.headers` 는 타입이 `unknown` 이고(fetch-types.d.ts
 * `SupportedResponse`), 실제로는 fetch 응답의 `Headers` 인스턴스가 그대로 실려 온다.
 * `Headers` 는 인덱스 접근(`h["retry-after"]`)에 **항상 undefined** 를 준다 — 값은
 * `.get()` 으로만 나온다. 그래서 인덱스로만 읽던 예전 코드는 `Retry-After` 를 단 한 번도
 * 못 봤고, 429 를 맞아도 서버가 지정한 대기 대신 지수 백오프로만 물러났다(라이브 429
 * 폭풍에서 기록된 대기값이 전부 `base·2^n` 패턴이었던 게 그 증거다).
 *
 * 커스텀 `fetch` 를 주입하면 평범한 객체나 `Map` 이 올 수도 있으므로 세 모양을 모두 받는다.
 * 평범한 객체는 대소문자를 가리지 않는다 — HTTP 헤더 이름은 원래 대소문자 구분이 없고,
 * `Headers`/`Map` 과 달리 객체는 서버가 보낸 표기를 그대로 유지하기 때문이다.
 */
function readHeader(headers: unknown, name: string): string | null {
  if (typeof headers !== "object" || headers === null) return null;

  const get = (headers as { get?: unknown }).get;
  if (typeof get === "function") {
    // Headers · Map 둘 다 get(name) 계약을 만족한다.
    const value: unknown = (get as (key: string) => unknown).call(headers, name);
    return typeof value === "string" && value ? value : null;
  }

  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() !== name) continue;
    return typeof value === "string" && value ? value : null;
  }
  return null;
}

/**
 * `Retry-After` 헤더를 밀리초로 읽는다. 없거나 해석할 수 없으면 null(지수 백오프로 넘김).
 *
 * 숫자만 오리라 가정하면 안 된다 — RFC 9110 은 HTTP-date 형식도 허용한다
 * (`Retry-After: Wed, 21 Oct 2015 07:28:00 GMT`). 예전 코드의 `Number(raw) * 1000` 은
 * 이때 NaN 을 내고, `setTimeout(_, NaN)` 은 **즉시** 깨어난다 — 429 를 맞은 직후
 * 대기 없이 곧장 재시도하는, 가장 하면 안 되는 동작이 된다. 날짜형은 초로 환산하고,
 * 그마저 해석 불가면 null 로 떨궈 기본 백오프에 맡긴다.
 *
 * 재시도 대기는 실패해도 로그에 아무 흔적이 남지 않으므로(그저 빨리/오래 기다릴 뿐이다)
 * 순수 함수로 떼어 직접 잠근다 — {@link isNotionObjectNotFound} 와 같은 이유의 export.
 */
export function extractRetryAfter(error: unknown): number | null {
  if (typeof error !== "object" || error === null || !("headers" in error)) return null;
  const raw = readHeader((error as { headers?: unknown }).headers, "retry-after");
  if (!raw) return null;

  const seconds = Number(raw);
  let ms: number;
  if (Number.isFinite(seconds)) {
    ms = seconds * 1000;
  } else {
    const at = Date.parse(raw);
    ms = Number.isNaN(at) ? Number.NaN : at - Date.now();
  }

  if (!Number.isFinite(ms) || ms <= 0) return null;
  const cap =
    rateLimitReasonOf(error) === "public_api_space_request_rate_limit"
      ? MAX_SHARED_RETRY_AFTER_MS
      : MAX_RETRY_AFTER_MS;
  return Math.min(ms, cap);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseViewResponse(v: DataSourceViewObjectResponse): ViewConfig {
  const config: ViewConfig = {
    id: v.id as string,
    name: v.name,
    type: v.type,
    dataSourceId: v.data_source_id,
    filter: v.filter,
    sorts: v.sorts?.map((s) => {
      if ("property" in s) {
        return { property: s.property, direction: s.direction };
      }
      return { timestamp: s.timestamp, direction: s.direction };
    }),
    ...extractViewTypeConfig(v.configuration),
    ...(v.configuration
      ? { configuration: v.configuration as unknown as Record<string, unknown> }
      : {}),
    ...(v.quick_filters && Object.keys(v.quick_filters).length > 0
      ? { quickFilters: v.quick_filters as Record<string, unknown> }
      : {}),
  };
  return config;
}

type MutableViewConfig = {
  -readonly [K in keyof ViewConfig]: ViewConfig[K];
};

function extractViewTypeConfig(
  cfg: DataSourceViewObjectResponse["configuration"],
): Partial<MutableViewConfig> {
  if (!cfg) return {};

  const result: Partial<MutableViewConfig> = {};

  if ("properties" in cfg && cfg.properties) {
    result.properties = cfg.properties.map((p) => ({
      propertyId: p.property_id,
      propertyName: p.property_name,
      visible: p.visible,
      width: p.width,
      wrap: p.wrap,
    }));
  }

  if ("group_by" in cfg && cfg.group_by) {
    const gb = cfg.group_by;
    result.groupBy = {
      type: gb.type,
      propertyId: gb.property_id,
      propertyName: "property_name" in gb ? (gb.property_name as string) : undefined,
      sort:
        "sort" in gb && gb.sort
          ? ((gb.sort as { type: string }).type as "manual" | "ascending" | "descending")
          : undefined,
      hideEmptyGroups: "hide_empty_groups" in gb ? (gb.hide_empty_groups as boolean) : undefined,
    };
  }

  if ("cover" in cfg && cfg.cover) {
    result.cover = {
      type: cfg.cover.type,
      propertyId: cfg.cover.property_id,
    };
  }

  if ("cover_size" in cfg) result.coverSize = cfg.cover_size;
  if ("cover_aspect" in cfg) result.coverAspect = cfg.cover_aspect;

  if ("date_property_id" in cfg) {
    result.datePropertyId = cfg.date_property_id;
    result.datePropertyName = cfg.date_property_name;
  }

  if ("view_range" in cfg) result.viewRange = cfg.view_range;

  return result;
}
