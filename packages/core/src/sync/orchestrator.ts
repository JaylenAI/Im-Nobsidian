import { parseTrashedKept, TRASHED_KEPT_META_KEY } from "./deletion-sweep.js";
import type {
  PushOptions,
  PushResult,
  PullOptions,
  StatusOptions,
  PullResult,
  SyncOptions,
  SyncResult,
  StatusResult,
  LocalChange,
  RemoteChange,
  Conflict,
  ConflictStrategy,
  FailedOperation,
  ChangeDiff,
  ProgressCallback,
  ProgressItem,
  RemoteMove,
  RemoteMoveSkip,
} from "../types/sync.js";
import type { Config } from "../types/config.js";
import type { IStateDB } from "../state/state-db-interface.js";
import type { NotionClient } from "../notion/client.js";
import { checkNotionAccess, type NotionAccessCheck } from "../notion/access-check.js";
import { ChangeDetector } from "./change-detector.js";
import { createDefaultPipeline } from "../converter/pipeline-factory.js";
import { ImageHandler } from "./image-handler.js";
import { FileHandler, type NotePageWrites } from "./file-handler.js";
import { rootFilesPageOf } from "./folder-files.js";
import { isFolderRecord } from "./folder-container.js";
import { DatabaseSyncer, type RowProgress } from "./database-syncer.js";
import { verifyDatabaseCompleteness, verifyPageCompleteness } from "../audit/completeness.js";
import { findNestedFolderPages } from "../audit/nested-folder-pages.js";
import type { VaultCompletenessReport } from "../audit/completeness.js";
import { ConflictResolver, choiceForStrategy } from "../conflict/resolver.js";
import type { ResolutionChoice, ResolutionResult } from "../conflict/resolver.js";
import {
  PropertyMapper,
  peopleResolverOf,
  type WikilinkResolver,
} from "../notion/property-mapper.js";
import { getLogger } from "../utils/logger.js";
import { inAnyPathScope } from "../utils/path-scope.js";
import { runPool, type AbortLike } from "../utils/pool.js";
import { computeHash } from "../utils/hash.js";
import { withDeadline } from "../utils/deadline.js";
import { compactNotionId, normalizeNotionId, notionIdsEqual } from "../utils/id.js";
import { wikilinkTitleFromPath } from "../utils/wikilink-title.js";
import type { VaultFS } from "./vault-fs.js";
import { ConnectionBoundaryError, ConnectionScopeError } from "./connection-folders.js";
import { nextPullWatermark } from "./pull-watermark.js";
import {
  DatabasePullLedger,
  LAST_FULL_PULL_META_KEY,
  LAST_PULL_META_KEY,
  parsePendingDatabases,
  PENDING_DATABASES_META_KEY,
  remoteScanInfo,
} from "./remote-scan.js";
import { OperationAbortedError, throwIfAborted } from "../utils/abort.js";
import { VaultSchemaRenames } from "./schema-push.js";
import { SidecarSchemaEdits } from "./sidecar-schema-edit.js";
import { BaseViewEdits, plannedViewEdits } from "./base-view-push.js";
import { RowSchemaCache } from "./row-schema-cache.js";
import { OperationGate } from "./operation-gate.js";
import { RunObservation } from "./run-observation.js";
import {
  InterruptedSyncRecovery,
  PULL_IN_PROGRESS_META_KEY,
  PUSH_IN_PROGRESS_META_KEY,
} from "./interrupted-sync.js";
import { assertVaultLinked } from "./lost-state-guard.js";
import { isDatabaseMode } from "./parent-mode.js";
import { DatabaseDiscovery } from "./database-discovery.js";
import { FolderPlacement } from "./folder-placement.js";
import { LocalPlanner, type LocalPlan, type PendingFolderMove } from "./local-planner.js";
import { DatabaseMover, mergeDatabaseMoves } from "./database-moves.js";
import { RemoteMoveFollower, type RemoteMoveResult } from "./remote-moves.js";
import { RemoteRenameFollower, type RemoteRenameResult } from "./remote-renames.js";
import { LinkUpdater, type OutsideVault } from "./link-updater.js";
import { readBlockAnchors } from "./block-anchors.js";
import { ChangeInspector } from "./change-inspector.js";
import { ConflictWorkflow } from "./conflict-workflow.js";
import { PagePusher } from "./page-pusher.js";
import { PagePuller } from "./page-puller.js";
import type { PreserveMarker } from "../types/convert.js";
import { ownFileName } from "./note-title.js";
import { snapshotFrontmatter } from "../utils/frontmatter.js";
import { PulledLinks } from "./pulled-links.js";
import { VaultTitles } from "./vault-titles.js";
import { NotionMetaStore, type MetaPlace } from "./notion-meta-store.js";
import type { ChildTag } from "../converter/child-tags.js";
import type { SyncRecord } from "../types/sync.js";
import { freshPullForm } from "../converter/sent-form.js";
import { resolveNotionLinks } from "./notion-link-pass.js";
import { notesWithResolvableWikilinks } from "./push-link-pass.js";
import { LocalForms } from "./local-forms.js";
import { resolveNotionIdWikilinks } from "../converter/notion-id-links.js";
import { NoteLinks } from "./note-links.js";
import { orderByLinkTargets } from "./push-order.js";
import { PullPlanner } from "./pull-planner.js";
import { RemoteDetector, type RemoteDetection } from "./remote-detector.js";
import { rerenderTargets } from "./rerender-targets.js";
import { detectMissingLocalFiles, restoredWhenMissing } from "./missing-local-files.js";
import { RemoteDriftChecker } from "./remote-drift.js";
import { randomUUID } from "node:crypto";
import { DatabaseCreator } from "./database-creator.js";
import {
  loadPreparedDatabases,
  prepareFolderDatabase,
  type FolderDatabaseReport,
} from "./folder-database.js";
import { PageDecorations } from "./page-decorations.js";
import { DISCOVERED_DBS_META_KEY, parseDiscoveredDbs } from "./discovered-databases.js";
import {
  pendingUserBaseFilterFixes,
  resolveUserBaseFilterFixes,
  upgradeBaseFolderFilters,
  type UserBaseFilterFix,
} from "./db-folder-moves.js";
import type { GatedOperation } from "./operation-gate.js";
import { upgradeNfcPaths } from "./nfc-paths.js";
import { NoteRelocator } from "./note-relocation.js";
import {
  forgetRenameHint,
  isEmptyRenameHints,
  recordRenameHint,
  type RenameKind,
} from "./local-moves.js";

/** 마지막으로 push 나 pull 을 끝낸 시각을 두는 상태 메타 키. */
const LAST_SYNC_META_KEY = "last_sync_at";

export class SyncOrchestrator {
  private readonly fileHandler: FileHandler;
  private readonly databaseSyncer: DatabaseSyncer;
  /** DB 행 push 용 — DB 마다 스키마를 읽은 매퍼. 실행마다 비운다(S-01). */
  private readonly rowSchemas: RowSchemaCache;
  /** 볼트에서 바꾼 DB 속성 이름을 Notion 의 열 이름으로(ADR-045). */
  private readonly vaultRenames: VaultSchemaRenames;
  /** 볼트에서 고친 사이드카의 속성을 Notion DB 의 열로(ADR-045). */
  private readonly sidecarEdits: SidecarSchemaEdits;
  /** 볼트에서 고친 `.base` 의 보기를 Notion 보기로(ADR-046). */
  private readonly viewEdits: BaseViewEdits;
  // 이번 실행이 원격을 보는 기준(N-05) — push · pull · status 가 시작할 때 정한다
  // ({@link RunObservation.begin}). 원격 판정과 관측 기록이 같은 값을 쓴다.
  private readonly observation: RunObservation;

  // 볼트 폴더의 Notion 자리 — 새 노트 · 옮긴 노트의 부모, 폴더 페이지 마련, 둘 자리가 없는 것의
  // 거절(S-04 · S-11 · S-15).
  private readonly placement: FolderPlacement;
  private readonly databaseCreator: DatabaseCreator;

  // 이번 실행의 로컬 변경 — 옮긴 노트 · 폴더를 짝짓고 상태 DB 에 옮겨 적는다(S-11).
  private readonly planner: LocalPlanner;
  private readonly databaseMover: DatabaseMover;
  private readonly remoteMoves: RemoteMoveFollower;
  private readonly remoteRenames: RemoteRenameFollower;
  private readonly linkUpdater: LinkUpdater;

  // 원격에서 바뀐 것 — 전체 대조 · 증분 감지(ADR-027).
  private readonly detector: RemoteDetector;

  // 지난번에 본 뒤로 원격이 바뀌었나(N-05) — 덮어쓰기 · 지우기 전에, 변경을 보이기 전에 본다.
  private readonly drift: RemoteDriftChecker;

  // 페이지 모드의 DB 자동 발견 — 페이지 안의 DB 를 찾아 등록하고 받는다.
  private readonly discovery: DatabaseDiscovery;
  /** 메타 DB(ADR-061) — 로컬에만 있는 표기를 Notion 에 두어 다른 볼트도 같은 꼴로 받는다. */
  private readonly metaStore: NotionMetaStore;
  /** 메타 DB 에 적는 동안의 하위 페이지 — 부모 페이지 id(하이픈 없이) → 자식. 받는 볼트의 꼴을 셀 때 쓴다(P29). */
  private metaChildren: Map<string, ChildTag[]> | null = null;

  // 원격 페이지를 볼트에 받는다 — 새로 생긴 · 바뀐 · 지운 페이지, 충돌의 원격 렌더.
  private readonly puller: PagePuller;

  // pull 할 것을 세기만 한다(dry-run).
  private readonly pullPlanner: PullPlanner;

  // 로컬 변경을 Notion 에 올린다 — 새 노트 · 고친 노트 · 옮긴 노트와 폴더 · 지운 노트, 충돌 해소 결과.
  private readonly pusher: PagePusher;

  // 충돌 해소 — 목록 · 해소 · Notion 전파(I8 · N-06).
  private readonly conflictWorkflow: ConflictWorkflow;

  // 변경 하나를 들여다보고 되돌린다 — 두 글 견주기 · 로컬 변경 되돌리기.
  private readonly inspector: ChangeInspector;

  // 중단된 실행의 정리 · 앞선 생성이 남긴 고아 페이지의 입양(I12 · S-07).
  private readonly recovery: InterruptedSyncRecovery;

  // 작업은 한 번에 하나만 돈다(S-09) — 위의 실행별 상태를 두 실행이 함께 쓰지 않도록.
  private readonly gate = new OperationGate();

  /** 노트 링크가 가리키는 페이지 — push · pull · 링크 패스가 함께 쓴다. */
  private readonly noteLinks: NoteLinks;
  private readonly vaultTitles: VaultTitles;
  /** 링크 패스 뒤에 되살릴 원본 표기 — 받은 노트의 것. */
  private readonly localForms: LocalForms;

