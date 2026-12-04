import { z } from "zod";
import { isTimeZone } from "../utils/zoned-time.js";
import { BLOCK_CHILDREN_MAX } from "../constants/notion-limits.js";
import { DEFAULT_DOWNLOAD_TIMEOUT_MS } from "../utils/download-fetch.js";
import { DEFAULT_ITEM_TIMEOUT_MS } from "../utils/deadline.js";
import { NOTIFICATION_MODES, type NotificationMode } from "../notion/sdk-client.js";
import { CONFLICT_STRATEGIES } from "./sync.js";
import {
  MARKDOWN_VERSIONS,
  NOTION_PLANS,
  type MarkdownVersion,
  type NotionPlan,
} from "../constants/notion-api.js";

/** Notion 내부 통합 토큰의 머리 — 설정 검증과 CLI 의 입력 검사가 함께 읽는다. */
export const NOTION_TOKEN_PREFIX = "ntn_";

/** DB 의 제목 속성 이름 기본값 — Notion 이 새 DB 에 붙이는 이름. */
export const DEFAULT_TITLE_PROPERTY = "Name";

/** 행을 다른 DB 로 옮길 때 대상 DB 에 없는 속성 — Notion `pages.move` 의 `missing_properties`(SDK 5.34). */
export const ROW_MOVE_COLUMNS = ["add", "omit"] as const;
export type RowMoveColumns = (typeof ROW_MOVE_COLUMNS)[number];

const DatabaseSyncSchema = z.object({
  databaseId: z.string(),
  localFolder: z.string(),
  pullFilter: z.unknown().optional(),
});

export type DatabaseSyncConfig = z.infer<typeof DatabaseSyncSchema>;

/**
 * 설정 기본값 한 벌 — 아래 스키마의 `.default()` 와 {@link DEFAULT_CONFIG} 가 함께 읽는다.
 * 예전에는 두 곳에 손으로 맞춰 적혀 있었다. 타입은 파일 끝의 `DEFAULT_CONFIG: Config` 가 검사한다.
 */
const DEFAULTS = {
  version: 1 as const,
  notion: {
    token: "",
    rootPageId: "",
    parentMode: "page" as const,
    databases: [] as DatabaseSyncConfig[],
  },
  sync: {
    direction: "both" as const,
    conflictStrategy: "manual" as const,
    autoSync: false,
    autoSyncInterval: 300,
    fullReconcileInterval: 3600,
    deleteSync: false,
    renameOnTitleChange: false,
    syncFiles: true,
    createDatabases: true,
    notifications: "silent" as NotificationMode,
    /** 메타 DB(ADR-061) — 로컬에만 있는 표기를 Notion 에 두어 다른 볼트도 같은 꼴로 받는다. */
    metaStore: true,
    /**
     * 행을 다른 DB 로 옮길 때 대상 DB 에 없는 속성(Notion `missing_properties`, Q6). add — 대상 DB 에 열을 더해 값을
     * 지킨다(Notion 기본). omit — 열을 더하지 않는다(값은 Notion 이 숨겨 두고 원래 DB 로 되돌리면 다시 보인다).
     */
    rowMoveColumns: "add" as RowMoveColumns,
  },
  paths: {
    include: ["**/*"],
    exclude: [] as string[],
    excludeObsidianOnly: true,
    attachments: "attachments",
  },
  conversion: {
    preferMarkdownApi: true,
    markdownVersion: "v2" as MarkdownVersion,
    imageDownload: "immediate" as const,
  },
  advanced: {
    concurrency: 3,
    timeoutMs: 30000,
    pageSize: BLOCK_CHILDREN_MAX,
    batchSize: BLOCK_CHILDREN_MAX,
    notionPlan: "standard" as NotionPlan,
    minRequestIntervalMs: 50,
    maxRetries: 5,
    retryBaseDelayMs: 1000,
    retryBackoffFactor: 2,
    retryWaitMs: 2000,
    mediaConcurrency: 3,
    mediaMaxRetries: 3,
    mediaRetryBaseMs: 1000,
    fileConcurrency: 2,
    maxFileSizeBytes: 100 * 1024 * 1024,
    mediaDownloadTimeoutMs: DEFAULT_DOWNLOAD_TIMEOUT_MS,
    itemTimeoutMs: DEFAULT_ITEM_TIMEOUT_MS,
    markdownCompletionMaxBlocks: 3000,
  },
};
const D = DEFAULTS;

