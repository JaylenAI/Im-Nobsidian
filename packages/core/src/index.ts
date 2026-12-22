// Types
export type {
  Config,
  SyncRecord,
  LocalChange,
  RemoteChange,
  RemoteObservation,
  Conflict,
  BaseSyncOptions,
  PushOptions,
  StatusOptions,
  PullOptions,
  SyncOptions,
  PushResult,
  OverLimitSkip,
  ReadOnlySkip,
  PullResult,
  SchemaFollowed,
  PropertyRename,
  SchemaEdit,
  ViewEdit,
  PlacementChange,
  DatabaseMove,
  RemoteMove,
  RemoteMoveSkip,
  SyncResult,
  StatusResult,
  RemoteScanInfo,
  FullScanReason,
  FolderMoveChange,
  ChangeDiff,
  FailedOperation,
  SyncDirection,
  FileType,
  SyncStatus,
  OperationType,
  ConflictStrategy,
  ProgressCallback,
  ProgressItem,
  ConversionPath,
  Processor,
  ProcessorInput,
  ProcessorOutput,
  ProcessorMetadata,
  ConversionContext,
  ConversionResult,
  DeferredCode,
  BookmarkTarget,
  PreserveMarker,
  ImageReference,
  WikilinkEntry,
} from "./types/index.js";

export {
  ConfigSchema,
  DEFAULT_CONFIG,
  DEFAULT_TITLE_PROPERTY,
  NOTION_TOKEN_PREFIX,
} from "./types/config.js";
export { CONFLICT_STRATEGIES } from "./types/sync.js";
export type { DatabaseSyncConfig } from "./types/config.js";
export type {
  ViewType,
  ViewConfig,
  ViewPropertyConfig,
  CoverConfig,
  GroupByConfig,
  DatabaseViewsConfig,
  PageCover,
  PageIcon,
  BasePropertySchema,
  BasePropertyOption,
  BaseStatusGroup,
} from "./types/view.js";

// Config
export { ConfigManager } from "./config/index.js";

// State
export {
  StateDB,
  StateDbUnavailableError,
  SavedStateDbError,
  SAVED_STATE_TABLES_QUERY,
  NoteLinkIndex,
  WIKILINK_LOOKUPS,
  wikilinkLookupsIn,
  StateLock,
  StateDbLockedError,
  stateDbLockPath,
  PendingWalError,
  assertNoPendingWal,
  pendingWalBytes,
  stateDbWalPath,
  STATE_DB_MIGRATIONS,
} from "./state/index.js";
export type {
  IStateDB,
  StateDbTool,
  StateLockClaim,
  StateLockOwner,
  StateDbMigration,
  WikilinkLookup,
} from "./state/index.js";
export type {
  UpsertSyncRecord,
  FileRegistryEntry,
  RegisterFileInput,
  PendingOperation,
  RecordPendingInput,
} from "./state/index.js";

// Notion
export {
  NotionClient,
  NotionBlockBuilder,
  PropertyMapper,
  checkNotionAccess,
} from "./notion/index.js";
export type {
  NotionAccessCheck,
  NotionClientOptions,
  NotionBlock,
  NotionRichText,
  RichTextItem as NotionRichTextItem,
  RichTextSegment,
} from "./notion/index.js";

// Sync
export {
  SyncOrchestrator,
  ChangeDetector,
  NodeVaultFS,
  ImageHandler,
  FileHandler,
  DatabaseSyncer,
  SyncBusyError,
  operationLabel,
} from "./sync/index.js";
export type {
  VaultFS,
  FileInfo,
  LocalMoveAdoption,
  LocalScan,
  LocalScanOptions,
  RenameHints,
  RenameKind,
  FileStatInfo,
  NonMdFileInfo,
  ImageDownloadResult,
  PathFilterConfig,
  FileUploadResult,
  FileDownloadResult,
  DatabaseSyncResult,
  FolderDatabaseReport,
  InferredProperty,
  PlannedRow,
  RowProgress,
  GatedOperation,
} from "./sync/index.js";