  constructor(
    private readonly config: Config,
    private readonly stateDb: IStateDB,
    private readonly notionClient: NotionClient,
    private readonly vaultFs: VaultFS,
    customFetch?: typeof globalThis.fetch,
    /** 볼트 전체 — 이 연결이 보지 않는 노트에서도 옮긴 노트로 가는 링크를 고친다(연결 폴더 · 경로 패턴). */
    outside?: OutsideVault,
  ) {
    this.observation = new RunObservation(stateDb, notionClient);
    this.recovery = new InterruptedSyncRecovery(stateDb, notionClient);
    this.detector = new RemoteDetector(config, stateDb, notionClient, this.observation);
    const changeDetector = new ChangeDetector(
      stateDb,
      (path) => vaultFs.excludesPath?.(path) ?? false,
    );
    const noteLinks = new NoteLinks(stateDb, outside?.folder);
    this.noteLinks = noteLinks;
    const pipeline = createDefaultPipeline({
      wikilinkResolver: (text, sourcePath) => noteLinks.resolve(text, sourcePath),
    });
    const imageHandler = new ImageHandler(
      vaultFs,
      config.paths.attachments,
      notionClient,
      customFetch,
      {
        concurrency: config.advanced.mediaConcurrency,
        maxRetries: config.advanced.mediaMaxRetries,
        retryBaseMs: config.advanced.mediaRetryBaseMs,
        maxFileSizeBytes: config.advanced.maxFileSizeBytes,
        downloadTimeoutMs: config.advanced.mediaDownloadTimeoutMs,
      },
      stateDb,
      outside?.folder,
    );
    this.fileHandler = new FileHandler(
      vaultFs,
      notionClient,
      stateDb,
      config.advanced.fileConcurrency,
      {
        fetch: customFetch,
        downloadTimeoutMs: config.advanced.mediaDownloadTimeoutMs,
        itemTimeoutMs: config.advanced.itemTimeoutMs,
        attachmentsFolder: config.paths.attachments,
        deleteSync: config.sync.deleteSync,
        rootPageId: rootFilesPageOf(config),
      },
    );
    const propertyMapper = PropertyMapper.fromConfig(config);
    this.databaseSyncer = new DatabaseSyncer(
      config,
      stateDb,
      notionClient,
      vaultFs,
      pipeline,
      imageHandler,
      () => this.observation.context,
      (pageId, rawMarkdown) => this.detector.noteBodyChildren(pageId, rawMarkdown),
      (folder, pageId, files, complete) =>
        this.puller.receiveFolderFiles(folder, pageId, files, complete),
    );
    this.discovery = new DatabaseDiscovery(
      config,
      stateDb,
      notionClient,
      vaultFs,
      this.databaseSyncer,
    );
    // M4: 후처리 패스(resolveNotionLinks)와 동일하게 파일 basename 으로 위키링크
    // 텍스트를 만든다. 원시 제목(.title)을 쓰면 슬래시·콜론 등 파일명 금지문자
    // 때문에 단일 패스 링크가 실제 파일을 못 가리키는 불일치가 생겼다.
    // M1: 동일 resolver 를 페이지 모드 변환 경로(notionClient.extractProperties)에도
    // 주입한다. 주입하지 않으면 페이지 모드 relation 이 raw UUID 로 남아 매 pull 마다
    // 후처리로만 해소되는 2-write churn 이 생긴다(DB 모드는 propertyMapper 가 처리).
    const wikilinkResolver: WikilinkResolver = {
      resolve: (title: string) => stateDb.resolveWikilink(title)?.notionPageId ?? null,
      resolveIn: (title, parentIds) =>
        stateDb.resolveWikilinkIn(title, parentIds)?.notionPageId ?? null,
      resolvePageId: (pageId: string) => {
        const entry = stateDb.resolvePageId(pageId);
        return entry ? wikilinkTitleFromPath(entry.obsidianPath) : null;
      },
    };
    propertyMapper.setWikilinkResolver(wikilinkResolver);
    this.notionClient.setWikilinkResolver(wikilinkResolver);
    this.rowSchemas = new RowSchemaCache(
      async (databaseId, dataSourceId) => {
        if (!dataSourceId) return notionClient.getDatabaseSchema(databaseId);
        const meta = await notionClient.getDatabaseMeta(databaseId);
        const own =
          meta.dataSources.length > 1
            ? meta.dataSources.find((ds) => notionIdsEqual(ds.id, dataSourceId))?.properties
            : undefined;
        return notionClient.getDatabaseSchema(
          databaseId,
          own ? { ...meta, properties: own } : meta,
        );
      },
      wikilinkResolver,
      () => PropertyMapper.fromConfig(config),
      async () => peopleResolverOf(await notionClient.listUsers()),
      async (databaseId) => {
        const sources = (await notionClient.getDatabaseMeta(databaseId)).dataSources;
        return sources.length > 1 ? sources[0]!.id : null;
      },
    );
    this.vaultRenames = new VaultSchemaRenames(stateDb, vaultFs, notionClient);
    this.sidecarEdits = new SidecarSchemaEdits(stateDb, vaultFs, notionClient);
    this.viewEdits = new BaseViewEdits(stateDb, vaultFs, notionClient);

    this.drift = new RemoteDriftChecker(
      config,
      stateDb,
      notionClient,
      this.databaseSyncer,
      this.rowSchemas,
      this.observation,
    );
    this.placement = new FolderPlacement(
      config,
      stateDb,
      notionClient,
      this.observation,
      this.drift,
      this.recovery,
    );
    this.databaseCreator = new DatabaseCreator(
      config,
      stateDb,
      notionClient,
      vaultFs,
      new PageDecorations(notionClient, imageHandler),
    );
    this.placement.useDatabaseCreator(this.databaseCreator);
    this.planner = new LocalPlanner(config, stateDb, vaultFs, changeDetector, this.placement);
    this.databaseMover = new DatabaseMover(stateDb, notionClient, {
      rootPageId: config.notion.rootPageId,
      ensureFolderPage: (folder) => this.placement.ensureFolderPage(folder),
      folderLookup: () => this.placement.folderLookup(),
      folderMoveRefusal: (folder, lookup) => this.placement.folderMoveRefusal(folder, lookup),
    });
    this.remoteMoves = new RemoteMoveFollower(config, stateDb, vaultFs, () =>
      this.placement.folderLookup(),
    );
    this.remoteRenames = new RemoteRenameFollower(
      stateDb,
      vaultFs,
      notionClient,
      async (pageId) =>
        this.detector.discoveredPage(pageId) ?? (await notionClient.getPage(pageId)),
      config.notion.databases ?? [],
    );
    this.linkUpdater = new LinkUpdater(stateDb, vaultFs, outside);
    this.metaStore = new NotionMetaStore(
      notionClient,
      stateDb,
      isDatabaseMode(config) ? undefined : config.notion.rootPageId,
      config.sync.metaStore,
      (note, path) => {
        const pageId = stateDb.getByPath(path)?.notionPageId;
        const children = pageId ? (this.metaChildren?.get(compactNotionId(pageId)) ?? []) : [];
        const fresh = freshPullForm(
          pipeline,
          note,
          { filePath: path, parentMode: config.notion.parentMode },
          children,
        );
        if (fresh === null) return true;
        // 다른 볼트도 링크 패스가 노트 링크를 푼다 — 풀면 같아지는 노트는 적지 않는다.
        const linked = resolveNotionIdWikilinks(
          fresh,
          (id) => stateDb.getByNotionId(normalizeNotionId(id))?.obsidianPath ?? null,
          (target) => noteLinks.linkTo(target, path),
        ).markdown;
        return linked !== note.replace(/\r\n/g, "\n");
      },
    );
    this.databaseSyncer.useMetaStore(this.metaStore);
    this.localForms = new LocalForms(pipeline);
    this.databaseSyncer.useLocalForms(this.localForms);
    const pulledLinks = new PulledLinks(stateDb, notionClient, noteLinks);
    this.databaseSyncer.usePulledLinks(pulledLinks);
    this.vaultTitles = new VaultTitles(stateDb, vaultFs);
    this.databaseSyncer.useVaultTitles(this.vaultTitles);
    this.puller = new PagePuller(
      config,
      stateDb,
      notionClient,
      vaultFs,
      pipeline,
      imageHandler,
      propertyMapper,
      this.databaseSyncer,
      this.observation,
      this.drift,
      this.placement,
      this.detector,
      this.discovery,
      this.fileHandler,
      pulledLinks,
      this.localForms,
      this.vaultTitles,
      this.metaStore,
    );
    this.pullPlanner = new PullPlanner(
      config,
      stateDb,
      vaultFs,
      this.databaseSyncer,
      this.drift,
      this.planner,
      this.puller,
      this.discovery,
      this.detector,
    );
    this.pusher = new PagePusher(
      config,
      stateDb,
      notionClient,
      vaultFs,
      pipeline,
      imageHandler,
      this.rowSchemas,
      this.observation,
      this.drift,
      this.placement,
      this.recovery,
      noteLinks,
    );
    this.conflictWorkflow = new ConflictWorkflow(
      config,
      stateDb,
      vaultFs,
      notionClient,
      changeDetector,
      new ConflictResolver(stateDb, vaultFs),
      this.observation,
      this.planner,
      this.puller,
      this.pusher,
    );
    this.inspector = new ChangeInspector(stateDb, vaultFs, notionClient, this.planner, this.puller);
  }

  /**
   * 보낸 노트를 메타 DB 에 적는다(ADR-061) — 보낸 그대로(`baseSnapshot`)와 보존 마커. 페이지와 DB 행. 실패해도 push 는 성공이다: Notion 의 글은 이미 갔고, 다른 볼트가 로컬 표기만 잃는다(로그).
   */
  private async recordMetaNotes(paths: ReadonlySet<string>): Promise<void> {
    this.metaChildren = childPagesByParent(this.stateDb.getAll());
    const notes: Array<{
      pageId: string;
      path: string;
      note: string;
      markers: PreserveMarker[];
      row: boolean;
      place: MetaPlace;
    }> = [];
    for (const path of paths) {
      const record = this.stateDb.getByPath(path);
      if (!record?.notionPageId || record.status !== "synced" || !record.baseSnapshot) continue;
      if (
        record.fileType !== "file" &&
        record.fileType !== "folder-note" &&
        record.fileType !== "db-row"
      ) {
        continue;
      }
      // 하위 페이지를 둔 노트 파일 — 폴더 노트(`X/X.md`)가 아니라 폴더 옆(`X.md` + `X/`)에 있다(P29).
      const beside =
        record.fileType === "file" &&
        (this.metaChildren.get(compactNotionId(record.notionPageId))?.length ?? 0) > 0;
      const file = ownFileName(snapshotFrontmatter(record.baseSnapshot) ?? {}, path);
      notes.push({
        pageId: record.notionPageId,
        path,
        row: record.fileType === "db-row",
        place: { ...(beside ? { layout: "beside" as const } : {}), ...(file ? { file } : {}) },
        note: record.baseSnapshot.toString("utf-8"),
        markers: this.stateDb.getPreserveMarkers(path),
      });
    }
    await this.metaStore.record(notes);
  }

  /** 도는 작업 — 없으면 null(S-09). 부른 쪽이 겹칠 요청을 미리 거를 때 쓴다. */
  get runningOperation(): GatedOperation | null {
    return this.gate.running;
  }

  async push(options?: PushOptions): Promise<PushResult> {
    return this.gate.run("push", () => this.executePush(options));
  }

  /**
   * 다른 연결 폴더 안의 노트를 추적하고 있으면 아무것도 하지 않고 멈춘다(ADR-038) — 그 노트들은 이 연결의
   * 목록에 없으므로, 그대로 돌리면 「볼트에서 지움」 으로 보고 Notion 페이지를 지우거나 되살리려 한다.
   */
  private assertConnectionScope(): void {
    const vaultFs = this.vaultFs;
    if (!vaultFs.ownsPath) return;
    const foreign = this.stateDb
      .getAll()
      .map((record) => record.obsidianPath)
      .filter((path) => !vaultFs.ownsPath!(path));
    if (foreign.length > 0) throw new ConnectionScopeError(foreign);
  }

  /**
   * 예전 CLI 가 적은 NFD 경로를 NFC 로 옮겨 적는다 — 한 번만(`upgradeNfcPaths`). dry-run · status 도 먼저 한다: 상태 기록의
   * 표기만 고치고 볼트 · Notion 은 그대로다. 안 고치면 그 노트를 지울 것 · 새로 만들 것으로 보인다.
   */
  private alignStatePaths(): void {
    const moved = upgradeNfcPaths(
      this.stateDb,
      new NoteRelocator(this.stateDb, this.vaultFs, this.config.notion.databases ?? []),
    );
    if (moved > 0) {
      getLogger().info(`[Im-Nobsidian] 상태 기록의 경로 ${moved}개를 NFC 표기로 옮겨 적음`);
    }
  }

  /**
   * 볼트의 첨부(노트가 아닌 파일)를 폴더 페이지에 올린다(`sync.syncFiles`). 올리지 못한 첨부는 `failed` 에 담는다. 올릴 노트가
   * 있든 없든 push 마다 부른다 — 바뀌지 않은 첨부는 파일 기록이 건너뛴다.
   */
  private async pushVaultFiles(failed: FailedOperation[]): Promise<number> {
    if (this.config.sync.syncFiles === false) return 0;
    try {
      const fileResults = await this.fileHandler.pushAllFiles(
        failed,
        this.placement,
        this.notePageWrites(),
      );
      if (fileResults.length > 0) {
        getLogger().info(`[Im-Nobsidian] ${fileResults.length}개 파일 업로드 완료`);
      }
      return fileResults.length;
    } catch (error) {
      getLogger().warn("[Im-Nobsidian] 파일 업로드 중 오류:", error);
      return 0;
    }
  }