/**
 * 예전 스키마에 있었지만 아무것도 바꾸지 않던 설정 — 이제 스키마에 없어 읽을 때 버린다(`init` 이 기본값을 적어 둔 파일이
 * 많아 그대로 읽힌다). 무엇을 바꾸려고 적은 값이면 바뀐 적이 없다는 것을 알린다.
 */
const RETIRED_SETTINGS: readonly {
  readonly path: readonly [string, string];
  /** 바꾸려고 적은 값인가 — 기본값을 그대로 적은 것은 알리지 않는다. */
  readonly meant: (value: unknown) => boolean;
  readonly note: string;
}[] = [
  {
    path: ["notion", "workspaceId"],
    meant: (value) => value !== undefined,
    note: "어디에도 쓰이지 않았습니다 — 워크스페이스는 토큰이 정합니다",
  },
  {
    path: ["conversion", "preserveMarkers"],
    meant: (value) => value === false,
    note: "꺼도 바뀐 것이 없었습니다 — Notion 이 받지 못하는 기능은 늘 보존 마커로 남깁니다",
  },
  {
    // 0.23 부터 요청 속도는 요금제의 60초 창 예산이 정한다. init 이 예전 기본값(350)을 적어 둔 파일이 많다.
    path: ["advanced", "rateLimitIntervalMs"],
    meant: (value) => value !== undefined && value !== 350,
    note: "이제 쓰이지 않습니다 — 요청 속도는 advanced.notionPlan(요금제의 60초 창 예산)과 advanced.minRequestIntervalMs 가 정합니다",
  },
  {
    path: ["conversion", "frontmatterMapping"],
    meant: (value) => value === false,
    note: "꺼도 바뀐 것이 없었습니다 — frontmatter 는 늘 Notion 속성으로 주고받습니다",
  },
];

/** `notion.databases` 의 줄마다 있던, 아무것도 바꾸지 않던 설정 — 줄은 엔진이 제 손으로 읽지 않았다. */
const RETIRED_DATABASE_SETTINGS: readonly {
  readonly key: string;
  readonly meant: (value: unknown) => boolean;
  readonly note: string;
}[] = [
  {
    key: "propertyMapping",
    meant: (value) => value !== undefined,
    note: "어디에도 쓰이지 않았습니다 — 속성은 frontmatter 의 이름 그대로 Notion 속성과 짝짓습니다",
  },
  {
    key: "titleProperty",
    meant: (value) => value !== undefined && value !== DEFAULT_TITLE_PROPERTY,
    note: "어디에도 쓰이지 않았습니다 — 제목 속성은 Notion DB 의 title 속성을 읽어 찾습니다",
  },
];

/** 설정 파일에 적힌, 이제 없는 설정 가운데 무엇을 바꾸려고 적은 것 — 「키: 까닭」. */
export function retiredSettings(raw: unknown): string[] {
  const root = raw as Record<string, unknown> | null;
  const lines = RETIRED_SETTINGS.flatMap(({ path: [section, key], meant, note }) => {
    const group = root?.[section];
    const value =
      group && typeof group === "object" ? (group as Record<string, unknown>)[key] : undefined;
    return meant(value) ? [`${section}.${key}: ${note}`] : [];
  });
  const notion = root?.notion as Record<string, unknown> | undefined;
  const databases = Array.isArray(notion?.databases) ? (notion.databases as unknown[]) : [];
  databases.forEach((database, index) => {
    if (!database || typeof database !== "object") return;
    for (const { key, meant, note } of RETIRED_DATABASE_SETTINGS) {
      if (meant((database as Record<string, unknown>)[key])) {
        lines.push(`notion.databases[${index}].${key}: ${note}`);
      }
    }
  });
  return lines;
}