// Converter
export {
  ConversionPipeline,
  FrontmatterExtractor,
  WikilinkResolver,
  CalloutTransformer,
  InlineDBParser,
  MathNormalizer,
  EmbedResolver,
  PreserveMarkerCollector,
  MentionToWikilink,
  CalloutRestorer,
  ColorAnnotator,
  FrontmatterGenerator,
  PreserveMarkerInjector,
  LocalImageRestorer,
  UnsupportedBlockStripper,
  BlankLineCollapser,
  PropertiesTableInjector,
  PropertiesTableRestorer,
  InlineAnnotationPreserver,
} from "./converter/index.js";

// Conflict
export {
  threeWayMerge,
  ConflictResolver,
  applicableChoices,
  choiceForStrategy,
  isRemoteDeletion,
} from "./conflict/index.js";
export type {
  MergeResult,
  MergeConflictRegion,
  ResolutionChoice,
  ResolutionResult,
} from "./conflict/index.js";

// Structure
export { TreeMapper } from "./structure/index.js";
export type {
  NotionPageNode,
  MappingType,
  MappingResult,
  FileSystemEntry,
  PageCreationPlan,
} from "./structure/index.js";

// Watcher
export { FileWatcher, WatchSyncService, DEFAULT_WATCH_DEBOUNCE_MS } from "./watcher/index.js";
export type { WatchSyncOptions, WatchSyncScope } from "./watcher/index.js";

// View
export {
  ViewDataProvider,
  EntryEditor,
  BaseFileGenerator,
  basesViewTypeOf,
  basesViewMappingOf,
  NOTION_TO_BASES_VIEW,
  translateNotionFilter,
  resolvePropertyName,
  SidecarGenerator,
  sortEntries,
  groupEntries,
  extractCalendarEntries,
  filterByMonth,
  getVisibleProperties,
  filterEntries,
  getNotionColor,
  getNotionBgColor,
  generateColorCSS,
  NOTION_COLOR_NAMES,
} from "./view/index.js";
export type {
  DBEntry,
  PropertyValue,
  GroupedEntries,
  CalendarEntry,
  NotionColor,
  ViewRenderData,
  PropertySchema,
  PropertyOption,
  FilterCondition,
  BaseFileOptions,
  BasesViewType,
  BasesViewMapping,
  BasesFilterNode,
  TranslationResult,
  NotionSidecar,
  SidecarProperty,
  SidecarView,
  DegradeNote,
} from "./view/index.js";

// Audit — 충실도 측정 인프라(회귀 상시 잠금) + DB/페이지 완결성 게이트 + 렌더 감사
export {
  classifyBodyFidelity,
  summarizeFidelity,
  verifyDatabaseCompleteness,
  verifyPageCompleteness,
  findNestedFolderPages,
  lintRenderedMarkdown,
  RENDER_LINE_RULES,
  SEPARATOR_BODY,
  judgeVaults,
  VAULT_API_LIMITS,
} from "./audit/index.js";
export type {
  FidelityDefect,
  FidelityDefectForm,
  FidelityClassification,
  FidelityContext,
  FidelitySummary,
  CompletenessRemoteSource,
  CompletenessLocalSource,
  CompletenessOptions,
  CompletenessFailure,
  CompletenessReport,
  DatabaseCompleteness,
  PageCompletenessRemoteSource,
  PageCompletenessReport,
  VaultCompletenessReport,
  NestedFolderPage,
  NestedFolderRecord,
  RenderFinding,
  RenderLineRule,
  VaultApiLimit,
  VaultJudgement,
} from "./audit/index.js";