  /**
   * 폴더 첨부를 노트의 페이지에 붙이거나 지울 때({@link NotePageWrites}) — 쓰기 전에 원격과 맞던 노트만 쓴 뒤의 원격을 본
   * 것으로 적는다. 받지 않은 Notion 편집이 걸린 노트를 적으면 다음 pull 이 그 편집을 받지 않는다. 읽지 못하면 적지 않는다 —
   * 다음 push 가 그 노트를 올리지 않고 pull 을 먼저 하라고 알릴 뿐이다.
   */
  private notePageWrites(): NotePageWrites {
    const inSync = new Map<string, string>();
    return {
      begin: async (pageId) => {
        const record = this.stateDb.getByNotionId(pageId);
        if (!record || isFolderRecord(record)) return;
        try {
          const page = await this.notionClient.getPage(pageId);
          if ((await this.drift.remoteDrift(record, page)) === "none")
            inSync.set(pageId, record.id);
        } catch (error) {
          getLogger().warn(
            `[Im-Nobsidian] 폴더 첨부를 붙일 노트의 원격을 읽지 못함 (${record.obsidianPath}): ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      end: async (pageId) => {
        const recordId = inSync.get(pageId);
        if (recordId === undefined) return;
        inSync.delete(pageId);
        try {
          const page = await this.notionClient.getPage(pageId);
          this.observation.record(recordId, page, await this.drift.remoteBodyFingerprintOf(pageId));
        } catch (error) {
          getLogger().warn(
            `[Im-Nobsidian] 폴더 첨부를 붙인 노트의 원격을 적지 못함 (${pageId}): ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
    };
  }

  /**
   * @param mergedByPull sync dry-run 만 — 앞선 pull dry-run 이 합칠 노트. 실제 sync 는 합친 뒤 원격을 본 것으로
   *   적어 push 가 올린다 — dry-run 은 받지 않아 원격이 바뀐 그대로라, 원격을 보고 거절하지 않는다.
   */
  /**
   * @param relinkedByPull 같은 sync 의 dry-run pull 이 받거나 다시 이을 것이 있다 — 실제 sync 는 받으며 먼저 잇고 올리므로
   *   상태 기록이 비었어도 막지 않는다({@link assertVaultLinked}).
   */
  private async executePush(
    options?: PushOptions,
    mergedByPull: ReadonlySet<string> = new Set(),
    relinkedByPull = false,
  ): Promise<PushResult> {
    const startTime = Date.now();
    this.assertConnectionScope();
    this.alignStatePaths();

    if (this.config.sync.direction === "pull") {
      return {
        created: 0,
        updated: 0,
        deleted: 0,
        moved: 0,
        failed: [],
        duration: Date.now() - startTime,
      };
    }

    this.observation.begin(startTime);
    // dry-run 은 상태를 바꾸지 않는다 — 끊긴 실행의 표시 · 폴더 레코드 · 끊긴 생성은 실제 push 가
    // 정리한다(N-03). 끊긴 생성을 되살려 입양할 노트도 dry-run 은 새로 만들 것으로 센다.
    if (!options?.dryRun) {
      this.recovery.cleanupInterruptedSync();
      this.placement.repairFolderRecords();
    }
    this.rowSchemas.clear();
    this.placement.resetUnpreparedFolders();
    this.databaseCreator.reset();
    this.pusher.takeReadOnlySkips(); // 지난 실행이 중간에 끝나 남긴 것은 버린다
    this.pusher.takeOverLimitSkips();
    this.pusher.takePlacementChanges();
    if (!options?.dryRun) await this.recovery.recoverInterruptedPushOps();

    // 옮긴 노트 · 폴더는 올리기 전에 상태 DB 에 옮겨 적는다(S-11). 판정은 옮겨 적은 뒤의 모습으로
    // 한다 — dry-run 은 옮겨 적지 않고 같은 모습을 겹쳐 본다.
    const plan = await this.planner.planLocalChanges(await this.vaultFs.listMarkdownFileStats());
    const view = this.planner.localView(plan);
    if (!options?.dryRun) await this.planner.adoptLocalMoves(plan);
    const changes = plan.scan.changes;

    const conflictPaths = new Set(this.stateDb.getByStatus("conflict").map((r) => r.obsidianPath));
    const eligible = options?.force ? changes : changes.filter((c) => !conflictPaths.has(c.path));

    const excludeSet = options?.excludePaths ? new Set(options.excludePaths) : null;
    const scoped = (
      options?.paths ? eligible.filter((c) => inAnyPathScope(c.path, options.paths)) : eligible
    ).filter((c) => !excludeSet || !excludeSet.has(c.path));
    // 상태 DB 를 잃었으면 올리기 전에 받아 다시 잇게 한다 — 그대로 올리면 모든 노트 · DB 를 또 만든다(P7). 확인하지 못한
    // 노트는 그것만 실패로 남긴다.
    const unverified = relinkedByPull
      ? new Map<string, string>()
      : await assertVaultLinked(
          this.config,
          this.stateDb,
          this.notionClient,
          this.vaultFs,
          scoped.filter((c) => c.type === "created").map((c) => c.path),
        );
    const filtered = scoped.filter((c) => !unverified.has(c.path));
    const unverifiedFailures: FailedOperation[] = [...unverified].map(([path, error]) => ({
      path,
      operation: "create",
      error,
    }));
    // 범위를 좁힌 push 는 그 범위 안의 폴더만 옮긴다. 노트의 부모는 폴더 레코드의 페이지라, 폴더
    // 페이지를 옮기기 전에도 노트는 맞는 자리로 간다.
    const folderMoves = this.planner
      .pendingFolderMoves(plan)
      .filter((move) => inAnyPathScope(move.to, options?.paths));

    // 고친 사이드카 — 노트가 아니라 변경 목록에 없다. 행보다 먼저 Notion 의 열을 바꾼다(ADR-045).
    const inScope = (path: string): boolean =>
      inAnyPathScope(path, options?.paths) && !excludeSet?.has(path);
    const sidecarPlan = await this.sidecarEdits.plan(inScope);
    const plannedEdits = sidecarPlan.planned.map((edit) => edit.edit);
    // 고친 `.base` 의 보기 — 사이드카처럼 노트가 아니다. 속성을 바꾼 뒤에 보기를 바꾼다(ADR-046).
    const viewPlan = await this.viewEdits.plan(inScope);
    const plannedViews = viewPlan.planned.flatMap(plannedViewEdits);

    // 이미 올린 노트가 든 채로 DB 로 준비한 폴더는 노트가 그대로여도 DB 를 만들고 행으로 옮긴다(ADR-047).
    const preparedDatabases = loadPreparedDatabases(this.stateDb).size > 0;
    // 노트 없이 옮긴 DB 폴더(빈 DB)와 앞서 반영하지 못한 DB 이동도 Notion 에 반영한다(ADR-047).
    // dry-run 은 이번 DB 폴더 이동을 적지 않았다 — 적어 둔 이동에 겹쳐 본다(같은 DB 는 하나로).
    const recordedLookup = this.placement.folderLookup();
    const databaseMoves = mergeDatabaseMoves(
      this.databaseMover.pending(),
      options?.dryRun
        ? plan.databaseFolderMoves.flatMap((move) => {
            const databaseId = recordedLookup.databaseAt(move.from);
            return databaseId ? [{ databaseId, from: move.from, to: move.to }] : [];
          })
        : [],
    ).filter((move) => inAnyPathScope(move.to, options?.paths));
    // dry-run 은 실제 push 가 거절할 DB 이동(DB 폴더 안으로)을 실패로 보인다.
    const refusedDatabaseMoves = options?.dryRun
      ? databaseMoves.flatMap((move) => {
          const error = this.placement.folderMoveRefusal(move.to, view.lookup);
          return error ? [{ path: move.to, operation: "move" as const, error }] : [];
        })
      : [];
    const movableDatabases = databaseMoves.filter(
      (move) => !refusedDatabaseMoves.some((refused) => refused.path === move.to),
    );
    if (
      filtered.length === 0 &&
      folderMoves.length === 0 &&
      !preparedDatabases &&
      databaseMoves.length === 0
    ) {
      // 올릴 노트가 없어도 앞선 push 가 끝내지 못한 DB 의 속성 · 보기는 마저 붙인다.
      if (!options?.dryRun) await this.completeDatabaseSchemas();
      const edited = options?.dryRun
        ? { applied: plannedEdits, failed: [] }
        : await this.sidecarEdits.apply(sidecarPlan.planned);
      const viewed = options?.dryRun
        ? { applied: plannedViews, failed: [] }
        : await this.viewEdits.apply(viewPlan.planned);
      const failed: FailedOperation[] = [
        ...unverifiedFailures,
        ...sidecarPlan.refused,
        ...edited.failed,
        ...viewPlan.refused,
        ...viewed.failed,
      ];
      // 노트는 그대로여도 새로 넣은 첨부는 올린다 — 예전엔 여기서 돌아가 노트를 하나 고칠 때까지 첨부가 올라가지 않았다.
      const uploadedFiles =
        !options?.dryRun && !options?.signal?.aborted ? await this.pushVaultFiles(failed) : 0;
      return {
        created: 0,
        updated: 0,
        deleted: 0,
        moved: 0,
        ...(uploadedFiles > 0 ? { uploadedFiles } : {}),
        failed,
        duration: Date.now() - startTime,
        ...(edited.applied.length > 0 ? { schemaEdits: edited.applied } : {}),
        ...(viewed.applied.length > 0 ? { viewEdits: viewed.applied } : {}),
      };
    }

    // 둘 자리가 없는 새 노트와 Notion 에서 그렇게 옮길 수 없는 노트 · 폴더는 이유와 함께 실패로
    // 남긴다. dry-run 도 같은 판정을 쓴다 — 실제 push 가 거절할 것을 세지 않는다(S-04 · S-11).
    const refusedCreates = this.placement.refusedCreates(filtered, view.lookup);
    const refusedMoves = this.placement.refusedMoves(filtered, view);
    const refusedFailures: FailedOperation[] = [
      ...sidecarPlan.refused,
      ...viewPlan.refused,
      ...[...refusedCreates].map(([path, error]) => ({
        path,
        operation: "create" as const,
        error,
      })),
      ...[...refusedMoves].map(([path, error]) => ({ path, operation: "move" as const, error })),
    ];
    const movableFolders: PendingFolderMove[] = [];
    for (const move of folderMoves) {
      const error = this.placement.folderMoveRefusal(move.to, view.lookup);
      if (error) refusedFailures.push({ path: move.to, operation: "move", error });
      else movableFolders.push(move);
    }
    const placeable = filtered.filter(
      (c) => !refusedCreates.has(c.path) && !refusedMoves.has(c.path),
    );
    // 볼트에서 바꾼 속성 이름 — 행보다 먼저 Notion 의 열 이름을 바꾼다. Notion 에 옮길 수 없는 이름 바꾸기의 행은
    // 올리지 않는다 — 올리면 옛 열을 비운다(ADR-045).
    const renames = await this.vaultRenames.plan(placeable);
    refusedFailures.push(...renames.refused);
    const renameRefused = new Set(renames.refused.map((f) => f.path));
    const applicable = placeable.filter((c) => !renameRefused.has(c.path));
    const plannedRenames = renames.planned.map(({ folder, from, to }) => ({ folder, from, to }));

    if (options?.dryRun) {
      // 실제 push 가 원격을 보고 거절할 고침 · 지움은 실패로 보이고 세지 않는다 — 원격을 읽기만 한다.
      await this.observation.resolveBotUserId();
      const remoteRefusals = await this.pusher.previewRemoteRefusals(
        applicable.filter((change) => !mergedByPull.has(change.path)),
      );
      const remoteRefused = new Set(remoteRefusals.map((failure) => failure.path));
      // deleteSync 가 꺼져 있으면 실제 push 는 지운 노트를 대기로 적기만 한다 — 지우지도 세지도
      // 않는다(N-02). dry-run 도 지울 것으로 보이지 않는다.
      const planned = (
        this.config.sync.deleteSync ? applicable : applicable.filter((c) => c.type !== "deleted")
      ).filter((change) => !remoteRefused.has(change.path));
      const { skips: readOnlySkipped, nothingSent } =
        await this.pusher.previewReadOnlySkips(applicable);
      // 읽기 전용 속성만 고친 행은 보낼 것이 없다 — 실제 push 처럼 진행에 바뀌지 않은 것으로 알린다.
      const unsent = new Set(nothingSent);
      const items: ProgressItem[] = [
        ...movableFolders.map(({ to }) => ({ path: to, operation: "move" as const })),
        ...planned.map((change) => ({
          path: change.path,
          operation: pushOperationOf(change),
          ...(unsent.has(change.path) ? { unchanged: true } : {}),
        })),
      ];
      items.forEach((item, index) => options?.onProgress?.(index + 1, items.length, item));
      const count = (operation: ProgressItem["operation"]): number =>
        items.filter((item) => item.operation === operation).length;
      const newDatabases = await this.databaseCreator.newDatabaseFolders(
        applicable,
        view.lookup,
        !options?.paths,
      );
      const unsentDeletions = applicable
        .filter((change) => this.unsentDeletion(change))
        .map((change) => change.path);
      // 실제 push 처럼 — 옮김 · 지움이 걸린 노트는 다음 push 에, 고친 노트는 옮기며 함께 보낸다(고침이 아니라 옮김으로 센다).
      const preparedConversions = this.pusher.previewPreparedConversions(
        newDatabases,
        leavingPaths(planned),
      );
      const convertedUpdates = preparedConversions.filter((change) =>
        items.some((item) => item.path === change.path),
      ).length;
      const placementChanges = [
        ...(await this.pusher.previewPlacementChanges(applicable, view.lookup)),
        ...preparedConversions,
      ];
      return {
        createdDatabases: newDatabases.size,
        created: count("create"),
        updated: count("update") - convertedUpdates - nothingSent.length,
        deleted: count("delete"),
        moved: count("move") + preparedConversions.length + movableDatabases.length,
        failed: [
          ...unverifiedFailures,
          ...refusedFailures,
          ...refusedDatabaseMoves,
          ...remoteRefusals,
        ],
        duration: Date.now() - startTime,
        ...(unsentDeletions.length > 0 ? { unsentDeletions } : {}),
        ...(readOnlySkipped.length > 0 ? { readOnlySkipped } : {}),
        ...(plannedRenames.length > 0 ? { renamedProperties: plannedRenames } : {}),
        ...(plannedEdits.length > 0 ? { schemaEdits: plannedEdits } : {}),
        ...(plannedViews.length > 0 ? { viewEdits: plannedViews } : {}),
        ...(placementChanges.length > 0 ? { placementChanges } : {}),
        ...(movableDatabases.length > 0
          ? { databaseMoves: movableDatabases.map(({ from, to }) => ({ from, to })) }
          : {}),
      };
    }

    this.stateDb.setMeta(PUSH_IN_PROGRESS_META_KEY, "true");
    await this.observation.resolveBotUserId();

    const counts = { created: 0, updated: 0, deleted: 0, moved: 0 };
    const failed: FailedOperation[] = [...unverifiedFailures, ...refusedFailures];
    const edited = await this.sidecarEdits.apply(sidecarPlan.planned);
    failed.push(...edited.failed);
    const viewed = await this.viewEdits.apply(viewPlan.planned);
    failed.push(...viewed.failed);
    const renamed = await this.vaultRenames.apply(renames.planned);
    failed.push(...renamed.failed);
    if (renamed.applied.length > 0 || edited.applied.length > 0) this.rowSchemas.clear();
    const renameFailed = new Set(renamed.failed.map((f) => f.path));
    // 이름 바꾸기 말고는 바뀐 것이 없는 행은 올릴 것이 없다.
    const pushing = applicable.filter(
      (c) => !renamed.settled.has(c.path) && !renameFailed.has(c.path),
    );
    // 볼트에서 지웠지만 Notion 에서 지우지 않은 노트 — 다음 pull 이 되살린다고 알린다(D8).
    const unsentDeletions: string[] = [];

    this.noteLinks.settle();
    this.noteLinks.expectNotes(pushing.filter((c) => c.type === "created").map((c) => c.path));
    let completed = 0;
    const total = movableFolders.length + pushing.length;

    // 옮긴 폴더의 페이지부터 — 그 아래로 옮긴 노트의 부모다.
    counts.moved += await this.pusher.pushFolderMoves(movableFolders, failed, (to) =>
      options?.onProgress?.(++completed, total, { path: to, operation: "move" }),
    );
    // 옮긴 DB 폴더의 DB — 옮긴 폴더 페이지 아래로 갈 수 있어 그 뒤에.
    const movedDatabases = await this.databaseMover.apply(
      (folder) => inAnyPathScope(folder, options?.paths),
      failed,
    );
    counts.moved += movedDatabases.filter((move) => move.inNotion).length;

    // 이번 push 가 본문을 보낸 노트 — 링크 패스가 이 노트의 실패를 실패로 알린다.
    const pushedBodies = new Set<string>();
    // 메타 DB 에 적을 노트 — 보낸 노트와 옮긴 노트(ADR-061).
    const metaCandidates = new Set<string>();
    // 단건 변경을 적용하고 카운트를 올린다. 실패는 throw 로 호출자에 위임.
    // 보낸 것이 없으면 false — 읽기 전용 속성만 고친 행.
    const applyPushChange = async (change: LocalChange): Promise<boolean> => {
      switch (change.type) {
        case "created":
          await this.pusher.pushCreate(change.path);
          counts.created++;
          pushedBodies.add(change.path);
          metaCandidates.add(change.path);
          break;
        case "modified": {
          // 읽기 전용 속성만 고친 행은 보낸 것이 없다 — 고침으로 세지 않고 `readOnlySkipped` 로만 알린다.
          const sent = await this.pusher.pushUpdate(change.path);
          if (sent) counts.updated++;
          pushedBodies.add(change.path);
          metaCandidates.add(change.path);
          return sent;
        }
        case "moved":
          await this.pusher.pushMove(change);
          counts.moved++;
          metaCandidates.add(change.path);
          break;
        case "deleted": {
          const propagated = await this.pusher.pushDelete(change.path);
          if (propagated) counts.deleted++;
          else if (this.unsentDeletion(change)) unsentDeletions.push(change.path);
          break;
        }
      }
      return true;
    };

    // 1차 처리 — 고정 크기 워커 풀(백프레셔). 실패분은 변경 객체째 재시도 큐로.
    const retryQueue: LocalChange[] = [];
    const firstAttempt = async (change: LocalChange): Promise<void> => {
      if (options?.signal?.aborted) return;
      const item = { path: change.path, operation: pushOperationOf(change) };
      // 고침은 보낸 뒤에 알린다 — 읽기 전용 속성만 고친 행은 보낸 것이 없어 「updated」 로 찍으면 요약(수정 0)과 어긋났다.
      const reportAfter = change.type === "modified";
      if (!reportAfter) options?.onProgress?.(++completed, total, item);
      try {
        const sent = await withDeadline(
          () => applyPushChange(change),
          this.config.advanced.itemTimeoutMs,
          `push ${change.path}`,
        );
        if (reportAfter) {
          options?.onProgress?.(++completed, total, sent ? item : { ...item, unchanged: true });
        }
      } catch {
        if (reportAfter) options?.onProgress?.(++completed, total, item);
        retryQueue.push(change);
      }
    };
    // 폴더의 자리부터 — 새 폴더 노트는 여기서 먼저 올린다(S-15).
    const pushedEarly = await this.placement.prepareFolders(pushing, firstAttempt, !options?.paths);
    await this.completeDatabaseSchemas();
    // 준비한 폴더가 DB 가 됐으면 그 안의 이미 올린 페이지를 행으로 — 그 노트의 다른 변경은 옮기며 함께 보낸다.
    const converted = new Set(
      await this.pusher.convertPreparedFolders(leavingPaths(pushing), failed),
    );
    counts.moved += converted.size;
    // 새 노트는 위키링크가 가리키는 새 노트부터 만든다 — 그래야 처음부터 멘션으로 올라가 한 번 더 보내지 않는다.
    const firstRound = pushing.filter((c) => !pushedEarly.has(c.path) && !converted.has(c.path));
    const { ordered, waitsFor } = orderByLinkTargets(
      firstRound,
      await this.newNoteContents(firstRound),
    );
    const finished = new Map<string, { promise: Promise<void>; resolve: () => void }>();
    for (const path of new Set([...waitsFor.values()].flat())) {
      let resolve!: () => void;
      finished.set(path, { promise: new Promise<void>((r) => (resolve = r)), resolve });
    }
    await runPool(
      ordered,
      async (change) => {
        // 기다리는 대상은 차례에서 앞서 이미 집어 갔다 — 끝나면(실패해도) 풀린다.
        for (const target of waitsFor.get(change.path) ?? []) await finished.get(target)?.promise;
        try {
          await firstAttempt(change);
        } finally {
          finished.get(change.path)?.resolve();
        }
      },
      { concurrency: this.config.advanced.concurrency, signal: options?.signal },
    );

    // 재시도 — 워커 풀 병렬(기존엔 순차). 변경 객체를 그대로 들고 있어 경로 역매칭
    // 취약함이 없다. pushCreate 는 멱등하므로 부분 성공분을 다시 만들지 않는다.
    if (retryQueue.length > 0) {
      const retryWaitMs = this.config.advanced.retryWaitMs;
      getLogger().info(
        `[Im-Nobsidian] Push ${retryQueue.length}건 재시도 (${retryWaitMs / 1000}초 후)`,
      );
      await new Promise((r) => setTimeout(r, retryWaitMs));

      const retry = async (change: LocalChange): Promise<void> => {
        try {
          await withDeadline(
            () => applyPushChange(change),
            this.config.advanced.itemTimeoutMs,
            `push ${change.path}`,
          );
          getLogger().info(`[Im-Nobsidian] 재시도 성공: ${change.path}`);
        } catch (error) {
          failed.push({
            path: change.path,
            operation: pushOperationOf(change),
            error: error instanceof Error ? error.message : String(error),
          });
          getLogger().warn(`[Im-Nobsidian] 재시도 실패: ${change.path}`);
        }
      };
      // 첫 차례에 새 행 · 폴더 노트가 생기면 그 아래 폴더가 그제서야 자리를 얻는다 — 재시도 전에
      // 폴더를 다시 본다. 자리를 얻지 못한 폴더의 노트는 그 이유와 함께 실패로 남는다.
      const retriedEarly = await this.placement.prepareFolders(retryQueue, retry);
      await this.completeDatabaseSchemas();
      await runPool(
        retryQueue.filter((c) => !retriedEarly.has(c.path)),
        retry,
        { concurrency: this.config.advanced.concurrency, signal: options?.signal },
      );
    }

    // 만든 DB 는 부모 페이지의 끝에 붙는다 — 부모 본문을 다시 보내 `.base` 임베드 자리에 세운다(ADR-036).
    // 이번 push 가 만든 부모는 덮어쓴다 — DB 를 만들며 수정 시각이 올라 원격 편집과 가를 수 없지만, 방금
    // 이 노트가 쓴 페이지다. 예전부터 있던 부모는 평소처럼 원격을 견주고, 못 보내면 DB 가 끝에 남는다.
    for (const path of this.databaseCreator.parentNotesOfCreated()) {
      if (options?.signal?.aborted) break;
      try {
        await withDeadline(
          () => this.pusher.pushUpdate(path, { overwriteRemote: pushedBodies.has(path) }),
          this.config.advanced.itemTimeoutMs,
          `push ${path}`,
        );
      } catch (error) {
        getLogger().warn(
          `[Im-Nobsidian] 만든 DB 를 부모 본문의 자리로 옮기지 못함 — 페이지 끝에 있다 (${path}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    // 뒤에 만든 행 · 페이지를 가리키던 relation — 모두 올린 뒤 한 번 더 보낸다. 사본에서 빼 두었으므로
    // 이번에 못 보내도 다음 push 가 다시 고른다(가리키는 노트가 Notion 에 생길 때까지).
    if (!options?.signal?.aborted) {
      await runPool(
        this.pusher.takeUnsentRelations(),
        async (path) => {
          try {
            await withDeadline(
              () => this.pusher.pushUpdate(path),
              this.config.advanced.itemTimeoutMs,
              `push ${path}`,
            );
          } catch (error) {
            getLogger().warn(
              `[Im-Nobsidian] relation 을 다시 보내지 못함 — 다음 push 가 다시 보낸다 (${path}): ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        },
        { concurrency: this.config.advanced.concurrency, signal: options?.signal },
      );
      const unresolved = this.pusher.takeUnsentRelations();
      if (unresolved.length > 0) {
        getLogger().warn(
          `[Im-Nobsidian] relation 이 가리키는 노트가 Notion 에 없어 보내지 못한 행 ${unresolved.length}개 — ` +
            `그 노트를 올리면 다음 push 가 보낸다: ${unresolved.slice(0, 5).join(", ")}` +
            (unresolved.length > 5 ? " …" : ""),
        );
      }
    }

    // 뒤에 만든 페이지로 가는 위키링크를 멘션으로 — 모두 올린 뒤 한 번 더 본다(N8).
    if (!options?.signal?.aborted) {
      const relink = async (path: string): Promise<void> => {
        try {
          // 올리지 않은 로컬 수정이 있는 노트는 이번 push 가 고른 변경이 아니다 — 같이 보내지 않는다.
          if (!pushedBodies.has(path) && !(await this.unchangedSincePush(path))) return;
          await withDeadline(
            () => this.pusher.pushUpdate(path),
            this.config.advanced.itemTimeoutMs,
            `push ${path}`,
          );
          if (!pushedBodies.has(path)) counts.updated++;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // 이번에 보낸 노트는 실패로 알린다. 예전에 올린 노트는 다음 push 가 다시 고른다 — 사용자가
          // 고치지 않은 노트를 실패로 세지 않는다.
          if (pushedBodies.has(path)) {
            failed.push({
              path,
              operation: "update",
              error: `위키링크를 멘션으로 다시 보내지 못함 — ${message}`,
            });
          }
          getLogger().warn(
            `[Im-Nobsidian] 위키링크를 멘션으로 다시 보내지 못함: ${path} — ${message}`,
          );
        }
      };
      const relinkable = notesWithResolvableWikilinks(this.stateDb, pushedBodies, (text, source) =>
        this.noteLinks.resolve(text, source),
      ).filter((path) => inAnyPathScope(path, options?.paths) && !excludeSet?.has(path));
      await runPool(relinkable, relink, {
        concurrency: this.config.advanced.concurrency,
        signal: options?.signal,
      });
    }

    const uploadedFiles = await this.pushVaultFiles(failed);
    await this.recordMetaNotes(metaCandidates);

    this.stateDb.setMeta("last_push_at", new Date().toISOString());
    this.stateDb.setMeta(LAST_SYNC_META_KEY, new Date().toISOString());
    this.stateDb.setMeta(PUSH_IN_PROGRESS_META_KEY, "");
    // 완료/실패한 WAL 항목 정리 — 테이블 무한 증가 방지(미완료 항목은 보존).
    this.stateDb.clearCompletedOperations();

    const placementChanges = this.pusher.takePlacementChanges();
    const overLimitSkipped = this.pusher.takeOverLimitSkips();
    return {
      createdDatabases: this.databaseCreator.createdCount,
      created: counts.created,
      updated: counts.updated,
      deleted: counts.deleted,
      moved: counts.moved,
      ...(uploadedFiles > 0 ? { uploadedFiles } : {}),
      failed,
      duration: Date.now() - startTime,
      readOnlySkipped: this.pusher.takeReadOnlySkips(),
      ...(overLimitSkipped.length > 0 ? { overLimitSkipped } : {}),
      ...(unsentDeletions.length > 0 ? { unsentDeletions } : {}),
      ...(renamed.applied.length > 0 ? { renamedProperties: renamed.applied } : {}),
      ...(edited.applied.length > 0 ? { schemaEdits: edited.applied } : {}),
      ...(viewed.applied.length > 0 ? { viewEdits: viewed.applied } : {}),
      ...(placementChanges.length > 0 ? { placementChanges } : {}),
      ...(movedDatabases.length > 0 ? { databaseMoves: movedDatabases } : {}),
    };
  }

  /**
   * 볼트에서 지운 이 노트를 Notion 에서 지우지 않아 다음 pull 이 되살리나 — deleteSync 가 꺼져 있고 pull 이
   * 되살리는 레코드일 때. 예전에는 대기로 적기만 하고 알리지 않아, 지운 파일이 말없이 돌아왔다(D8).
   */
  private unsentDeletion(change: LocalChange): boolean {
    if (change.type !== "deleted" || this.config.sync.deleteSync) return false;
    const record = this.stateDb.getByPath(change.path);
    return !!record && restoredWhenMissing(record);
  }

  /**
   * 만든 DB 에 relation · rollup · formula 를 붙이고, 행 스키마를 다시 읽게 한 뒤 보기를 만든다. 실패는
   * 다음 push 가 이어 붙인다 — 행은 그대로 올린다.
   */
  private async completeDatabaseSchemas(): Promise<void> {
    try {
      await this.databaseCreator.completeSchemas();
    } catch (error) {
      getLogger().warn(
        `[Im-Nobsidian] DB 속성을 붙이지 못함 — 다음 push 가 다시 붙인다: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    this.rowSchemas.clear();
    try {
      await this.databaseCreator.completeViews();
    } catch (error) {
      getLogger().warn(
        `[Im-Nobsidian] DB 보기를 만들지 못함 — 다음 push 가 이어 만든다: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** 볼트의 노트가 마지막으로 올린 내용 그대로인가 — 읽지 못하면(지움 · 옮김) 아니다. */
  private async unchangedSincePush(path: string): Promise<boolean> {
    const record = this.stateDb.getByPath(path);
    if (!record) return false;
    try {
      return computeHash(await this.vaultFs.readFile(path)) === record.contentHash;
    } catch {
      return false;
    }
  }

  async pull(options?: PullOptions): Promise<PullResult> {
    return this.gate.run("pull", () => this.executePull(options));
  }

  /** 새 원격 페이지 가운데 동기화에서 뺀 자리에 놓일 것 — 페이지 id → 그 자리. dry-run 이 받지 않을 것으로 알린다. */
  private async plannedExclusions(changes: readonly RemoteChange[]): Promise<Map<string, string>> {
    const exclusions = new Map<string, string>();
    for (const change of changes) {
      if (change.type !== "created") continue;
      const path = await this.puller.plannedExclusion(change.pageId);
      if (path !== null) exclusions.set(change.pageId, path);
    }
    return exclusions;
  }

  /** 감지가 본, Notion 에서 옮긴 페이지를 볼트에서 옮긴다 — 경로를 좁힌 pull 은 그 범위의 것만. */
  private async followRemoteMoves(
    options?: PullOptions,
    localPlan?: LocalPlan | null,
  ): Promise<RemoteMoveResult> {
    const moved = new Map(
      [...this.detector.movedPages].filter(([pageId]) => {
        const record = this.stateDb.getByNotionId(pageId);
        return !!record && (!options?.paths || inAnyPathScope(record.obsidianPath, options.paths));
      }),
    );
    if (moved.size === 0) return { moved: [], skipped: [] };
    // dry-run 은 볼트 이동을 옮겨 적지 않았다 — 실제 pull 처럼 볼트가 먼저인 것으로 보인다.
    return await this.remoteMoves.follow(moved, {
      dryRun: options?.dryRun,
      movingInVault: options?.dryRun ? this.planner.plannedPaths(localPlan ?? null) : undefined,
    });
  }

  /**
   * Notion 에서 제목을 바꾼 페이지의 노트 이름을 바꾼다 — `sync.renameOnTitleChange` 를 켰을 때만, 경로를 좁힌 pull 은
   * 그 범위의 것만. 설정이 뺀 노트는 두지 않는다.
   */
  private async followRemoteRenames(
    changes: readonly RemoteChange[],
    options?: PullOptions,
  ): Promise<RemoteRenameResult> {
    if (!this.config.sync.renameOnTitleChange) return { renamed: [], skipped: [], applied: [] };
    const scoped = changes.filter((change) => {
      const record = this.stateDb.getByNotionId(change.pageId);
      return !!record && (!options?.paths || inAnyPathScope(record.obsidianPath, options.paths));
    });
    return await this.remoteRenames.follow(scoped, { dryRun: options?.dryRun });
  }

  private async executePull(options?: PullOptions): Promise<PullResult> {
    const records = options?.dryRun ? null : this.stateDb.getAll();
    const before = records && {
      children: childPagesByParent(records),
      paths: new Set(records.map((record) => record.obsidianPath)),
    };
    const result = await this.executePullRun(options);
    if (before) await this.recordChildChanges(before.children, before.paths);
    return result;
  }

  /**
   * 하위 페이지가 바뀐 노트를 메타 DB 에 적는다(P29) — Notion 에서 만들거나 옮겨 온 하위 페이지는 이 볼트에서 노트에 링크 줄 없이
   * 하위 폴더로 받는다. 새 볼트는 Notion 본문의 하위 페이지 블록을 링크 줄로 받으므로, 이 볼트의 노트 · 자리를 적어 같게 받게 한다.
   * 이번에 새로 받은 노트는 Notion 의 꼴 그대로라 적지 않는다 — 받기 전부터 있던 노트만(`known`).
   */
  private async recordChildChanges(
    before: ReadonlyMap<string, readonly ChildTag[]>,
    known: ReadonlySet<string>,
  ): Promise<void> {
    const records = this.stateDb.getAll();
    const after = childPagesByParent(records);
    const pathOf = new Map(
      records.flatMap((record) =>
        record.notionPageId ? [[compactNotionId(record.notionPageId), record.obsidianPath]] : [],
      ),
    );
    const ids = (tags: readonly ChildTag[] | undefined) =>
      (tags ?? [])
        .map((tag) => tag.id)
        .sort()
        .join(",");
    const parents = new Set<string>();
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      if (ids(before.get(key)) === ids(after.get(key))) continue;
      const path = pathOf.get(key);
      if (path !== undefined && known.has(path)) parents.add(path);
    }
    if (parents.size > 0) await this.recordMetaNotes(parents);
  }

  private async executePullRun(options?: PullOptions): Promise<PullResult> {
    const startTime = Date.now();
    this.assertConnectionScope();
    this.alignStatePaths();
    this.noteLinks.settle();
    this.localForms.clear();
    this.puller.beginPull();
    this.databaseSyncer.beginPull(this.puller.unlinkedVaultAtStart);
    this.rowSchemas.clear();
    this.databaseSyncer.takeRestoredRows(); // 지난 실행이 중간에 끝나 남긴 것은 버린다
    this.databaseSyncer.takeMergedRows();
    this.databaseSyncer.takeSchemaFollowed();
    this.databaseSyncer.takeHeldSidecars();
    this.databaseSyncer.takeHeldBases();
    const emptyResult: PullResult = {
      created: 0,
      updated: 0,
      deleted: 0,
      restored: 0,
      conflicts: [],
      writtenPaths: [],
      failed: [],
      duration: Date.now() - startTime,
      imageCount: 0,
      fileCount: 0,
      linkCount: 0,
    };

    if (this.config.sync.direction === "push") {
      return emptyResult;
    }

    this.observation.begin(startTime);
    if (!options?.dryRun) {
      this.recovery.cleanupInterruptedSync();
      // 예전 버전이 쓴 `.base` 의 폴더 필터 — 행의 하위 페이지를 행으로 보였다. 한 번만 고쳐 쓴다.
      await upgradeBaseFolderFilters(this.vaultFs, this.stateDb);
    }

    // 옮긴 노트를 먼저 옮겨 적는다 — 아니면 옛 자리의 노트를 되살리고 원격 변경을 옛 경로에
    // 쓴다(S-11). dry-run 은 옮겨 적지 않고, 옮겨 적을 노트를 되살릴 대상에서 뺀다.
    // 볼트를 읽지 못하면(읽는 사이 파일이 사라짐 등) 옮긴 노트와 지운 노트를 가를 수 없다 —
    // 이번 pull 은 사라진 노트를 되살리지 않는다. 되살리면 옮긴 노트가 옛 자리에도 생긴다.
    let localPlan: LocalPlan | null = null;
    try {
      localPlan = await this.planner.planLocalChanges(await this.vaultFs.listMarkdownFileStats());
    } catch (error) {
      getLogger().warn(
        `[Im-Nobsidian] 볼트를 읽지 못해 옮긴 노트를 확인하지 못함 — 이번 pull 은 사라진 노트를 되살리지 않는다: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (localPlan && !options?.dryRun) await this.planner.adoptLocalMoves(localPlan);
    const adopting = new Set(localPlan?.scan.adoptions.map((adoption) => adoption.record.id));

    const counts = { created: 0, updated: 0, deleted: 0, restored: 0 };
    this.discovery.clearInlineRefs();
    const conflicts: Conflict[] = [];
    const writtenPaths: string[] = [];
    // 볼트에서 사라져 Notion 에서 되살린 노트 — 행은 마감에서 DB 동기화가 모은 것을 더한다(D8).
    const restoredPaths: string[] = [];
    // merge 전략이 받은 원격에 로컬 편집을 합친 노트 — 행은 마감에서 DB 동기화가 모은 것을 더한다.
    const mergedPaths: string[] = [];
    // 상태 기록에 없던 같은 자리의 노트를 다시 이은 것(P7) — 행은 마감에서 DB 동기화가 모은 것을 더한다.
    const relinkedPaths: string[] = [];
    // 동기화에서 뺀 자리에 놓일 새 원격 페이지 — 받지 않고 알린다.
    const excluded: string[] = [];
    const failed: FailedOperation[] = [];
    // 감지한 원격 변경과 그중 적용을 마친 것 — 받지 못한 변경이 다음 기준 시각을 묶는다.
    let detected: readonly RemoteChange[] = [];
    const applied = new Set<RemoteChange>();

    await this.observation.resolveBotUserId();
    // 원격을 얼마나 훑을지(ADR-027). 경로를 좁힌 pull 은 볼트 전체를 받지 않으므로 주기가 됐어도
    // 전체 대조하지 않는다 — 전체 대조를 마친 것으로 적을 수 없다.
    const scan = this.detector.remoteScan({
      force: options?.force === true,
      deferDue: !!options?.paths,
    });
    let detection: RemoteDetection;
    try {
      detection = await this.detector.detectRemote(scan, {
        signal: options?.signal,
        databases: true,
      });
    } catch (error) {
      // 취소 — 받은 것이 없다. 기준 시각 · 전체 대조 시각을 옮기지 않고 끝낸다.
      if (error instanceof OperationAbortedError) {
        return { ...emptyResult, duration: Date.now() - startTime };
      }
      throw error;
    }
    const remoteChanges = detection.changes;
    detected = remoteChanges;
    // Notion 에서 옮긴 페이지를 볼트에서도 옮긴다(ADR-039) — 아래 받기 · 되살리기가 새 경로를 본다.
    const remoteMoves = await this.followRemoteMoves(options, localPlan);
    // Notion 에서 바꾼 제목으로 노트 이름을 바꾼다 — 옮긴 뒤 · 받기 전에. 다른 노트의 링크는 마감에서 고친다.
    const remoteRenames = await this.followRemoteRenames(remoteChanges, options);
    const relocated = {
      moved: [...remoteMoves.moved, ...remoteRenames.renamed],
      skipped: [...remoteMoves.skipped, ...remoteRenames.skipped],
      applied: [...remoteMoves.moved, ...remoteRenames.applied],
    };
    const pendingDatabases = parsePendingDatabases(
      this.stateDb.getMeta(PENDING_DATABASES_META_KEY),
    );
    const ledger = new DatabasePullLedger(
      this.detector.databaseSelection(
        detection,
        localPlan?.scan.changes ?? null,
        pendingDatabases,
        options?.paths,
      ),
      pendingDatabases,
    );

    // M2: pull 의 모든 종료 경로가 동일하게 마감되도록 단일 헬퍼로 모은다 —
    // 기록된 파일(writtenPaths)의 본문 링크·frontmatter relation 후처리(resolveNotionLinks)와
    // 메타 마킹을 빠짐없이 거친다. 과거엔 디스커버리 DB 전용 조기 반환 경로가 이 후처리를
    // 건너뛰어, 그 행들의 위키링크/relation 이 UUID 그대로 남았다.
    const finalize = async (
      created: number,
      updated: number,
      deleted: number,
      restored = 0,
    ): Promise<PullResult> => {
      // 볼트 맨 위 파일 — 루트가 바뀌었을 때만 루트 본문을 읽는다(파일을 올리거나 지우면 루트의 수정 시각이 바뀐다).
      if (!options?.dryRun && this.detector.rootChanged()) await this.puller.receiveRootFiles();
      await this.puller.removeVacatedFolders();
      const renamedRows = this.databaseSyncer.takeRenamedRows();
      restoredPaths.push(...this.databaseSyncer.takeRestoredRows());
      mergedPaths.push(...this.databaseSyncer.takeMergedRows());
      relinkedPaths.push(...this.databaseSyncer.takeRelinkedRows());
      const schemaFollowed = this.databaseSyncer.takeSchemaFollowed();
      const heldSidecars = this.databaseSyncer.takeHeldSidecars();
      const heldBases = this.databaseSyncer.takeHeldBases();
      const relinked = [
        ...(await this.linkUpdater.apply([...relocated.applied, ...renamedRows.applied])),
        ...(await this.linkUpdater.dropEmbeds(this.databaseSyncer.takeRetiredBases())),
      ];
      this.noteLinks.settle();
      const linkCount = writtenPaths.length > 0 ? await this.resolveNotionLinks(writtenPaths) : 0;
      // 기준 시각은 pull 을 시작한 때로, 받지 못한 변경(재시도까지 실패 · 중단으로 건너뜀)이
      // 있으면 그 수정 시각 앞으로 묶는다. 경로를 좁힌 pull 은 범위 밖을 받지 않았으므로
      // 옮기지 않는다 — 옮기면 범위 밖 변경이 다음 조회 창 밖으로 밀린다.
      if (!options?.paths) {
        const startedAt = new Date(startTime).toISOString();
        this.stateDb.setMeta(
          LAST_PULL_META_KEY,
          nextPullWatermark(
            startedAt,
            detected.filter((change) => !applied.has(change)),
          ),
        );
        // 전체 대조를 마쳤다 — 취소로 끊겼으면 다 훑지 못했으니 적지 않는다. 받지 못한 DB 는
        // 대기로 남아 다음 pull 이 조회한다.
        if (scan.kind === "full" && !options?.signal?.aborted) {
          this.stateDb.setMeta(LAST_FULL_PULL_META_KEY, startedAt);
        }
        this.detector.savePendingDatabases(ledger);
        this.detector.saveDeletionSweep();
      }
      this.stateDb.setMeta(LAST_SYNC_META_KEY, new Date().toISOString());
      this.stateDb.setMeta(PULL_IN_PROGRESS_META_KEY, "");
      return {
        created,
        updated,
        deleted,
        restored,
        ...(restoredPaths.length > 0 ? { restoredPaths } : {}),
        ...(mergedPaths.length > 0 ? { mergedPaths } : {}),
        ...(relinkedPaths.length > 0 ? { relinkedPaths } : {}),
        ...(schemaFollowed.length > 0 ? { schemaFollowed } : {}),
        ...(heldSidecars.length > 0 ? { heldSidecars } : {}),
        ...(heldBases.length > 0 ? { heldBases } : {}),
        conflicts,
        writtenPaths,
        failed,
        duration: Date.now() - startTime,
        imageCount: this.puller.imageCount,
        fileCount: this.puller.fileCount,
        linkCount,
        remoteScan: {
          ...remoteScanInfo(
            scan,
            this.stateDb.getMeta(LAST_FULL_PULL_META_KEY),
            this.config.sync.deleteSync,
            this.detector.deletionsChecked(),
          ),
          skippedDatabases: ledger.skipped,
        },
        moved: [...relocated.moved, ...renamedRows.renamed],
        moveSkipped: relocated.skipped,
        relinked,
        excluded,
        ...trashedKeptOf(this.detector.trashedKeptPaths()),
      };
    };

    // 설정이 뺀 노트(이슈 #8)는 받지도 지우지도 않는다 — 예전에는 뺀 폴더의 추적 노트도 받았다.
    const excludes = (path: string) => this.vaultFs.excludesPath?.(path) ?? false;
    const filtered = remoteChanges.filter((c) => {
      const record = this.stateDb.getByNotionId(c.pageId);
      if (record && excludes(record.obsidianPath)) return false;
      return !options?.paths || (!!record && inAnyPathScope(record.obsidianPath, options.paths));
    });

    // D-DELETE-NORESTORE: 원격 변경 감지는 "Notion 에서 바뀐 것"만 본다. 로컬에서 지워진
    // 추적 파일은 어느 경로로도 큐에 오르지 않아, 증분이든 --force 든 되살아나지 않고
    // 영구히 발산했다(실측 0/4). 상태 DB 와 실제 볼트의 차집합으로 직접 잡아 복원 대상으로
    // 밀어 넣는다. 이미 원격 변경으로 큐에 오른 페이지는 중복 처리하지 않는다.
    const queuedIds = new Set(filtered.map((c) => c.pageId));
    const missingLocal = localPlan
      ? await detectMissingLocalFiles(this.config, this.stateDb, this.vaultFs, options?.paths)
      : [];
    const restoreChanges: RemoteChange[] = missingLocal
      .filter(
        (r) => r.notionPageId !== null && !queuedIds.has(r.notionPageId) && !adopting.has(r.id),
      )
      .map((r) => ({
        pageId: r.notionPageId as string,
        type: "modified" as const,
        lastEdited: r.notionLastEdited ?? r.updatedAt,
        previousEdited: r.notionLastEdited,
      }));
    // 원격도 바뀌어 이미 큐에 오른 페이지라도 볼트에서 사라진 것이면 되살린 것으로 센다. 예전에는
    // «업데이트» 로 세어, 지운 파일이 돌아온다는 것을 결과가 말하지 않았다.
    const restoreIds: ReadonlySet<string> = new Set(
      missingLocal.flatMap((r) => (r.notionPageId === null ? [] : [r.notionPageId])),
    );
    // `--rerender` — 바뀌지 않은 받아 둔 노트도 지금 변환기로 다시 그린다(B14). 쓸지는 받는 쪽이
    // 내용으로 정한다 — 같으면 쓰지 않고, 볼트에서 고친 노트는 덮지 않는다. dry-run 은 이것을 받지 않고
    // 아래에서 끝난다 — 다시 그려 봐야 바뀌는지 안다.
    const rerenderChanges = options?.rerender
      ? rerenderTargets(this.stateDb, {
          localChangedPaths: localPlan
            ? new Set(localPlan.scan.changes.map((change) => change.path))
            : null,
          queued: new Set([...queuedIds, ...restoreIds]),
          adopting,
          paths: options.paths,
          excludes,
        })
      : [];
    const workItems = [...filtered, ...restoreChanges, ...rerenderChanges];

    // dry-run 은 여기서 끝낸다 — 아래 DB 경로 · 마감(finalize)은 행을 쓰고 기준 시각을 옮긴다.
    // 예전에는 페이지 변경이 없으면 dry-run 도 아래 DB 경로로 가 행을 실제로 썼다(N-01).
    if (options?.dryRun) {
      const exclusions = await this.plannedExclusions(filtered);
      const plan = await this.pullPlanner.planPull(
        filtered.filter((change) => !exclusions.has(change.pageId)),
        restoreChanges,
        restoreIds,
        localPlan,
        options,
        startTime,
        scan,
        ledger,
      );
      return {
        ...plan,
        remoteScan: plan.remoteScan && {
          ...plan.remoteScan,
          deletionsDeferred: plan.remoteScan.deletionsDeferred && !this.detector.deletionsChecked(),
        },
        moved: [...relocated.moved, ...(plan.moved ?? [])],
        moveSkipped: relocated.skipped,
        excluded: [...exclusions.values()],
      };
    }

    const comingNames: string[] = [];
    for (const change of workItems) {
      if (change.type !== "created" || change.title === undefined) continue;
      comingNames.push(await this.puller.fileNameFor(change.pageId, change.title));
    }
    // 다시 이을 노트는 제목이 아니라 제 파일 이름으로 온다 — 어느 것인지는 자리를 정할 때 안다.
    if (comingNames.length > 0) comingNames.push(...(await this.vaultTitles.fileNames()));
    this.noteLinks.expectNames(comingNames);
    let pullTotal = workItems.length;
    let pullCompleted = 0;
    // 행은 DB 를 조회해야 몇 개인지 안다 — 받을 행 수만큼 전체를 늘려 페이지와 한 수 · 한 목록으로
    // 보인다. 예전에는 행을 알리지 않아, 행이 대부분인 볼트는 pull 내내 진행 표시가 멈춰 보였다.
    const onProgress = options?.onProgress;
    const rowProgress: RowProgress | undefined = onProgress && {
      planned: (count) => {
        pullTotal += count;
      },
      done: (item) => onProgress(++pullCompleted, pullTotal, item),
    };

    // 설정한 DB(pullAll)와 발견한 DB 를 받는다. 조회는 `ledger` 가 고른 DB 만 — 바뀐 것이 보이지
    // 않은 DB 는 요청 없이 건너뛴다(ADR-027). 예전에는 pull 마다 모든 DB 를 다시 조회했다(실볼트
    // 발견 DB 166개 — 원격이 그대로여도 재pull 523.5초).
    const pullDatabases = async (): Promise<void> => {
      if ((this.config.notion.databases?.length ?? 0) > 0) {
        try {
          const dbResult = await this.databaseSyncer.pullAll({
            paths: options?.paths,
            progress: rowProgress,
            ledger,
            signal: options?.signal,
            // 행의 하위 페이지는 페이지 모드만 받는다(takeUndiscoveredChildren).
            rescanRowChildren: options?.force === true && !isDatabaseMode(this.config),
          });
          counts.created += dbResult.created;
          counts.updated += dbResult.updated;
          counts.deleted += dbResult.deleted;
          counts.restored += dbResult.restored;
          conflicts.push(...dbResult.conflicts);
          failed.push(...dbResult.failed);
          // M3: 후처리 대상은 실제 기록된 행 경로를 그대로 받는다. 과거엔 "synced 상태의
          // db-row 중 마지막 N개" 라는 슬라이스 추정을 썼는데, 정렬·기존행 혼입 때문에
          // 엉뚱한 파일을 후처리하거나 갓 쓴 행을 놓쳐 링크가 미해소로 남았다.
          writtenPaths.push(...dbResult.writtenPaths);
        } catch (error) {
          // 경고로만 남기면 pull 이 성공으로 끝나, 사용자는 설정한 DB 를 받지 못한 줄 모른다.
          getLogger().warn("[Im-Nobsidian] DB Pull 중 오류:", error);
          failed.push({
            path: "",
            operation: "update",
            error: `설정한 DB 를 받지 못함: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
      const dbDiscovery = await this.discovery.pullDiscoveredDatabases(
        writtenPaths,
        failed,
        conflicts,
        {
          forceRediscovery: options?.force === true,
          rescanRoot: this.detector.rootChanged(),
          paths: options?.paths,
          progress: rowProgress,
          ledger,
          signal: options?.signal,
        },
      );
      counts.created += dbDiscovery.created;
      counts.updated += dbDiscovery.updated;
      counts.deleted += dbDiscovery.deleted;
      counts.restored += dbDiscovery.restored;
    };

    let databasesPulled = false;
    if (workItems.length === 0) {
      // 본문 페이지에 변경이 없어도 DB 행은 원격에서 바뀌었거나 로컬에서 사라졌을 수 있다.
      // 그래서 "변경 없음"으로 끊기 전에 DB 경로를 반드시 거친다 — 설정된 DB(pullAll)와
      // 디스커버리 DB 둘 다. 과거엔 설정된 DB 가 하나라도 있으면 여기서 곧장 emptyResult 로
      // 빠져나가, 그 DB 의 원격 변경도 로컬 삭제 복원도 조용한 pull 에서는 영영 반영되지
      // 않았다(디스커버리 DB 만 살아 있던 한쪽 누락). 아래 정상 경로는 두 DB 소스를 모두
      // 거치므로, 이 조기 반환만 어휘가 달랐던 셈이다.
      // 기록이 0건이면 writtenPaths 가 비어 linkCount 0 으로 마감된다(emptyResult 와 동일).
      // 기록이 생겼다면 그 행들의 본문 링크·frontmatter relation 을 finalize 가 해소한다(M2).
      await pullDatabases();
      databasesPulled = true;
      // 받은 행 본문에 감지가 빠뜨린 하위 페이지가 있으면 아래 길로 받는다.
      if (!this.detector.hasUndiscoveredChildren()) {
        return finalize(counts.created, counts.updated, counts.deleted, counts.restored);
      }
    }

    this.stateDb.setMeta(PULL_IN_PROGRESS_META_KEY, "true");

    // 변경 메타를 FailedOperation 으로 변환(경로·작업종류·에러 메시지).
    const toFailure = (change: RemoteChange, error: unknown): FailedOperation => {
      const record = this.stateDb.getByNotionId(change.pageId);
      return {
        path: record?.obsidianPath ?? change.pageId,
        operation:
          change.type === "created" ? "create" : change.type === "deleted" ? "delete" : "update",
        error: error instanceof Error ? error.message : String(error),
      };
    };

    // 단일 변경을 적용하고 진행률 표시용 경로와 쓸 것이 없었는지를 돌려준다. 실패는 throw 로 호출자에 위임.
    const applyChange = async (
      change: RemoteChange,
    ): Promise<{ readonly path?: string; readonly unchanged: boolean }> => {
      switch (change.type) {
        case "created": {
          const created = await this.puller.pullCreate(change.pageId);
          if (created.excluded) {
            excluded.push(created.path);
            return { path: created.path, unchanged: true };
          }
          if (created.folderExisted) return { path: created.path, unchanged: true };
          if (created.relinked) {
            // 새로 받은 것이 아니다 — 이미 있던 노트를 이었다. 충돌이면 노트는 그대로다.
            relinkedPaths.push(created.path);
            if (created.conflict) conflicts.push(created.conflict);
            if (!created.written) return { path: created.path, unchanged: true };
            writtenPaths.push(created.path);
            return { path: created.path, unchanged: false };
          }
          writtenPaths.push(created.path);
          counts.created++;
          return { path: created.path, unchanged: false };
        }
        case "modified": {
          const outcome = await this.puller.pullUpdate(change);
          if (outcome.action === "conflict") {
            conflicts.push(outcome.conflict);
          } else if (outcome.action === "merged") {
            // 받았지만 합친 로컬 편집이 남았다 — writtenPaths 에 넣지 않아 sync 의 push 가 올린다.
            counts.updated++;
            mergedPaths.push(outcome.path);
          } else if (outcome.action === "written") {
            writtenPaths.push(outcome.path);
            if (restoreIds.has(change.pageId)) {
              counts.restored++;
              restoredPaths.push(outcome.path);
            } else counts.updated++;
          }
          // unchanged(받을 것이 없음 — I5) · skipped(local-first 가 로컬을 지킴)는 받은 것이 아니다.
          // 세지 않고, sync 의 이어지는 push 에서도 빼지 않는다(F-h).
          return {
            path: outcome.path,
            unchanged: outcome.action === "unchanged" || outcome.action === "skipped",
          };
        }
        case "deleted": {
          const outcome = await this.puller.pullDelete(change);
          if (outcome.action === "deleted") counts.deleted++;
          else if (outcome.action === "conflict") conflicts.push(outcome.conflict);
          return { path: outcome.path, unchanged: false };
        }
        default:
          return { unchanged: true };
      }
    };

    // 1차 처리 — 고정 크기 워커 풀(백프레셔). 실패한 변경은 재시도 큐로 모은다.
    const retryQueue: RemoteChange[] = [];
    const firstPass = async (change: RemoteChange): Promise<void> => {
      if (options?.signal?.aborted) return;
      try {
        const outcome = await withDeadline(
          () => applyChange(change),
          this.config.advanced.itemTimeoutMs,
          `pull ${this.stateDb.getByNotionId(change.pageId)?.obsidianPath ?? change.pageId}`,
        );
        applied.add(change);
        const record = this.stateDb.getByNotionId(change.pageId);
        const displayPath = outcome.path ?? record?.obsidianPath ?? change.pageId;
        const op =
          change.type === "created"
            ? ("create" as const)
            : change.type === "deleted"
              ? ("delete" as const)
              : ("update" as const);
        options?.onProgress?.(++pullCompleted, pullTotal, {
          path: displayPath,
          operation: op,
          ...(outcome.unchanged ? { unchanged: true } : {}),
        });
      } catch (error) {
        // 다른 연결 폴더의 자리(ADR-038)는 다시 해도 같다 — 그 자리를 이름으로 알린다.
        if (error instanceof ConnectionBoundaryError) {
          failed.push({ ...toFailure(change, error), path: error.path });
          return;
        }
        retryQueue.push(change);
      }
    };

    // 받은 본문에 실렸는데 감지가 빠뜨린 자식 페이지를 이어 받는다 — 받은 자식의 본문이 또 자식을 실을
    // 수 있어 더 나오지 않을 때까지 되풀이한다. 경로를 좁힌 pull 은 새 페이지를 받지 않는다.
    const pullBodyChildren = async (handle: (change: RemoteChange) => Promise<void>) => {
      if (options?.paths) return;
      for (;;) {
        if (options?.signal?.aborted) return;
        const found = await this.detector.takeUndiscoveredChildren(options?.signal);
        if (found.length === 0) return;
        getLogger().info(
          `[Im-Nobsidian] 감지가 빠뜨린 자식 페이지 ${found.length}건을 부모 본문에서 찾아 받습니다`,
        );
        detected = [...detected, ...found];
        pullTotal += found.length;
        await runPool(await this.puller.orderCreates(found), handle, {
          concurrency: this.config.advanced.concurrency,
          signal: options?.signal,
        });
      }
    };

    await runPool(await this.puller.orderCreates(workItems), firstPass, {
      concurrency: this.config.advanced.concurrency,
      signal: options?.signal,
    });
    await pullBodyChildren(firstPass);

    // 한 번 더 해 보고 실패하면 실패로 남긴다 — 재시도와, 재시도 뒤에 나온 자식에 쓴다.
    const retryPass = async (change: RemoteChange): Promise<void> => {
      try {
        await withDeadline(
          () => applyChange(change),
          this.config.advanced.itemTimeoutMs,
          `pull ${this.stateDb.getByNotionId(change.pageId)?.obsidianPath ?? change.pageId}`,
        );
        applied.add(change);
        const record = this.stateDb.getByNotionId(change.pageId);
        getLogger().info(`[Im-Nobsidian] 재시도 성공: ${record?.obsidianPath ?? change.pageId}`);
      } catch (error) {
        const failure = toFailure(change, error);
        failed.push(failure);
        getLogger().warn(`[Im-Nobsidian] 재시도 실패: ${failure.path}`);
      }
    };

    // 재시도 — 1차와 동일하게 워커 풀로 병렬 실행(기존엔 순차였다). 변경 객체를
    // 그대로 들고 있으므로 경로 문자열로 역매칭하던 취약함이 사라진다.
    if (retryQueue.length > 0) {
      const retryWaitMs = this.config.advanced.retryWaitMs;
      getLogger().info(
        `[Im-Nobsidian] Pull ${retryQueue.length}건 재시도 (${retryWaitMs / 1000}초 후)`,
      );
      await new Promise((r) => setTimeout(r, retryWaitMs));

      await runPool(retryQueue, retryPass, {
        concurrency: this.config.advanced.concurrency,
        signal: options?.signal,
      });
      // 재시도로 받은 부모의 자식 — 여기서 실패하면 다시 재시도하지 않고 실패로 남긴다.
      await pullBodyChildren(retryPass);
    }

    if (!databasesPulled) await pullDatabases();
    // DB 행의 하위 페이지 — 행 본문을 받은 뒤라야 보인다. 재시도는 끝났으므로 실패하면 실패로 남긴다.
    await pullBodyChildren(retryPass);
    return finalize(counts.created, counts.updated, counts.deleted, counts.restored);
  }

  async sync(options?: SyncOptions): Promise<SyncResult> {
    return this.gate.run("sync", () => this.executeSync(options));
  }

  private async executeSync(options?: SyncOptions): Promise<SyncResult> {
    const startTime = Date.now();
    // 받기 · 올리기를 한 번에 돌리므로 진행 항목에 어느 쪽인지 적는다 — 화면이 둘을 가른다.
    const onProgress = options?.onProgress;
    const tagged = (direction: "pull" | "push"): ProgressCallback | undefined =>
      onProgress && ((current, total, item) => onProgress(current, total, { ...item, direction }));
    const pullResult = await this.executePull({ ...options, onProgress: tagged("pull") });
    // dry-run 의 pull 은 충돌을 적지 않는다 — 실제 sync 의 push 처럼 충돌로 남을 노트는 뺀다.
    const conflicted = options?.dryRun
      ? pullResult.conflicts.map((conflict) => conflict.syncRecord.obsidianPath)
      : [];
    // dry-run 의 pull 이 다시 이을 노트 — 실제 sync 는 받으며 먼저 이어 push 가 새로 만들지 않는다.
    const relinked = options?.dryRun ? (pullResult.relinkedPaths ?? []) : [];
    const pushResult = await this.executePush(
      {
        ...options,
        onProgress: tagged("push"),
        paths: options?.paths,
        excludePaths: [...pullResult.writtenPaths, ...conflicted, ...relinked],
      },
      new Set(options?.dryRun ? (pullResult.mergedPaths ?? []) : []),
      options?.dryRun === true && (pullResult.created > 0 || relinked.length > 0),
    );

    return {
      pull: pullResult,
      push: pushResult,
      conflicts: pullResult.conflicts,
      duration: Date.now() - startTime,
    };
  }

  /**
   * 원격까지 본다 — 이번 실행의 원격 기준을 정하므로 다른 작업과 겹치지 않는다. 원격을 훑는 데 분 단위가
   * 걸릴 수 있어 취소를 받는다. 취소하면 {@link OperationAbortedError} 를 던진다.
   */
  async status(options?: StatusOptions): Promise<StatusResult> {
    return this.gate.run("status", () => this.executeStatus(options?.signal));
  }

  private async executeStatus(signal?: AbortLike): Promise<StatusResult> {
    throwIfAborted(signal);
    this.assertConnectionScope();
    this.alignStatePaths();
    this.observation.begin(Date.now());
    const plan = await this.planner.planLocalChanges(await this.vaultFs.listMarkdownFileStats());
    const localChanges = plan.scan.changes;
    const lastSyncAt = this.stateDb.getMeta(LAST_SYNC_META_KEY);
    await this.observation.resolveBotUserId();
    // 상태 확인은 주기가 됐어도 전체 대조하지 않는다 — 볼트를 받지 않아 마쳤다고 적을 수 없고, 확인할
    // 때마다 분 단위를 쓰게 된다. 원격 삭제는 다음 pull 의 전체 대조가 보인다(ADR-027).
    const scan = this.detector.remoteScan({ force: false, deferDue: true });
    const detection = await this.detector.detectRemote(scan, { signal, databases: false });
    const detected = await this.drift.withoutUnchangedRemotes(detection.changes, signal);
    // 다음 pull 이 볼트에서 옮기거나 이름을 바꿀 것(ADR-039 · ADR-040)과 뺀 자리라 받지 않을 새 페이지 — 바꾸지 않고 본다.
    const moves = await this.followRemoteMoves({ dryRun: true }, plan);
    const renames = await this.followRemoteRenames(detected, { dryRun: true });
    const rowRenames = await this.previewRowRenames(detected, signal);
    const exclusions = await this.plannedExclusions(detected);
    const remoteChanges = detected.filter((change) => !exclusions.has(change.pageId));
    const conflictRecords = this.stateDb.getByStatus("conflict");
    throwIfAborted(signal);

    const conflicts: Conflict[] = await this.conflictWorkflow.buildConflictsFromRecords(
      conflictRecords,
      localChanges,
      remoteChanges,
    );
    const lastFullScanAt = this.stateDb.getMeta(LAST_FULL_PULL_META_KEY);

    return {
      localChanges,
      folderMoves: this.planner.folderMoveChanges(plan),
      remoteChanges,
      conflicts,
      conflictRecords,
      pendingOperations: conflictRecords.length,
      lastSyncAt,
      lastFullScanAt,
      remoteScan: remoteScanInfo(scan, lastFullScanAt, this.config.sync.deleteSync),
      remoteMoves: [...moves.moved, ...renames.renamed, ...rowRenames.renamed],
      remoteMoveSkipped: [...moves.skipped, ...renames.skipped, ...rowRenames.skipped],
      remoteExcluded: [...exclusions.values()],
      ...trashedKeptOf(this.trashedKeptFromState()),
    };
  }

  /**
   * 다음 pull 이 Notion 에서 바꾼 제목으로 이름을 바꿀 행 — 바꾸지 않고 본다. 행 이름은 DB 받기가 바꾸므로
   * 페이지 이름 바꾸기({@link followRemoteRenames})에 없다. 판정은 받기와 같다(`retitledRowTarget`).
   */
  private async previewRowRenames(
    changes: readonly RemoteChange[],
    signal?: AbortLike,
  ): Promise<{ renamed: RemoteMove[]; skipped: RemoteMoveSkip[] }> {
    const renamed: RemoteMove[] = [];
    const skipped: RemoteMoveSkip[] = [];
    if (!this.config.sync.renameOnTitleChange) return { renamed, skipped };
    const folders = new Map<string, string>();
    for (const db of [
      ...(this.config.notion.databases ?? []),
      ...parseDiscoveredDbs(this.stateDb.getMeta(DISCOVERED_DBS_META_KEY)),
    ]) {
      if (db.databaseId) folders.set(compactNotionId(db.databaseId), db.localFolder);
    }
    for (const change of changes) {
      throwIfAborted(signal);
      if (change.type !== "modified") continue;
      const record = this.stateDb.getByNotionId(change.pageId);
      if (record?.fileType !== "db-row" || !record.notionParentId) continue;
      if (this.vaultFs.excludesPath?.(record.obsidianPath)) continue;
      const folder = folders.get(compactNotionId(record.notionParentId));
      if (folder === undefined) continue;
      try {
        const page =
          this.detector.discoveredPage(change.pageId) ??
          (await this.notionClient.getPage(change.pageId));
        const target = await this.databaseSyncer.retitledRowTarget(folder, record, page);
        if (target === null) continue;
        if ("reason" in target) skipped.push({ path: record.obsidianPath, reason: target.reason });
        else renamed.push({ from: record.obsidianPath, to: target.to, renamed: true });
      } catch {
        // 미리 보기만 한다 — 읽지 못한 행은 다음 pull 이 받으며 가른다.
      }
    }
    return { renamed, skipped };
  }

  /**
   * 로컬만 본다 — 원격 기준을 정하지 않아 도는 작업과 겹쳐도 된다. 변경은 push 가 쓰는 판정 그대로다
   * (옮긴 노트 · 폴더 포함). 상태 DB 는 바꾸지 않는다.
   */
  async statusLocal(): Promise<StatusResult> {
    this.assertConnectionScope();
    this.alignStatePaths();
    const plan = await this.planner.planLocalChanges(await this.vaultFs.listMarkdownFileStats());
    const conflictRecords = this.stateDb.getByStatus("conflict");
    const lastSyncAt = this.stateDb.getMeta(LAST_SYNC_META_KEY);

    return {
      localChanges: plan.scan.changes,
      folderMoves: this.planner.folderMoveChanges(plan),
      remoteChanges: [],
      conflicts: [],
      conflictRecords,
      pendingOperations: conflictRecords.length,
      lastSyncAt,
      lastFullScanAt: this.stateDb.getMeta(LAST_FULL_PULL_META_KEY),
      ...trashedKeptOf(this.trashedKeptFromState()),
    };
  }

  /**
   * 지난 pull 이 «Notion 휴지통에 있지만 볼트에 남긴» 것으로 적어 둔 노트(deleteSync 꺼짐) — 요청 없이 상태 메타에서 읽는다.
   * 다음 pull 이 다시 확인해 되살린 것은 뺀다.
   */
  private trashedKeptFromState(): string[] | null {
    if (this.config.sync.deleteSync) return null;
    const kept = parseTrashedKept(this.stateDb.getMeta(TRASHED_KEPT_META_KEY));
    if (kept.size === 0) return [];
    // 기록의 id 모양(하이픈 유무)과 상관없이 고른다.
    return this.stateDb
      .getAll()
      .filter((r) => r.notionPageId !== null && kept.has(compactNotionId(r.notionPageId)))
      .map((r) => r.obsidianPath)
      .sort();
  }

  /** 새로 만들 노트의 본문 — 만드는 차례를 정하는 데만 쓴다. 읽지 못한 노트는 빼고(차례만 바뀔 뿐이다). */
  private async newNoteContents(changes: readonly LocalChange[]): Promise<Map<string, string>> {
    const contents = new Map<string, string>();
    for (const change of changes) {
      if (change.type !== "created" || !change.path.toLowerCase().endsWith(".md")) continue;
      try {
        contents.set(change.path, await this.vaultFs.readFile(change.path));
      } catch {
        // 만들 때 다시 읽는다 — 거기서 실패가 알려진다.
      }
    }
    return contents;
  }

  /**
   * 볼트에서 노트 · 폴더의 이름을 바꿨다는 기록 — 플러그인이 볼트의 rename 이벤트로 알린다(S-11).
   *
   * 다음 실행이 옮긴 노트를 추적 레코드와 짝지을 때 쓴다. 이름과 내용을 함께 바꾼 노트는 이
   * 기록 없이는 짝을 찾지 못해, 옛 페이지를 지우고 새 페이지를 만든다.
   */
  recordLocalRename(from: string, to: string, kind: RenameKind): void {
    this.planner.writeRenameHints(recordRenameHint(this.planner.renameHints(), from, to, kind));
  }

  /** 볼트에서 지운 노트 · 폴더 — 그 자리를 새 경로로 적은 힌트를 버린다. */
  recordLocalDelete(path: string): void {
    const hints = this.planner.renameHints();
    if (isEmptyRenameHints(hints)) return;
    this.planner.writeRenameHints(forgetRenameHint(hints, path));
  }

  /**
   * 토큰 · 루트 페이지(DB 모드면 DB)를 읽을 수 있는지 Notion 에 묻는다 — 아무것도 쓰지 않아 동기화와 겹쳐도 된다.
   */
  checkNotionAccess(): Promise<NotionAccessCheck> {
    const { rootPageId, parentMode, databaseId } = this.config.notion;
    return checkNotionAccess(this.notionClient, {
      rootPageId,
      ...(parentMode === "database" && databaseId ? { databaseId } : {}),
    });
  }

  /**
   * 볼트 완결성 검증 — 원격에 있는 것이 볼트에 빠짐없이 있는지 대조한다(R11-B · R12-C).
   *
   * 기존 게이트(해시 일치·repull 바이트 동일·churn 0)는 전부 **멱등성**을 본다. 매번
   * 같은 것을 놓치는 체계적 미발견은 그 게이트를 전부 통과한다 — 실제로 296개 DB 행이
   * 그렇게 침묵 유실됐다. 여기서만 "빠짐없다"를 본다.
   *
   * 대조 대상 database id 는 이 클래스가 조립한다: 설정에 적힌 것 + 디스커버리 캐시가
   * 아는 것 + DB 모드의 루트 DB. 캐시 표현(`discovered_dbs` 메타 키)은 `discovered-databases.ts`
   * 한 곳이 정하고 여기서 조립한다 — 호출부(CLI·E2E)가 그 표현을 각자 다시 해석하지 않게.
   *
   * 페이지(R12-C)는 pull 이 쓴 경로가 아니라 **search 열거**로 대조한다. 페이지는 열거
   * 경로가 둘이고 둘이 같은 집합을 내지 않는 게 애초의 결함이므로(R12-A), 독립된 두 번째
   * 열거와 맞대 봐야 의미가 있다.
   */
  async verifyCompleteness(): Promise<VaultCompletenessReport> {
    // 도는 pull 이 상태 기록을 쓰는 중에 견주면 받는 중인 페이지를 빠진 것으로 본다.
    return this.gate.run("verify", () => this.executeVerifyCompleteness());
  }

  private async executeVerifyCompleteness(): Promise<VaultCompletenessReport> {
    const ids: string[] = [];
    if (isDatabaseMode(this.config)) ids.push(this.config.notion.databaseId!);
    for (const db of this.config.notion.databases ?? []) ids.push(db.databaseId);

    // 캐시가 깨졌으면 설정·볼트 추적분만으로 대조한다(검증 자체는 계속).
    for (const entry of parseDiscoveredDbs(this.stateDb.getMeta(DISCOVERED_DBS_META_KEY))) {
      if (entry.databaseId) ids.push(entry.databaseId);
    }

    const databases = await verifyDatabaseCompleteness(this.notionClient, this.stateDb, {
      databaseIds: ids,
    });

    // 페이지 대조는 페이지 모드에서만 의미가 있다 — DB 모드에는 root 서브트리가 없다.
    const pages = isDatabaseMode(this.config)
      ? null
      : await verifyPageCompleteness(
          this.notionClient,
          this.stateDb,
          this.config.notion.rootPageId,
        );

    return {
      databases,
      pages,
      nestedFolderPages: findNestedFolderPages(this.stateDb.getAll()),
      complete: databases.complete && (pages?.complete ?? true),
    };
  }

  async fetch(): Promise<{
    newPages: number;
    deletedPages: number;
    modifiedPages: number;
    duration: number;
  }> {
    return this.gate.run("fetch", () => this.executeFetch());
  }

  private async executeFetch(): Promise<{
    newPages: number;
    deletedPages: number;
    modifiedPages: number;
    duration: number;
  }> {
    const startTime = Date.now();
    const changes = await this.detector.detectRemoteChanges();
    this.stateDb.setMeta("last_fetch_at", new Date().toISOString());
    return {
      newPages: changes.filter((c) => c.type === "created").length,
      modifiedPages: changes.filter((c) => c.type === "modified").length,
      deletedPages: changes.filter((c) => c.type === "deleted").length,
      duration: Date.now() - startTime,
    };
  }

  /** pull 이 쓴 노트의 Notion 링크를 볼트 링크로 푼다 — 푼 링크 수를 돌려준다. */
  private async resolveNotionLinks(paths: string[]): Promise<number> {
    return resolveNotionLinks(
      this.stateDb,
      this.vaultFs,
      paths,
      async (pageId) => this.notionClient.extractTitle(await this.notionClient.getPage(pageId)),
      (blockIds) => readBlockAnchors(this.notionClient, blockIds),
      (path, source) => this.noteLinks.linkTo(path, source),
      (pageId, content) => this.localForms.restore(pageId, content),
    );
  }

  // ──────────────────────────────────────────────────────────────────────────
  // 충돌 해소 · 변경 살펴보기 — 규칙은 ConflictWorkflow · ChangeInspector 가 갖는다. 여기는 공개
  // API 로 이어 주고, 해소 · 되돌리기는 다른 작업과 겹치지 않게 돌린다(S-09).
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * 해소 대상 충돌 목록 — 원격 본문을 pull 과 같은 파이프라인으로 렌더해 담는다. 렌더가 첨부를 볼트에
   * 내려받고 경로를 고르므로 다른 작업과 겹치지 않게 돌린다 — 도는 sync 와 같은 첨부 · 경로를 두고 다툰다.
   */
  async listConflicts(): Promise<Conflict[]> {
    return this.gate.run("resolve", () => this.conflictWorkflow.listConflicts());
  }

  /**
   * 추적 파일의 현재 원격 본문을 pull 과 같은 변환으로 렌더한다 — 표시 전용이라 첨부를 내려받지
   * 않는다. 추적되지 않았거나 원격 페이지가 없으면 null.
   */
  async renderRemoteSnapshot(path: string): Promise<string | null> {
    return this.inspector.renderRemoteSnapshot(path);
  }

  /** 로컬 변경 하나의 두 글 — 지난 동기화 때의 글과 지금 볼트의 글. 표시 전용이라 잠그지 않는다. */
  async localChangeDiff(change: LocalChange): Promise<ChangeDiff> {
    return this.inspector.localChangeDiff(change);
  }

  /** 원격 변경 하나의 두 글 — 지난 동기화 때의 글과 Notion 의 지금 글. 표시 전용이라 잠그지 않는다. */
  async remoteChangeDiff(change: RemoteChange): Promise<ChangeDiff> {
    return this.inspector.remoteChangeDiff(change);
  }

  /** 해소할 게 남지 않은 충돌 레코드를 `synced` 로 되돌리고, 되돌린 경로를 반환한다. */
  clearStaleConflicts(conflicts: readonly Conflict[]): string[] {
    return this.gate.runSync("resolve", () => this.conflictWorkflow.clearStaleConflicts(conflicts));
  }

  /** 단일 충돌을 사용자가 고른 선택지(local/remote/merge/duplicate)로 해소 + Notion 전파. */
  async resolveConflict(conflict: Conflict, choice: ResolutionChoice): Promise<ResolutionResult> {
    return this.gate.run("resolve", () => this.conflictWorkflow.resolveConflict(conflict, choice));
  }

  /** 단일 충돌을 전략(manual/local-first/remote-first/duplicate)으로 해소 + Notion 전파. */
  async resolveConflictByStrategy(
    conflict: Conflict,
    strategy: ConflictStrategy,
  ): Promise<ResolutionResult> {
    return this.resolveConflict(conflict, choiceForStrategy(conflict, strategy));
  }

  /** 여러 충돌을 동일 전략으로 일괄 해소 + Notion 전파. 하나를 올리지 못해도 나머지를 푼다. */
  async resolveAllConflicts(
    conflicts: Conflict[],
    strategy: ConflictStrategy,
  ): Promise<ResolutionResult[]> {
    return this.gate.run("resolve", () =>
      this.conflictWorkflow.resolveAllConflicts(conflicts, strategy),
    );
  }

  /**
   * 로컬 변경 하나를 지난 동기화 때의 글로 되돌린다 — Git 의 `restore` 와 같다. Notion 은 건드리지
   * 않는다. 되돌릴 원본이 없는 것은 이유와 함께 거절한다.
   */
  async discardLocalChange(path: string): Promise<void> {
    return this.gate.run("discard", () => this.inspector.discardLocalChange(path));
  }

  /**
   * 동기화가 옮긴 폴더를 가리키는 사용자 `.base` 의 폴더 필터 — 말없이 고치지 않고 고칠지 묻는다. 없으면 빈 목록.
   */
  userBaseFilterFixes(): UserBaseFilterFix[] {
    return pendingUserBaseFilterFixes(this.stateDb);
  }

  /** {@link userBaseFilterFixes} 를 물은 답대로 — 고치면 고친 `.base` 경로. 어느 쪽이든 다시 묻지 않는다. */
  async resolveUserBaseFilterFixes(accept: boolean): Promise<string[]> {
    return this.gate.run("base-filters", () =>
      resolveUserBaseFilterFixes(this.vaultFs, this.stateDb, accept),
    );
  }

  /**
   * 볼트에서 만든 노트 폴더를 Notion DB 로 올릴 준비 — frontmatter · `.base` 로 사이드카를 써 둔다(#75).
   * Notion 에는 쓰지 않는다. 다음 push 가 DB 를 만들고 노트를 행으로 올린다(ADR-036 · ADR-037).
   *
   * @param configDir Obsidian 설정 폴더 — 속성 타입(`types.json`)을 읽는다.
   */
  async prepareFolderDatabase(folder: string, configDir?: string): Promise<FolderDatabaseReport> {
    return this.gate.run("prepare-database", () =>
      prepareFolderDatabase(this.vaultFs, this.stateDb, folder, {
        databaseId: randomUUID(),
        ...(configDir === undefined ? {} : { configDir }),
      }),
    );
  }

  /** 충돌 미리보기용 줄 비교(로컬 vs 원격). 해소 없이 표시 전용. */
  generateConflictDiff(conflict: Conflict): string {
    return this.conflictWorkflow.generateConflictDiff(conflict);
  }
}

/** 이번 push 에 옮기거나 지우는 노트의 경로(옮긴 곳 · 옮기기 전) — 준비한 폴더의 변환이 다음 push 로 미룬다. */
function leavingPaths(changes: readonly LocalChange[]): Set<string> {
  return new Set(
    changes
      .filter((c) => c.type === "deleted" || c.type === "moved")
      .flatMap((c) => [c.path, ...(c.movedFrom ? [c.movedFrom] : [])]),
  );
}

/** 로컬 변경을 Notion 에 반영하는 일 — 진행 표시 · 결과 수 · 실패가 같은 이름을 쓴다. */
function pushOperationOf(change: LocalChange): ProgressItem["operation"] {
  switch (change.type) {
    case "created":
      return "create";
    case "deleted":
      return "delete";
    case "moved":
      return "move";
    case "modified":
      return "update";
  }
}

/** 결과에 싣는 «Notion 휴지통에 있지만 볼트에 남긴 노트» — 없으면 싣지 않는다. */
function trashedKeptOf(paths: readonly string[] | null): { remoteTrashed?: readonly string[] } {
  return paths && paths.length > 0 ? { remoteTrashed: paths } : {};
}

/**
 * 부모 페이지마다 하위 페이지 — 볼트의 폴더에서 올린 노트 · 폴더. Notion 은 이것을 부모 본문의 하위 페이지 블록으로 보이고, 새
 * 볼트는 링크 줄로 받는다. 제목은 파일 · 폴더 이름이다 — 받으면 달라지는지만 가르면 된다.
 */
function childPagesByParent(records: readonly SyncRecord[]): Map<string, ChildTag[]> {
  const byParent = new Map<string, ChildTag[]>();
  for (const record of records) {
    if (!record.notionPageId || !record.notionParentId || record.fileType === "db-row") continue;
    const id = compactNotionId(record.notionPageId);
    const name = record.obsidianPath.replace(/\/$/, "").split("/").pop()!.replace(/\.md$/i, "");
    const parent = compactNotionId(record.notionParentId);
    const list = byParent.get(parent) ?? [];
    list.push({
      kind: "page",
      id,
      title: name,
      tag: `<page url="https://www.notion.so/${id}">${name}</page>`,
    });
    byParent.set(parent, list);
  }
  return byParent;
}