export const ConfigSchema = z.object({
  version: z.literal(1),
  notion: z.object({
    token: z.string().startsWith(NOTION_TOKEN_PREFIX),
    rootPageId: z.string(),
    parentMode: z.enum(["page", "database"]).default(D.notion.parentMode),
    databaseId: z.string().optional(),
    databases: z.array(DatabaseSyncSchema).default(() => []),
  }),
  sync: z.object({
    direction: z.enum(["push", "pull", "both"]).default(D.sync.direction),
    conflictStrategy: z.enum(CONFLICT_STRATEGIES).default(D.sync.conflictStrategy),
    autoSync: z.boolean().default(D.sync.autoSync),
    autoSyncInterval: z.number().min(30).max(3600).default(D.sync.autoSyncInterval),
    // 전체 대조 주기(초) — 그 사이의 pull 은 바뀐 페이지 · 행 · DB 만 받는다. 원격 삭제는 전체 대조가
    // 반영한다. 0 이면 pull 마다 전체 대조(ADR-027). 최대 7일.
    fullReconcileInterval: z
      .number()
      .int()
      .min(0)
      .max(604800)
      .default(D.sync.fullReconcileInterval),
    deleteSync: z.boolean().default(D.sync.deleteSync),
    // Notion 에서 바꾼 제목으로 노트 이름을 바꾼다 — 끄면 이름은 두고 새 제목을 frontmatter `title` 에 적는다.
    renameOnTitleChange: z.boolean().default(D.sync.renameOnTitleChange),
    syncFiles: z.boolean().default(D.sync.syncFiles),
    // 사이드카가 있는 새 DB 폴더를 push 가 Notion DB 로 만든다(ADR-036). 끄면 폴더 · 페이지로 올린다.
    createDatabases: z.boolean().default(D.sync.createDatabases),
    // 동기화가 만들고 고친 페이지가 알림을 보내나. silent 면 페이지 수정 · @멘션 · 사람 속성 알림을 보내지
    // 않는다 — 볼트를 새 워크스페이스로 올리면 사람 속성이 있는 행마다 그 사람에게 알림이 갔다.
    notifications: z.enum(NOTIFICATION_MODES).default(D.sync.notifications),
    metaStore: z.boolean().default(D.sync.metaStore),
    rowMoveColumns: z.enum(ROW_MOVE_COLUMNS).default(D.sync.rowMoveColumns),
  }),
  paths: z.object({
    include: z.array(z.string()).default(() => [...D.paths.include]),
    exclude: z.array(z.string()).default(() => [...D.paths.exclude]),
    // Canvas · Excalidraw · 템플릿 폴더를 동기화하지 않는다(`OBSIDIAN_ONLY_PATTERNS`, D10). 끄면 다른 파일처럼 올린다.
    excludeObsidianOnly: z.boolean().default(D.paths.excludeObsidianOnly),
    attachments: z.string().default(D.paths.attachments),
  }),
  conversion: z.object({
    preferMarkdownApi: z.boolean().default(D.conversion.preferMarkdownApi),
    // Markdown API 의 판(ADR-059). v1 은 퇴역 중이다 — v2 는 API 경계에서 v1 으로 옮겨 같은 변환을 탄다.
    markdownVersion: z.enum(MARKDOWN_VERSIONS).default(D.conversion.markdownVersion),
    imageDownload: z.enum(["immediate", "lazy", "skip"]).default(D.conversion.imageDownload),
    // 행 속성의 날짜시각을 적고 보낼 시간대(IANA 이름, 예: "Asia/Seoul"). 없으면 이 컴퓨터의 시간대.
    // Obsidian 날짜시각 속성에는 시간대가 없다 — pull 은 이 시간대의 시각으로 적고 push 는 이 시간대의
    // 오프셋을 붙여 보낸다(F-08).
    timeZone: z
      .string()
      .refine(isTimeZone, {
        message: "알 수 없는 시간대 이름 — IANA 이름(예: Asia/Seoul)을 쓰세요",
      })
      .optional(),
  }),
  advanced: z.object({
    // Notion API 클라이언트 동시성/타임아웃
    concurrency: z.number().min(1).max(10).default(D.advanced.concurrency),
    timeoutMs: z.number().min(5000).max(60000).default(D.advanced.timeoutMs),
    // 페이지네이션/블록 배치 (Notion API children append 상한 = 100)
    pageSize: z.number().min(1).max(BLOCK_CHILDREN_MAX).default(D.advanced.pageSize),
    batchSize: z.number().min(1).max(BLOCK_CHILDREN_MAX).default(D.advanced.batchSize),
    // 요청 한도 — 워크스페이스 요금제의 60초 창 예산(constants/notion-api.ts). Business · Enterprise 는 "business"
    notionPlan: z.enum(NOTION_PLANS).default(D.advanced.notionPlan),
    // 요청 사이 최소 간격(ms) — 창 예산 안에서도 한꺼번에 쏟지 않게
    minRequestIntervalMs: z.number().min(0).max(5000).default(D.advanced.minRequestIntervalMs),
    // API 재시도 (지수 백오프: retryBaseDelayMs * retryBackoffFactor^attempt)
    maxRetries: z.number().min(0).max(10).default(D.advanced.maxRetries),
    retryBaseDelayMs: z.number().min(100).max(10000).default(D.advanced.retryBaseDelayMs),
    retryBackoffFactor: z.number().min(1).max(10).default(D.advanced.retryBackoffFactor),
    // 오케스트레이터 단계 간 재시도 대기 (ms)
    retryWaitMs: z.number().min(0).max(30000).default(D.advanced.retryWaitMs),
    // 미디어(이미지/파일) 다운로드 동시성/재시도
    mediaConcurrency: z.number().min(1).max(10).default(D.advanced.mediaConcurrency),
    mediaMaxRetries: z.number().min(0).max(10).default(D.advanced.mediaMaxRetries),
    mediaRetryBaseMs: z.number().min(100).max(10000).default(D.advanced.mediaRetryBaseMs),
    // 비마크다운 파일(첨부) 업로드/다운로드 동시성
    fileConcurrency: z.number().min(1).max(10).default(D.advanced.fileConcurrency),
    // 다운로드 파일 크기 상한 (bytes, 기본 100MB)
    maxFileSizeBytes: z.number().min(1024).default(D.advanced.maxFileSizeBytes),
    // 미디어·첨부 다운로드 1회 시도의 시간 상한 (ms, 기본 300초). 0 = 상한 없음(권장하지 않음)
    mediaDownloadTimeoutMs: z
      .number()
      .min(0)
      .max(1_800_000)
      .default(D.advanced.mediaDownloadTimeoutMs),
    // 페이지 1건 처리의 시간 상한 (ms, 기본 30분). 한 건이 동기화 전체를 멈춰 세우지 못하게 한다. 0 = 상한 없음
    itemTimeoutMs: z.number().min(0).max(7_200_000).default(D.advanced.itemTimeoutMs),
    // Markdown API 가 잘라 보낸 블록(S-06)을 다시 받는 수의 상한. 기본값은 기본 요청 간격으로 다 받아도
    // 기본 itemTimeoutMs 안에서 끝나게 잡았다. 넘으면 페이지는 블록 API 로 받는다
    markdownCompletionMaxBlocks: z
      .number()
      .int()
      .min(0)
      .max(100_000)
      .default(D.advanced.markdownCompletionMaxBlocks),
  }),
});

export type Config = z.infer<typeof ConfigSchema>;

export const DEFAULT_CONFIG: Config = DEFAULTS;