// Utils
export { computeHash, computeBufferHash } from "./utils/hash.js";
export {
  generateId,
  normalizeNotionId,
  notionIdsEqual,
  compactNotionId,
  notionPageUrl,
  shortNotionId,
  notionIdFromInput,
} from "./utils/id.js";
export { sanitizeFileName } from "./utils/sanitize.js";
export { isMarkdownPath, noteNameFromPath, stripMarkdownExtension } from "./utils/markdown-path.js";
export { systemTimeZone } from "./utils/zoned-time.js";
export { matchesPathScope, inAnyPathScope } from "./utils/path-scope.js";
export { PathFilter, parseIgnorePatterns, toVaultPath } from "./utils/path-filter.js";
export {
  OBSIDIAN_ONLY_PATTERNS,
  TEMPLATE_FOLDER_SETTINGS,
  obsidianOnlyExcludes,
  templateFolders,
} from "./utils/obsidian-only.js";
export { lineDiff, formatUnifiedDiff, DIFF_SIGN } from "./utils/line-diff.js";
export type { DiffLine, DiffHunk, LineDiffOptions } from "./utils/line-diff.js";
export { setLogger, getLogger } from "./utils/logger.js";
export { LookbehindRegExp, charBefore, notAfter } from "./utils/lookbehind.js";
export type { Lookbehind } from "./utils/lookbehind.js";
export type { Logger } from "./utils/logger.js";

// 볼트 하나에 연결 여럿(ADR-038)
export { FilteredVaultFS } from "./sync/filtered-vault-fs.js";
export { UnlinkedVaultError } from "./sync/lost-state-guard.js";
export type { OutsideVault } from "./sync/link-updater.js";
export type { UserBaseFilterFix } from "./sync/db-folder-moves.js";
export {
  ScopedVaultFS,
  ConnectionBoundaryError,
  ConnectionScopeError,
  connectionFolderOf,
  configDirFrom,
  normalizeVaultPath,
} from "./sync/connection-folders.js";
export { findConnectionFolders } from "./sync/node-connection-folders.js";

// Factory
export { createDefaultPipeline } from "./converter/pipeline-factory.js";

// Constants — 경로 단일 진실원(SSOT).
export {
  INTERNAL_DIR,
  CONFIG_FILE,
  STATE_DB_FILE,
  DB_VIEWS_FILE,
  IGNORE_FILE,
  SIDECAR_SUFFIX,
  GITIGNORE_ENTRY,
  DB_VIEWS_PATH,
  STATE_DB_PATH,
  INTERNAL_DIR_GLOB,
  OBSIDIAN_CONFIG_DIR,
  isInternalPath,
} from "./constants/paths.js";

// 마커 포맷 세부는 core 내부 전용이지만, 브랜드 토큰만은 플러그인 미리보기 렌더링 등
// 패키지 외부 소비자도 마커를 식별해야 하므로 단일 진실원으로 공개한다.
export { MARKER_BRAND } from "./constants/markers.js";
/** 이 엔진이 말하는 Notion API 의 판 — 라이브 회귀 스크립트가 같은 판으로 견준다. */
export { NOTION_API_VERSION } from "./constants/notion-api.js";

// 디자인 마커 읽기(U-01) — 플러그인 렌더러가 마커가 칠하는 것을 읽는다. 마커 모양은 core 의 것이다.
export { readDesignLine, hasDesignMarker, parseDesignColor } from "./converter/design-markers.js";
// 제목 아래로 내린 블록 색 마커 — 플러그인이 그 마커 줄의 색을 앞 제목에 칠한다.
export {
  isHeadingLine,
  isHeadingMarkerLine,
  sectionLinesWithHeadingMarkers,
} from "./converter/heading-markers.js";
// 컬럼 경계 읽기(#74) — 플러그인이 펼친 Notion 컬럼의 열 경계를 칠한다.
export { readColumnLayout, columnLabel, hasColumnLayout } from "./converter/column-layout.js";
export type { ColumnPlace } from "./converter/column-layout.js";
export type {
  CalloutDesign,
  DesignColor,
  DesignLine,
  DesignSegment,
  InlineStyle,
  LineRange,
  StyledRange,
  TableLineDesign,
} from "./converter/design-markers.js";
