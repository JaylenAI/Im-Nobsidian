import type { PageObjectResponse } from "@notionhq/client/build/src/api-endpoints.js";
import { Sema } from "async-sema";
import { vaultBookmarks } from "../converter/bookmark.js";
import {
  anchorBlockId,
  anchorBlockOf,
  anchoredWikilinkTargets,
  flattenBlockTree,
  splitAnchor,
  type AnchorBlock,
  type AnchorLookup,
} from "../converter/anchor-links.js";
import { obsidianToNotionEnhanced } from "../converter/enhanced-md-converter.js";
import { encodeMarkerTarget } from "../converter/marker-url.js";
import {
  replaceMissingUnknownTags,
  unknownTagFallbacks,
} from "../converter/unknown-tag-fallback.js";
import { nfmToBlocks, type NfmBlock } from "../converter/nfm-to-blocks.js";
import type { ConversionPipeline } from "../converter/pipeline.js";
import type { NotionClient } from "../notion/client.js";
import type { PropertyMapper, UploadedFile } from "../notion/property-mapper.js";
import type { IStateDB } from "../state/state-db-interface.js";
import { BASE_SUFFIX, SIDECAR_SUFFIX } from "../constants/paths.js";
import type { Config } from "../types/config.js";
import type { ConversionResult, DeferredCode } from "../types/convert.js";
import type {
  FailedOperation,
  FileType,
  LocalChange,
  PlacementChange,
  OverLimitSkip,
  ReadOnlySkip,
  SyncRecord,
} from "../types/sync.js";
import { parseFrontmatter, snapshotFrontmatter } from "../utils/frontmatter.js";
import { computeHash } from "../utils/hash.js";
import { compactNotionId, notionIdsEqual } from "../utils/id.js";
import { getLogger } from "../utils/logger.js";
import { wikilinkTitleFromPath } from "../utils/wikilink-title.js";
import { loadCreatedDatabases } from "./database-creator.js";
import { loadLinkedDbMap } from "./discovered-databases.js";
import { DbBaseFiles } from "./db-base-files.js";
import {
  folderContainer,
  isFolderNotePath,
  isFolderRecord,
  parentFolderOf,
  type FolderLookup,
} from "./folder-container.js";
import { loadPreparedDatabases, setPreparedDatabase } from "./folder-database.js";
import type { FolderPlacement } from "./folder-placement.js";
import type { ImageHandler } from "./image-handler.js";
import { ARCHIVED_KEY, isDecorationKey } from "../notion/decoration-values.js";
import { PageDecorations } from "./page-decorations.js";
import { fileUrlOfBlock, notionFileIdOf } from "../utils/notion-file-url.js";
import {
  folderFileIdsOf,
  folderFilesInNote,
  forgetFolderFileId,
  isFolderFileBlock,
} from "./folder-files.js";
import type { UploadedMedia } from "./uploaded-media.js";
import type { InterruptedSyncRecovery } from "./interrupted-sync.js";
import { fillDeferredCode } from "./deferred-code.js";
import {
  deferSyncedReferences,
  fillSyncedReferences,
  type DeferredSyncedRef,
} from "./deferred-synced-ref.js";
import { moveOrigin } from "./local-moves.js";
import type { PendingFolderMove } from "./local-planner.js";
import {
  explicitTitle,
  extractAliases,
  extractTitle,
  noteTitle,
  titleAfterMove,
  titleMayChange,
  titleProperty,
} from "./note-title.js";
import { hasUnsentEnds, RemoteBodyChangedError } from "./body-guard.js";
import { replacePageBody } from "./page-body.js";
import { isDatabaseMode, rowDatabaseOf } from "./parent-mode.js";
import { remotePresence } from "./remote-deletion.js";
import { addPendingDatabases } from "./remote-scan.js";
import {
  refuseUnpulledBody,
  refuseUnpulledDeletion,
  type RemoteDrift,
  type RemoteDriftChecker,
} from "./remote-drift.js";
import { UpdateJournal } from "./update-journal.js";
import { editorOf, remoteBodyFingerprint, type RemotePageStamp } from "./remote-observation.js";
import { columnsAddedByMove } from "./row-move-columns.js";
import { sendWithinLimits } from "./property-limits.js";
import { diffRowProperties, withUnsentProperties } from "./row-properties.js";
import type { RowSchemaCache } from "./row-schema-cache.js";
import { dataSourceIdOf } from "./schema-ledger.js";
import type { RunObservation } from "./run-observation.js";
import type { NoteLinks } from "./note-links.js";
import type { VaultFS } from "./vault-fs.js";

/** DB 행을 보낼 때 견줄 기준 — 속성 · 제목 · 본문(null 이면 모름: 본문을 보낸다). */
interface RowState {
  readonly properties: Readonly<Record<string, unknown>>;
  readonly title: string;
  readonly body: string | null;
}

/** 본문 교체 결과 — 미디어를 블록으로 바꾸는 단계가 이어받는다. */
interface PushedBody {
  /** 바꾼 뒤 원격 본문의 지문({@link remoteBodyFingerprint}). 블록 방식으로 보냈으면 null. */
  readonly fingerprint: string | null;
  /** 보내는 사이 Notion 에서 더한 글이 남아 있다 — 다음 pull 이 받아야 한다({@link hasUnsentEnds}). */
  readonly unseenEdit: boolean;
  /** 그대로 둔 미디어 — 올린 미디어 기록에 다시 적는다. */
  readonly kept: readonly UploadedMedia[];
  /** 보낸 본문 — 남은 자리표시자만 올린다. */
  readonly sent: string;
  /** 본문을 쓴 뒤 붙일 동기화 블록 참조({@link deferSyncedReferences}). */
  readonly syncedRefs: readonly DeferredSyncedRef[];
  /** 보내지 않은 참조 안의 글 — 그 안의 첨부는 올리지 않는다. */
  readonly syncedRefText: string;
}

/**
 * push 가 만든 페이지 · 행. `markdown` 은 본문으로 보낸 markdown — 블록으로 보냈으면 null.
 * 동기화 블록 참조는 보내지 않고 만든 뒤 붙인다({@link deferSyncedReferences}).
 */
interface CreatedPage {
  readonly page: PageObjectResponse;
  readonly markdown: string | null;
  readonly syncedRefs: readonly DeferredSyncedRef[];
  readonly syncedRefText: string;
}

/** 페이지의 속성(`page.properties`) — 없으면 빈 객체. */
function pagePropertiesOf(page: PageObjectResponse): Record<string, unknown> {
  return (page as unknown as { properties?: Record<string, unknown> }).properties ?? {};
}

/**
 * 로컬 변경을 Notion 에 올린다(push) — 새 노트는 페이지 · 행으로 만들고, 고친 노트는 본문과 제목 ·
 * 속성을 보내고, 옮긴 노트 · 폴더는 부모와 제목을 바꾸고, 지운 노트는 휴지통으로 보낸다.
 *
 * 덮어쓰거나 지우기 전에 pull 하지 않은 Notion 편집이 없는지 본다(N-05). 충돌 해소도 고른 결과를
 * 여기로 올린다({@link pushUpdate} · {@link pushCreate}).
 */
export class PagePusher {
  private decorationsCache?: PageDecorations;
  private get decorations(): PageDecorations {
    return (this.decorationsCache ??= new PageDecorations(this.notionClient, this.imageHandler));
  }

  constructor(
    private readonly config: Config,
    private readonly stateDb: IStateDB,
    private readonly notionClient: NotionClient,
    private readonly vaultFs: VaultFS,
    private readonly pipeline: ConversionPipeline,
    private readonly imageHandler: ImageHandler,
    private readonly rowSchemas: RowSchemaCache,
    private readonly observation: RunObservation,
    private readonly drift: RemoteDriftChecker,
    private readonly placement: FolderPlacement,
    private readonly recovery: InterruptedSyncRecovery,
    private readonly noteLinks: NoteLinks,
  ) {
    this.journal = new UpdateJournal(stateDb);
  }

  /** 이번 실행에서 relation 을 보내지 못한 행 — 대상 노트가 아직 Notion 에 없었다. */
  private readonly unsentRelations = new Set<string>();
  /** 본문을 쓰다 끊긴 노트를 다음 실행이 알게 — {@link UpdateJournal}. */
  private readonly journal: UpdateJournal;

  /** 이번 실행에서 페이지 ↔ 행 · 다른 DB 의 행이 된 노트({@link takePlacementChanges}). */
  private readonly placementChanges: PlacementChange[] = [];

  /**
   * 우리 쓰기의 결과로 Notion 이 고친 페이지 — 다음 pull 이 내용으로 확인하게 본 기록에서 편집자 · 본 때를
   * 지운다. 같은 토큰(봇)의 같은 분 안 쓰기라 그대로 두면 pull 은 «우리가 쓴 그대로» 로 보고 받지 않는다
   * (ADR-017). relation 을 보내면 가리킨 행의 반대쪽 relation 이, 행을 만들면 그 행의 수식 · ID 가 바뀐다.
   */
  private markRemoteUnverified(pageIds: readonly string[]): void {
    const databases: string[] = [];
    for (const pageId of new Set(pageIds)) {
      const target = this.stateDb.getByNotionId(pageId);
      if (!target?.notionLastEdited) continue;
      this.stateDb.setRemoteObservation(target.id, {
        lastEdited: target.notionLastEdited,
        lastEditedBy: null,
        seenAt: null,
      });
      if (target.fileType === "db-row" && target.notionParentId) {
        databases.push(target.notionParentId);
      }
    }
    // 바뀐 것만 찾는 pull 은 원격이 그대로인 DB 를 조회하지 않는다. 읽기 전용 속성만 고쳐 보낸 것이 없으면 행도 DB 도
    // 그대로라, 대기에 올리지 않으면 이 표시를 다음 전체 대조까지 읽지 못한다(실측 2026-10-28).
    addPendingDatabases(this.stateDb, databases);
  }

  /** 이번 실행에서 볼트의 값을 올리지 않은 읽기 전용 속성 — 노트 경로별. */
  private readonly readOnlySkips = new Map<string, string[]>();

  /** 올리지 않은 읽기 전용 속성을 꺼낸다(목록은 비운다). */
  takeReadOnlySkips(): ReadOnlySkip[] {
    const skips = [...this.readOnlySkips]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, properties]) => ({ path, properties }));
    this.readOnlySkips.clear();
    return skips;
  }

  /** 이번 실행에서 개수 한도를 넘어 올리지 않은 속성 — 노트 경로별. */
  private readonly overLimitSkips = new Map<string, OverLimitSkip["properties"]>();

  /** 개수 한도를 넘어 올리지 않은 속성을 꺼낸다(목록은 비운다). */
  takeOverLimitSkips(): OverLimitSkip[] {
    const skips = [...this.overLimitSkips]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, properties]) => ({ path, properties }));
    this.overLimitSkips.clear();
    return skips;
  }

  /** 한도를 넘어 보내지 않은 속성을 적고 그 이름을 돌려준다. */
  private noteOverLimit(path: string, overLimit: OverLimitSkip["properties"]): string[] {
    if (overLimit.length > 0) this.overLimitSkips.set(path, overLimit);
    else this.overLimitSkips.delete(path);
    return overLimit.map(({ name }) => name);
  }

  /**
   * dry-run 이 알릴 읽기 전용 속성 — 실제 push 처럼 볼트에서 바꾼 행 속성(새 행은 모든 속성) 가운데 Notion 이 값을
   * 정하는 것. 원격은 읽지 않고 지난 동기화 사본과 견준다 — 원격도 바뀌었으면 실제 push 와 다를 수 있다. 사본이
   * 없거나 frontmatter · 스키마를 읽지 못하면 그 노트는 건너뛴다(실제 push 가 이유와 함께 알린다).
   */
  async previewReadOnlySkips(
    changes: readonly LocalChange[],
  ): Promise<{ skips: ReadOnlySkip[]; nothingSent: string[] }> {
    const skips: ReadOnlySkip[] = [];
    const nothingSent: string[] = [];
    for (const change of changes) {
      const row = this.previewRow(change);
      if (!row) continue;
      try {
        const current = parseFrontmatter(await this.vaultFs.readFile(change.path));
        const { changed, cleared } = diffRowProperties(row.base, current.data);
        const mapper = await this.rowSchemas.mapperFor(row.databaseId);
        const keys = [...Object.keys(changed), ...cleared];
        const readOnly = mapper.readOnlyKeys(withoutDecorations(keys));
        if (readOnly.length === 0) continue;
        skips.push({ path: change.path, properties: readOnly });
        // 고친 행에서 바뀐 것이 읽기 전용 속성뿐이면 실제 push 도 보낼 것이 없다(pushRowUpdate) — 고침으로 세지 않는다.
        if (
          change.type === "modified" &&
          row.baseBody === current.body &&
          keys.every((key) => readOnly.includes(key))
        ) {
          nothingSent.push(change.path);
        }
      } catch {
        continue;
      }
    }
    return { skips: skips.sort((a, b) => a.path.localeCompare(b.path)), nothingSent };
  }

  /**
   * dry-run 이 알릴, 실제 push 가 원격을 보고 거절할 고침 · 지움 — {@link pushUpdate} · {@link pushDelete} 와 같은
   * 판정이다(Notion 에서 지운 페이지 · pull 하지 않은 Notion 편집). 원격을 읽기만 하고 상태 DB 는 바꾸지 않는다 —
   * 실제 push 는 지운 페이지를 충돌로 남기지만 dry-run 은 이유만 보인다. 원격을 읽지 못했으면 그 실패를 보인다.
   *
   * 옮김은 보지 않는다 — 옮기는 노트는 옮길 자리 판정을 먼저 받는다(S-11).
   */
  async previewRemoteRefusals(changes: readonly LocalChange[]): Promise<FailedOperation[]> {
    const refused: FailedOperation[] = [];
    for (const change of changes) {
      const operation =
        change.type === "modified" ? "update" : change.type === "deleted" ? "delete" : null;
      if (operation === null) continue;
      if (operation === "delete" && !this.config.sync.deleteSync) continue;
      const record = this.stateDb.getByPath(change.path);
      if (!record?.notionPageId) continue;
      try {
        if (operation === "update") await this.previewUpdate(change.path, record);
        else await this.previewDelete(change.path, record);
      } catch (error) {
        refused.push({
          path: change.path,
          operation,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return refused;
  }

  /** 실제 고침이 원격을 보고 거절하면 그 오류를 던진다({@link pushUpdate} · {@link pushRowUpdate}). */
  private async previewUpdate(path: string, record: SyncRecord): Promise<void> {
    const presence = await remotePresence(this.notionClient, record.notionPageId!);
    if (presence.kind !== "alive") throw new Error(trashedPageRefusal(path));
    if (this.drift.overwritesRemote(record, false)) return;
    const content = await this.vaultFs.readFile(path);
    if (this.drift.interruptedOwnWrite(record, presence.page, content)) return;
    if (rowDatabaseOf(this.config, record)) {
      // 행은 본문을 고쳤을 때만 원격 본문 편집을 거절한다 — 속성만 고친 행은 그 속성만 보낸다.
      const base = this.baseRowState(record);
      let body: string;
      try {
        body = parseFrontmatter(content).body;
      } catch {
        return; // 실제 push 가 frontmatter 를 읽지 못한 이유로 알린다
      }
      if (base?.body != null && base.body === body) return;
    }
    refuseUnpulledBody(await this.drift.remoteDrift(record, presence.page), path);
  }

  /** 실제 지움이 원격을 보고 거절하면 그 오류를 던진다({@link pushDelete}). 이미 사라진 원격은 추적만 놓는다. */
  private async previewDelete(path: string, record: SyncRecord): Promise<void> {
    const presence = await remotePresence(this.notionClient, record.notionPageId!);
    if (presence.kind !== "alive" || this.drift.overwritesRemote(record, false)) return;
    refuseUnpulledDeletion(await this.drift.remoteDrift(record, presence.page), path);
  }

  /** dry-run 이 견줄 행 — 새 행은 기준 없이, 고친 행은 지난 동기화 사본과. 행이 아니거나 사본이 없으면 null. */
  private previewRow(change: LocalChange): {
    databaseId: string;
    base: Readonly<Record<string, unknown>> | null;
    baseBody: string | null;
  } | null {
    if (change.type === "created") {
      const databaseId = this.placement.newRowDatabaseOf(change.path);
      return databaseId ? { databaseId, base: null, baseBody: null } : null;
    }
    if (change.type !== "modified") return null;
    const record = this.stateDb.getByPath(change.path);
    const databaseId = record ? rowDatabaseOf(this.config, record) : null;
    const base = record && databaseId ? this.baseRowState(record) : null;
    return databaseId && base ? { databaseId, base: base.properties, baseBody: base.body } : null;
  }

  /**
   * 보내지 않은 속성을 알린다. 읽기 전용 속성은 경고로 따로 모은다 — 다음 pull 이 볼트의 값을 Notion 값으로 되돌리니
   * 고친 사람이 알아야 한다. 나머지(DB 에 없는 속성 · 변환 불가 …)는 예전처럼 정보 로그다.
   */
  private reportUnsent(
    path: string,
    mapper: PropertyMapper,
    skipped: readonly string[],
    what: string,
  ): void {
    const unsent = withoutDecorations(skipped);
    const readOnly = mapper.readOnlyKeys(unsent);
    if (readOnly.length > 0) {
      this.readOnlySkips.set(path, readOnly);
      // 결과(`readOnlySkipped`)로 화면이 알린다 — 경고 로그까지 내면 같은 말이 두 번 나온다.
      getLogger().info(
        `[Im-Nobsidian] 읽기 전용 속성 ${readOnly.length}개는 Notion 이 값을 정해 올리지 않음 — 다음 pull 이 ` +
          `Notion 값으로 되돌린다: ${path} — ${readOnly.join(", ")}`,
      );
    } else {
      this.readOnlySkips.delete(path);
    }
    const others = unsent.filter((key) => !readOnly.includes(key));
    if (others.length > 0) {
      // 결과에 싣지 않는 것이라 경고로 알린다 — 정보 로그는 CLI 가 기본으로 숨긴다.
      getLogger().warn(
        `[Im-Nobsidian] ${what} ${others.length}개는 보내지 않음(DB 에 없는 속성 · 비울 수 없는 속성 · ` +
          `변환 불가): ${path} — ${others.join(", ")}`,
      );
    }
  }

  /** relation 을 보내지 못한 행을 꺼낸다(목록은 비운다). */
  takeUnsentRelations(): string[] {
    const paths = [...this.unsentRelations].sort();
    this.unsentRelations.clear();
    return paths;
  }

  async pushCreate(path: string): Promise<void> {
    // 멱등성/원자성: 이전 시도가 페이지 생성까지는 성공해 notionPageId 가 이미
    // 매핑돼 있으면(이미지 업로드 실패·크래시·인-런 재시도 등) 새 페이지를 또
    // 만들지 않고 업데이트 경로로 위임한다 → 고아 페이지·중복 생성 방지.
    const existingRecord = this.stateDb.getByPath(path);
    if (existingRecord?.notionPageId) {
      await this.pushUpdate(path);
      return;
    }

    const rowDatabaseId = this.placement.newRowDatabaseOf(path);
    if (rowDatabaseId) {
      await this.pushCreateRow(path, rowDatabaseId);
      return;
    }

    const content = await this.vaultFs.readFile(path);
    const parentId = await this.placement.resolveNotionParent(path);

    const selectedPath = this.pipeline.selectPath(content);
    if (selectedPath === "block-api") {
      getLogger().warn(
        `[Im-Nobsidian] "${path}" contains block-api features (inline-db/column) — converted with reduced fidelity in v0.1.0`,
      );
    }

    const conversionResult = this.pipeline.convertToNotion(content, {
      direction: "push",
      path: selectedPath,
      filePath: path,
      parentMode: this.config.notion.parentMode,
      anchors: await this.anchorLookup(content, null, path),
    });
    // 제목은 frontmatter `title` 이 먼저다 — 갱신(changedPageTitle) · 이동(titleAfterMove)과 같은
    // 규칙이어야 만든 뒤 첫 갱신에서 제목이 뒤집히지 않는다. 행도 같다(pushRowUpdate).
    const title = noteTitle(conversionResult.properties, path);

    // I12 WAL(쓰기-우선): 페이지를 만들기 전에 자리표시 state(notion_page_id=null) +
    // pending_operations(create) 를 먼저 기록한다. 생성 요청이 적용됐는데 응답이 유실되거나
    // (timeout) 프로세스가 죽어 매핑 기록 전에 중단되면, 다음 push 시작 시 recoverInterruptedPushOps
    // 가 부모에서 제목으로 고아 페이지를 찾아 입양하므로 중복 페이지 생성을 차단한다.
    const placeholder = this.stateDb.upsert({
      obsidianPath: path,
      notionPageId: null,
      notionParentId: parentId,
      contentHash: "",
      notionLastEdited: null,
      localLastModified: new Date().toISOString(),
      syncDirection: "both",
      fileType: isFolderNotePath(path) ? "folder-note" : "file",
      status: "pending",
      baseSnapshot: null,
      localMtime: null,
      localFileSize: null,
    });
    // 인-런 재시도 시 같은 state 에 대한 op 중복 기록을 막는다(기존 미완료 op 재사용).
    const existingOp = this.stateDb.getIncompleteOpByState(placeholder.id, "create");

    // 미완료 op 가 남아 있다 = 앞선 시도의 생성 요청이 적용됐는지 모른다(S-07 — 클라이언트는
    // 모호한 실패에서 생성 요청을 다시 보내지 않는다). 다시 만들기 전에 부모에서 제목으로
    // 찾아 입양한다. 목록을 읽지 못하면 던져서 이 항목만 실패로 남긴다 — 중복보다 낫다.
    if (existingOp) {
      const orphan = await this.recovery.findChildPageByTitle(parentId, title);
      if (orphan) {
        this.recovery.adoptOrphanPage(path, orphan.id, parentId, placeholder);
        this.stateDb.markPendingCompleted(existingOp.id);
        getLogger().info(`[Im-Nobsidian] 앞선 생성 요청이 적용돼 있었음 — 페이지 입양: ${path}`);
        await this.pushUpdate(path);
        return;
      }
    }

    const walOpId =
      existingOp?.id ??
      this.stateDb.recordPendingOperation({
        syncStateId: placeholder.id,
        operation: "create",
        direction: "push",
        payload: JSON.stringify({ path, parentId, title }),
      });

    const created = await this.pushCreatePage(
      parentId,
      "page",
      title,
      conversionResult.content,
      conversionResult.properties,
      { path, frontmatter: conversionResult.properties },
    );
    const { page } = created;

    // 페이지 생성 직후 매핑을 먼저 기록(전이 상태 pending). 이후 이미지 업로드 등이
    // 실패해도 이 레코드 덕에 다음 시도는 pushCreate(중복) 가 아니라 pushUpdate 로
    // 이어진다. contentHash 를 비워 변경감지가 "미완료 → 재푸시 필요"로 인식하게 한다.
    const mapping = this.stateDb.upsert({
      obsidianPath: path,
      notionPageId: page.id,
      notionParentId: parentId,
      contentHash: "",
      ...this.observation.fieldsOf(page, null),
      localLastModified: new Date().toISOString(),
      syncDirection: "both",
      fileType: isFolderNotePath(path) ? "folder-note" : "file",
      status: "pending",
      baseSnapshot: null,
      localMtime: null,
      localFileSize: null,
    });

    const settled = await this.finishCreatedPage(mapping.id, created, conversionResult, path);

    const hash = computeHash(content);
    const fileStat = await this.vaultFs.getFileStat(path);

    this.stateDb.transaction(() => {
      this.stateDb.upsert({
        obsidianPath: path,
        notionPageId: page.id,
        notionParentId: parentId,
        contentHash: hash,
        ...this.observation.fieldsOf(settled.page, settled.bodyFingerprint),
        localLastModified: new Date().toISOString(),
        syncDirection: "both",
        fileType: isFolderNotePath(path) ? "folder-note" : "file",
        status: "synced",
        baseSnapshot: Buffer.from(content, "utf-8"),
        localMtime: fileStat?.mtime ?? null,
        localFileSize: fileStat?.size ?? null,
      });

      const aliases = extractAliases(conversionResult.properties);
      this.stateDb.upsertWikilink({
        obsidianPath: path,
        notionPageId: page.id,
        title: extractTitle(path),
        aliases,
      });

      this.stateDb.storePreserveMarkers(path, conversionResult.preserveMarkers);
    });

    // 생성·매핑·이미지·최종 synced 까지 모두 끝났으므로 WAL 을 완료 처리한다.
    this.stateDb.markPendingCompleted(walOpId);
  }

  /**
   * 올릴 페이지를 읽는다. Notion 에서 지웠으면(휴지통 · 보관 · 없음) 충돌로 남기고 던진다.
   *
   * 지운 것을 알아채는 것은 deleteSync 를 켠 pull 의 전체 대조뿐이다. 꺼 두면 지운 페이지를 계속 고쳐
   * 보내다 Notion 의 영어 오류(«This page is in the trash») 로 매번 실패했고, 사용자가 고를 길이
   * 없었다. 충돌이면 해결에서 로컬 유지(새 페이지로 다시 만들기)와 원격 유지(볼트에서 지우기) 가운데
   * 고른다 — 어느 쪽도 묻지 않고 하지 않는다.
   */
  /**
   * 파일 속성이 가리키는 볼트 첨부를 올린다 — 못 올린 첨부가 섞인 값은 매퍼가 보내지 않는다(남은 원격 파일을 지우지 않게).
   */
  private async uploadsFor(
    mapper: PropertyMapper,
    changed: Readonly<Record<string, unknown>>,
    path: string,
  ): Promise<Map<string, UploadedFile>> {
    const uploads = new Map<string, UploadedFile>();
    for (const target of mapper.localFileTargets(changed)) {
      try {
        uploads.set(target, await this.imageHandler.uploadNoteAttachment(target, path));
      } catch (error) {
        getLogger().warn(
          `[Im-Nobsidian] 파일 속성의 첨부를 올리지 못해 그 속성은 보내지 않음 (${path}): ${target} — ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return uploads;
  }

  /**
   * 노트의 제목 · 블록 링크(`[[노트#제목]]`)가 가리키는 페이지의 블록을 읽어 둔다 — 변환은 기다리지 않는다
   * (anchor-links). 맨 위 블록에서 모두 찾으면 거기서 멈추고, 못 찾은 앵커가 있으면 콜아웃 · 토글 · 목록 자식까지 읽는다.
   * 그런 링크가 없으면 읽지 않는다. 읽지 못한 페이지의 링크는 예전처럼 간다.
   *
   * @param selfPageId 이 노트의 페이지 — `[[#제목]]` 의 대상. 새로 만드는 노트는 아직 없다(그 링크는 push 뒤 패스가 다시 보낸다 — `push-link-pass`).
   */
  private async anchorLookup(
    content: string,
    selfPageId: string | null,
    path: string,
  ): Promise<AnchorLookup | undefined> {
    const pages = new Map<string, string[]>();
    for (const target of anchoredWikilinkTargets(content)) {
      const { note, anchor } = splitAnchor(target)!;
      const pageId =
        note === "" ? selfPageId : (this.noteLinks.resolve(note, path)?.notionPageId ?? null);
      if (!pageId) continue;
      const key = compactNotionId(pageId);
      pages.set(key, [...(pages.get(key) ?? []), anchor]);
    }
    if (pages.size === 0) return undefined;
    const blocks = new Map<string, AnchorBlock[]>();
    for (const [pageId, anchors] of pages) {
      try {
        const top = (await this.notionClient.fetchAllChildren(pageId)).map(anchorBlockOf);
        blocks.set(pageId, top);
        if (anchors.every((anchor) => anchorBlockId(top, anchor) !== null)) continue;
        // 하나라도 읽지 못하면 던진다 — 그때는 맨 위 블록으로 찾은 것만 쓴다
        blocks.set(
          pageId,
          flattenBlockTree(await this.notionClient.getBlockTree(pageId)).map(anchorBlockOf),
        );
      } catch (error) {
        getLogger().debug(
          `[Im-Nobsidian] 제목 링크의 대상 페이지 블록을 읽지 못함 (${pageId}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return {
      selfPageId,
      blockOf: (pageId, anchor) => anchorBlockId(blocks.get(compactNotionId(pageId)) ?? [], anchor),
    };
  }

  private async livePage(record: SyncRecord): Promise<PageObjectResponse> {
    const presence = await remotePresence(this.notionClient, record.notionPageId!);
    if (presence.kind === "alive") return presence.page;
    this.stateDb.updateStatus(record.id, "conflict");
    throw new Error(trashedPageRefusal(record.obsidianPath));
  }

  /**
   * @param options.overwriteRemote 원격을 로컬 내용으로 맞춘다(충돌 해소 결과 전파 · 입양한 행).
   *   원격이 바뀌었는지 확인하지 않고 덮어쓴다({@link RemoteDriftChecker.overwritesRemote}). DB 행은
   *   비교 기준도 달라진다(pushRowUpdate).
   * @returns Notion 에 무언가 보냈나 — 행에서 읽기 전용 속성만 고쳤으면 보낸 것이 없다(고침으로 세지 않는다).
   */
  async pushUpdate(path: string, options?: { overwriteRemote?: boolean }): Promise<boolean> {
    const content = await this.vaultFs.readFile(path);
    const record = this.stateDb.getByPath(path);
    if (!record?.notionPageId) return false;

    const rowDatabaseId = rowDatabaseOf(this.config, record);
    if (rowDatabaseId) {
      return this.pushRowUpdate(path, record, rowDatabaseId, content, {
        overwriteRemote: options?.overwriteRemote === true,
      });
    }

    const updatePath = this.pipeline.selectPath(content);
    if (updatePath === "block-api") {
      getLogger().warn(
        `[Im-Nobsidian] "${path}" contains block-api features (inline-db/column) — converted with reduced fidelity in v0.1.0`,
      );
    }

    const conversionResult = this.pipeline.convertToNotion(content, {
      direction: "push",
      path: updatePath,
      filePath: path,
      parentMode: this.config.notion.parentMode,
      anchors: await this.anchorLookup(content, record.notionPageId, path),
    });

    // 덮어쓰기 전에 pull 하지 않은 Notion 편집이 없는지 본다(N-05). 본문 밖만 바뀌었으면 본문은
    // 쓰되 수정 시각을 올리지 않는다 — 원격의 제목 변경은 다음 pull 이 받는다.
    const remote = await this.livePage(record);
    const overwrites = this.drift.overwritesRemote(record, options?.overwriteRemote === true);
    const interrupted = !overwrites && this.drift.interruptedOwnWrite(record, remote, content);
    const drift: RemoteDrift =
      overwrites || interrupted ? "none" : await this.drift.remoteDrift(record, remote);
    refuseUnpulledBody(drift, path);
    const settles = drift === "none";

    const hash = computeHash(content);
    const pageId = record.notionPageId;
    const pushed = await this.journal.run(record.id, hash, () =>
      this.pushUpdatePage(
        pageId,
        conversionResult.content,
        path,
        bodyExpectation(record, overwrites, interrupted),
      ),
    );
    let bodyFingerprint = pushed.fingerprint;
    let { unseenEdit } = pushed;

    // 코드 · 참조 · 첨부가 본문을 고쳤으면 고친 뒤의 지문을 다시 받는다.
    let touched = await this.fillDeferredBlocks(
      record.id,
      record.notionPageId,
      conversionResult.deferredCode,
      pushed.syncedRefs,
    );
    if (await this.syncEmbeddedMedia(record.notionPageId, conversionResult, path, pushed)) {
      touched = true;
    }
    if (touched) {
      const settled = await this.fingerprintAfterTouch(pageId, bodyFingerprint);
      bodyFingerprint = settled.fingerprint;
      unseenEdit ||= settled.unseenEdit;
    }

    // 페이지는 속성이 제목뿐이다 — 나머지 frontmatter 는 본문 첫머리 YAML 블록으로 간다
    // (PropertiesTableInjector). DB 행은 여기 오지 않는다(pushRowUpdate).
    const newTitle = this.changedPageTitle(record, content, path);
    const propsToUpdate =
      newTitle === null ? undefined : titleProperty(newTitle, pagePropertiesOf(remote));
    const decorated = await this.decorations.push(
      record.notionPageId,
      path,
      conversionResult.properties,
      options?.overwriteRemote === true
        ? { remote }
        : {
            base: snapshotFrontmatter(record.baseSnapshot),
            remote,
            remoteSettled: remote.last_edited_time === record.notionLastEdited,
          },
    );

    // notionLastEdited 는 반드시 Notion 서버가 돌려준 값으로 저장한다. 로컬 시각
    // (new Date())을 쓰면 서버 시각과 클록 스큐·네트워크 지연만큼 어긋나 다음 pull 이
    // 가짜 modified 로 오인 → 불필요 재조회·집계(false-churn). 속성 갱신이 있으면 그
    // 응답이 최종 mutation 이라 권위값이고, 없으면(블록/이미지만 변경) 1회 getPage 로
    // 권위값을 받아 진짜 fixpoint 를 만든다. (I5 — pull 측 content_hash 가드와 이중 차단)
    let written: RemotePageStamp | null = null;
    if (propsToUpdate && Object.keys(propsToUpdate).length > 0) {
      written = await this.notionClient.updatePageProperties(record.notionPageId, propsToUpdate);
    } else if (decorated) {
      written = decorated;
    } else if (settles) {
      written = await this.notionClient.getPage(record.notionPageId);
    }

    const fileStat = await this.vaultFs.getFileStat(path);
    const title = extractTitle(path);
    const aliases = extractAliases(conversionResult.properties);
    this.stateDb.transaction(() => {
      this.journal.finish(record.id);
      this.stateDb.updateHash(record.id, hash, Buffer.from(content, "utf-8"));
      this.stateDb.updateStatus(record.id, "synced");
      if (written !== null && settles) {
        this.observation.record(record.id, written, bodyFingerprint);
      } else {
        this.stateDb.setNotionBodyFingerprint(record.id, bodyFingerprint);
      }
      if (fileStat) {
        this.stateDb.updateStatCache(record.id, fileStat.mtime, fileStat.size);
      }
      this.stateDb.storePreserveMarkers(path, conversionResult.preserveMarkers);
      this.stateDb.upsertWikilink({
        obsidianPath: path,
        notionPageId: record.notionPageId!,
        title,
        aliases,
      });
    });
    if (unseenEdit) this.leaveForPull(record.id, pageId, path);
    // 페이지는 본문을 늘 보낸다.
    return true;
  }

  /**
   * 옮기거나 이름을 바꾼 노트를 Notion 에 반영한다(S-11) — 부모 페이지와 제목을 바꾸고, 내용도
   * 바뀌었으면 이어서 갱신한다. 예전에는 부모를 바꾸는 요청을 Notion 이 무시했고(pages.update 의
   * parent), 실패는 로그만 남겼다. 제목은 바꾸지 않았다.
   *
   * 무엇을 바꿀지는 이동 WAL 의 옛 경로 — 마지막으로 Notion 에 반영한 자리 — 와 견줘 정한다.
   * 반영을 마치면 WAL 을 지운다. 도중에 끊기면 다음 push 가 같은 옛 경로로 다시 한다 — 옮기기와
   * 제목 바꾸기는 다시 해도 결과가 같다. 행은 DB 안에서만 옮긴다(refusedMoves) — 제목만 바뀐다.
   */
  async pushMove(change: LocalChange): Promise<void> {
    const path = change.path;
    const record = this.stateDb.getByPath(path);
    if (!record?.notionPageId) throw new Error(`옮긴 노트의 추적 기록이 없음: ${path}`);
    const op = this.stateDb.getIncompleteOpByState(record.id, "move");
    const from = (op ? moveOrigin(op.payload) : null) ?? change.movedFrom ?? path;

    const placement = this.placementChangeOf(record, path);
    if (placement) {
      await this.changePlacement(record, {
        path,
        from,
        databaseId: placement.databaseId,
        opId: op?.id ?? null,
      });
      return;
    }

    const rowDatabaseId = rowDatabaseOf(this.config, record);
    const base = snapshotFrontmatter(record.baseSnapshot);
    let current: Record<string, unknown>;
    try {
      current = parseFrontmatter(await this.vaultFs.readFile(path)).data;
    } catch (error) {
      // 행은 멈춘다 — 이어지는 갱신이 모든 속성을 지우라는 요청이 된다(pushRowUpdate). 페이지는
      // 제목을 고치지 않은 것으로 본다.
      if (rowDatabaseId) {
        throw new Error(
          `frontmatter 를 읽지 못해 행을 옮기지 않음 (${path}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      current = base ?? {};
    }

    await this.relocatePage(record, {
      parentId: rowDatabaseId ? null : this.placement.moveParentOf(path),
      title: titleMayChange(base, current, from, path)
        ? (remoteTitle) =>
            titleAfterMove(
              base,
              current,
              from,
              path,
              remoteTitle,
              this.config.sync.renameOnTitleChange,
            )
        : null,
      opId: op?.id ?? null,
    });

    if (record.contentHash !== change.currentHash) await this.pushUpdate(path);
  }

  /**
   * 이 노트를 이 경로로 옮기면 Notion 에서 자리의 종류가 바뀌나 — 페이지 → 행 · 행 → 페이지 · 다른 DB 의 행.
   * 바뀌면 행이 될 DB(페이지가 되면 null), 같으면 null. DB 모드는 모든 노트가 루트 DB 의 행이라 바뀌지 않는다.
   */
  private placementChangeOf(
    record: SyncRecord,
    path: string,
    lookup?: FolderLookup,
  ): { readonly databaseId: string | null } | null {
    if (isDatabaseMode(this.config)) return null;
    const databaseId = this.placement.newRowDatabaseOf(path, lookup);
    if (record.fileType !== "db-row") return databaseId === null ? null : { databaseId };
    const sameDatabase =
      databaseId !== null &&
      record.notionParentId !== null &&
      notionIdsEqual(databaseId, record.notionParentId);
    return sameDatabase ? null : { databaseId };
  }

  /**
   * dry-run 이 알릴 자리 바뀜 — 실제 push 처럼 옮긴 노트 가운데 페이지 ↔ 행 · 다른 DB 의 행이 될 것. 다른 DB 로 가는
   * 행은 지금 행과 대상 DB 의 스키마를 읽어 더해질 열을 센다. 읽지 못하면 열은 빼고 알린다.
   */
  async previewPlacementChanges(
    changes: readonly LocalChange[],
    /** 옮겨 적은 뒤의 볼트(`LocalPlanner.localView`) — 함께 옮긴 DB 폴더의 행은 같은 DB 에 남는다. */
    lookup: FolderLookup,
  ): Promise<PlacementChange[]> {
    const planned: PlacementChange[] = [];
    for (const change of changes) {
      if (change.type !== "moved") continue;
      // dry-run 은 옮김을 상태 DB 에 적지 않는다 — 레코드는 옛 경로에 있다.
      const record =
        this.stateDb.getByPath(change.path) ??
        (change.movedFrom ? this.stateDb.getByPath(change.movedFrom) : null);
      if (!record?.notionPageId) continue;
      const placement = this.placementChangeOf(record, change.path, lookup);
      if (!placement) continue;
      let addedColumns: string[] = [];
      if (placement.databaseId && record.fileType === "db-row" && this.addsMovedColumns()) {
        try {
          const meta = await this.notionClient.getDatabaseMeta(placement.databaseId);
          const source = meta.dataSources[0];
          const schema = await this.notionClient.getDatabaseSchema(
            placement.databaseId,
            source?.properties ? { ...meta, properties: source.properties } : meta,
          );
          const page = await this.notionClient.getPage(record.notionPageId);
          addedColumns = columnsAddedByMove(pagePropertiesOf(page), schema);
        } catch {
          // 열은 실제 push 가 다시 센다.
        }
      }
      planned.push({
        path: change.path,
        becomes: placement.databaseId ? "row" : "page",
        ...(addedColumns.length > 0 ? { addedColumns } : {}),
      });
    }
    return planned.sort((a, b) => a.path.localeCompare(b.path));
  }

  /**
   * 준비한 폴더(ADR-047)가 DB 가 된 뒤 그 폴더 바로 아래의 이미 올린 페이지를 같은 페이지째 그 DB 의 행으로 옮긴다. 다
   * 옮기면 push 가 만든 빈 폴더 페이지를 휴지통에 넣고 준비 표시를 지운다. 옮기지 못한 노트는 실패로 남고 다음 push 가
   * 다시 옮긴다.
   *
   * @param skip 이번 push 의 다른 변경이 다룰 노트(옮김 · 지움) — 그 폴더는 다음 push 에 마저 본다.
   * @returns 행으로 옮긴 노트.
   */
  async convertPreparedFolders(
    skip: ReadonlySet<string>,
    failed: FailedOperation[],
  ): Promise<string[]> {
    const converted: string[] = [];
    for (const { source, folder, databaseId } of this.preparedDatabaseFolders()) {
      let complete = true;
      for (const record of this.strandedPages(folder)) {
        const path = record.obsidianPath;
        if (skip.has(path) || this.stateDb.getIncompleteOpByState(record.id, "move")) {
          complete = false;
          continue;
        }
        try {
          await this.changePlacement(record, { path, from: path, databaseId, opId: null });
          converted.push(path);
        } catch (error) {
          complete = false;
          failed.push({
            path,
            operation: "move",
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (!complete) continue;
      await this.retireFolderPage(folder);
      setPreparedDatabase(this.stateDb, source, false);
    }
    return converted;
  }

  /**
   * dry-run 이 알릴 준비한 폴더의 변환 — 이번 push 가 만들 DB(`newFolders`)와 앞서 만든 DB 의 폴더 바로 아래의 이미 올린
   * 페이지.
   */
  previewPreparedConversions(
    newFolders: ReadonlyMap<string, { readonly schema: { readonly databaseId: string } }>,
    skip: ReadonlySet<string>,
  ): PlacementChange[] {
    const prepared = loadPreparedDatabases(this.stateDb);
    if (prepared.size === 0) return [];
    const folders = new Set(this.preparedDatabaseFolders().map((entry) => entry.folder));
    for (const [folder, target] of newFolders) {
      if (prepared.has(compactNotionId(target.schema.databaseId))) folders.add(folder);
    }
    return [...folders]
      .flatMap((folder) => this.strandedPages(folder))
      .filter((record) => !skip.has(record.obsidianPath))
      .map((record) => ({ path: record.obsidianPath, becomes: "row" as const }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  /** 준비 표시가 남은, push 가 만든 DB 와 그 폴더 — 지금도 그 DB 의 폴더인 것만. */
  private preparedDatabaseFolders(): Array<{
    readonly source: string;
    readonly folder: string;
    readonly databaseId: string;
  }> {
    const prepared = loadPreparedDatabases(this.stateDb);
    if (prepared.size === 0) return [];
    const lookup = this.placement.folderLookup();
    const found: Array<{ source: string; folder: string; databaseId: string }> = [];
    for (const [source, entry] of loadCreatedDatabases(this.stateDb)) {
      if (!prepared.has(compactNotionId(source)) || !entry.databaseId) continue;
      const at = lookup.databaseAt(entry.folder);
      if (at && notionIdsEqual(at, entry.databaseId)) {
        found.push({ source, folder: entry.folder, databaseId: entry.databaseId });
      }
    }
    return found;
  }

  /** DB 폴더 바로 아래에 있지만 아직 페이지인 노트 — 준비한 폴더에서 행으로 옮길 것. */
  private strandedPages(folder: string): SyncRecord[] {
    return this.stateDb
      .getAll()
      .filter(
        (record) =>
          record.notionPageId !== null &&
          record.fileType !== "db-row" &&
          !isFolderRecord(record) &&
          parentFolderOf(record.obsidianPath) === folder,
      )
      .sort((a, b) => a.obsidianPath.localeCompare(b.obsidianPath));
  }

  /**
   * DB 가 된 폴더의 옛 폴더 페이지(push 가 만든 것)를 휴지통에 넣고 추적을 놓는다 — 노트가 모두 행으로 빠져 비었다. 아래에
   * 다른 블록이 남아 있으면(Notion 에서 더한 것) 두고 알린다.
   */
  private async retireFolderPage(folder: string): Promise<void> {
    const record = this.stateDb.getByPath(folder);
    if (!record?.notionPageId || !isFolderRecord(record)) return;
    const pageId = record.notionPageId;
    const children = await this.notionClient.fetchAllChildren(pageId);
    if (children.length > 0) {
      getLogger().warn(
        `[Im-Nobsidian] DB 가 된 폴더(${folder})의 옛 폴더 페이지에 블록 ${children.length}개가 남아 휴지통에 넣지 않음 — ` +
          `Notion 에서 정리하세요`,
      );
      return;
    }
    await this.notionClient.archivePage(pageId);
    this.stateDb.transaction(() => {
      this.stateDb.delete(record.id);
      this.stateDb.deleteWikilink(folder);
    });
    getLogger().info(`[Im-Nobsidian] DB 가 된 폴더의 빈 폴더 페이지를 휴지통에 넣음: ${folder}`);
  }

  /** 이번 실행에서 페이지 ↔ 행 · 다른 DB 의 행이 된 노트를 넘기고 비운다. */
  takePlacementChanges(): PlacementChange[] {
    return this.placementChanges.splice(0);
  }

  /**
   * 페이지 ↔ 행 · 다른 DB 의 행으로 옮긴다(ADR-047) — 같은 `pages.move` 라 페이지 id · 본문 · 자식 페이지가 그대로다.
   *
   * 옮긴 뒤에는 노트를 통째로 다시 보낸다. 행이 되면 frontmatter 가 대상 DB 의 속성으로 가고 본문의 속성 YAML 블록이
   * 빠진다. 페이지가 되면 속성이 본문 첫머리 YAML 블록으로 간다(PropertiesTableInjector). 레코드는 «아직 한 번도
   * 맞추지 않은» 상태로 적는다(사본 · 본문 지문 없음) — 다시 보내다 끊기면 다음 push 가 확인 없이 다시 보낸다
   * ({@link RemoteDriftChecker.overwritesRemote}).
   *
   * 다시 보내면 Notion 을 덮으므로, 받지 않은 Notion 편집이 있으면 옮기지 않는다.
   *
   * 옮기기 전에 보낼 노트를 갱신 WAL 에 적는다(P7). 옮긴 뒤 응답을 잃으면 같은 실행의 재시도 · 다음 push 는 이미 그
   * 자리에 있고 마지막 편집자가 이 봇인 페이지를 본다 — 우리가 옮기다 끊긴 것이므로 옮기기를 건너뛰고 마저 보낸다.
   * 예전에는 옮기며 바뀐 수정 시각을 Notion 편집으로 보고 «pull 을 먼저 하라» 고 거절했다.
   */
  private async changePlacement(
    record: SyncRecord,
    move: {
      readonly path: string;
      readonly from: string;
      /** 행이 될 DB. null 이면 페이지가 된다. */
      readonly databaseId: string | null;
      readonly opId: string | null;
    },
  ): Promise<void> {
    const { path, databaseId } = move;
    const pageId = record.notionPageId!;
    let content: string;
    let current: Record<string, unknown>;
    try {
      content = await this.vaultFs.readFile(path);
      current = parseFrontmatter(content).data;
    } catch (error) {
      // 다시 보내는 것이 모든 속성을 지우라는 요청이 된다(pushRowUpdate).
      throw new Error(
        `frontmatter 를 읽지 못해 옮기지 않음 (${path}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const remote = await this.livePage(record);
    const pageParentId = databaseId ? null : this.placement.moveParentOf(path);
    const resumed =
      placedAt(remote, databaseId ?? pageParentId!, databaseId !== null) &&
      this.drift.interruptedOwnWrite(record, remote, content);
    if (
      !resumed &&
      !this.drift.overwritesRemote(record, false) &&
      (await this.drift.remoteDrift(record, remote)) !== "none"
    ) {
      throw new Error(
        `Notion 에서 바뀐 뒤 받지 않은 편집이 있어 옮기지 않음 — 옮기면 노트를 통째로 다시 보내 그 편집을 덮는다. ` +
          `pull 을 먼저 하세요: ${path}`,
      );
    }

    const sourceDatabaseId = record.fileType === "db-row" ? record.notionParentId : null;
    let parentId: string;
    let addedColumns: string[] = [];
    if (databaseId) {
      const meta = await this.notionClient.getDatabaseMeta(databaseId);
      // 새 행과 같은 data source — 데이터 소스가 여럿이면 첫 소스(rowSourceFor).
      const source = meta.dataSources[0];
      if (!source) throw new Error(`DB 의 data source 를 읽지 못해 옮기지 않음: ${path}`);
      if (sourceDatabaseId && this.addsMovedColumns()) {
        const schema = await this.notionClient.getDatabaseSchema(
          databaseId,
          source.properties ? { ...meta, properties: source.properties } : meta,
        );
        addedColumns = columnsAddedByMove(pagePropertiesOf(remote), schema);
      }
      if (!resumed) {
        await this.journal.run(record.id, computeHash(content), () =>
          this.notionClient.movePageToDataSource(
            pageId,
            source.id,
            this.config.sync.rowMoveColumns,
          ),
        );
      }
      parentId = databaseId;
    } else {
      parentId = pageParentId!;
      if (!resumed) {
        await this.journal.run(record.id, computeHash(content), () =>
          this.notionClient.movePage(pageId, parentId),
        );
      }
    }

    this.stateDb.transaction(() => {
      this.stateDb.upsert({
        ...record,
        notionParentId: parentId,
        fileType: databaseId ? "db-row" : isFolderNotePath(path) ? "folder-note" : "file",
        contentHash: "",
        baseSnapshot: null,
        notionBodyFingerprint: null,
        localMtime: null,
        localFileSize: null,
      });
      if (move.opId !== null) this.stateDb.markPendingCompleted(move.opId);
    });
    // 행이 된 페이지의 제목은 다시 보내며 맞춘다(pushRowUpdate). 페이지가 되면 제목 속성의 이름이 `title` 로
    // 바뀌므로 옮긴 뒤의 페이지로 맞춘다.
    if (!databaseId) {
      const moved = await this.notionClient.getPage(pageId);
      const title = titleAfterMove(
        snapshotFrontmatter(record.baseSnapshot),
        current,
        move.from,
        path,
        this.notionClient.extractTitle(moved),
        this.config.sync.renameOnTitleChange,
      );
      if (title !== null) {
        await this.notionClient.updatePageProperties(
          pageId,
          titleProperty(title, pagePropertiesOf(moved)),
        );
      }
    }
    if (addedColumns.length > 0) this.rowSchemas.forget(databaseId!);
    await this.pushUpdate(path, { overwriteRemote: true });
    // 행이 빠진 DB · 든 DB 를 다음 pull 이 조회한다 — 행 목록 · 더한 열 · `.base` 의 행 수.
    addPendingDatabases(
      this.stateDb,
      [sourceDatabaseId, databaseId].filter((dbId): dbId is string => dbId !== null),
    );
    this.placementChanges.push({
      path,
      becomes: databaseId ? "row" : "page",
      ...(addedColumns.length > 0 ? { addedColumns } : {}),
    });
    getLogger().info(
      `[Im-Nobsidian] ${databaseId ? "DB 의 행으로" : "페이지로"} 옮김: ${move.from} → ${path}`,
    );
  }

  /**
   * 옮기거나 이름을 바꾼 폴더의 페이지(push 가 만든 폴더 페이지)를 Notion 에 반영한다 — 얕은
   * 것부터. 새 부모 폴더에 페이지가 없으면 먼저 만든다. 실패는 폴더마다 이유와 함께 남긴다.
   *
   * @returns 반영한 폴더 수.
   */
  async pushFolderMoves(
    moves: readonly PendingFolderMove[],
    failed: FailedOperation[],
    onMove?: (to: string) => void,
  ): Promise<number> {
    let moved = 0;
    for (const { record, from, to } of moves) {
      onMove?.(to);
      try {
        const parentFolder = parentFolderOf(to);
        let parentId = this.config.notion.rootPageId;
        if (parentFolder) {
          await this.placement.ensureFolderPage(parentFolder);
          const lookup = this.placement.folderLookup();
          const container = folderContainer(parentFolder, lookup);
          if (container?.kind !== "page") {
            throw new Error(
              this.placement.folderMoveRefusal(to, lookup) ??
                `폴더(${parentFolder})의 Notion 페이지가 없어 옮기지 않음 — 다음 push 가 폴더부터 만든다`,
            );
          }
          parentId = container.pageId;
        }
        await this.relocatePage(record, {
          parentId,
          // 폴더 페이지는 폴더 이름으로 만든다 — 이름이 바뀌면 옛 이름을 따르던 제목만 바꾼다.
          title:
            wikilinkTitleFromPath(from) === wikilinkTitleFromPath(to)
              ? null
              : (remoteTitle) =>
                  titleAfterMove(
                    null,
                    {},
                    from,
                    to,
                    remoteTitle,
                    this.config.sync.renameOnTitleChange,
                  ),
          opId: this.stateDb.getIncompleteOpByState(record.id, "move")?.id ?? null,
        });
        moved++;
      } catch (error) {
        failed.push({
          path: to,
          operation: "move",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return moved;
  }

  // 반환값: 실제로 원격(Notion) 삭제가 전파되었는지 여부.
  // deleteSync=false 면 로컬 삭제를 pending 으로만 기록하고 Notion 은 보존하므로
  // false 를 돌려준다 → 호출부가 deleted 카운트를 올리지 않아 보고가 정직해진다.
  //
  // 지우기 전에 원격을 본다(F-f) — pull 하지 않은 Notion 편집이 있으면 지우지 않는다. 휴지통으로
  // 보내면 그 편집은 볼트에도 Notion 에도 보이지 않는다. 이어지는 pull 이 파일을 되살려 받는다
  // (로컬 파일이 없으면 원격을 쓴다). 원격이 이미 사라졌으면 추적만 놓는다.
  async pushDelete(path: string): Promise<boolean> {
    const record = this.stateDb.getByPath(path);
    if (!record?.notionPageId) return false;

    if (!this.config.sync.deleteSync) {
      this.stateDb.updateStatus(record.id, "pending");
      return false;
    }

    const presence = await remotePresence(this.notionClient, record.notionPageId);
    if (presence.kind === "alive") {
      if (!this.drift.overwritesRemote(record, false)) {
        refuseUnpulledDeletion(await this.drift.remoteDrift(record, presence.page), path);
      }
      try {
        await this.notionClient.archivePage(record.notionPageId);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.includes("archived ancestor")) {
          // 부모 페이지가 이미 아카이브됨 → 자식도 자동 아카이브 상태
        } else {
          throw error;
        }
      }
    }
    this.stateDb.transaction(() => {
      this.stateDb.delete(record.id);
      this.stateDb.deleteWikilink(record.obsidianPath);
    });
    return true;
  }

  /**
   * DB 폴더(설정 · 자동 발견)에 새로 생긴 노트, 그리고 DB 모드의 새 노트를 그 DB 의 행으로
   * 만든다(S-04).
   *
   * 갱신(pushRowUpdate)과 같은 규칙이다 — 속성은 DB 스키마의 속성으로, 본문은 본문으로 보내고
   * 본문에 속성 YAML 을 끼우지 않는다. DB 에 없는 키(`cover` · `aliases` …)는 보내지 않는다.
   * 예전에는 자동 발견 DB 폴더의 새 노트가 DB 폴더 이름의 빈 페이지 아래 페이지로 만들어졌고,
   * 설정 DB 의 행은 WAL 없이 따로 만들어졌으며, DB 모드는 조상 폴더를 페이지로 만들었다.
   *
   * 생성 요청은 페이지와 같이 WAL 을 먼저 적는다. 요청이 적용됐는지 모르고 끝나면(S-07) 다음
   * 시도가 DB 에서 같은 제목의 짝 없는 행을 찾아 입양하고 로컬 내용으로 맞춘다.
   */
  private async pushCreateRow(path: string, databaseId: string): Promise<void> {
    const content = await this.vaultFs.readFile(path);
    const fileType = this.newRowFileType(path);
    // frontmatter 를 못 읽으면 만들지 않는다 — 파이프라인은 읽지 못한 frontmatter 를 «속성
    // 없음» 으로 넘겨, 제목만 있는 행이 생기고 속성은 사라진다.
    let current: ReturnType<typeof parseFrontmatter>;
    try {
      current = parseFrontmatter(content);
    } catch (error) {
      throw new Error(
        `frontmatter 를 읽지 못해 행을 만들지 않음 (${path}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const title = noteTitle(current.data, path);

    // 보낼 것을 먼저 다 만든다 — WAL 은 생성 요청 바로 앞에 적어야, 스키마를 읽지 못해 요청을
    // 보내지도 않은 실행이 «적용됐는지 모름» 기록을 남기지 않는다.
    // 데이터 소스가 여럿인 DB 의 새 행은 첫 소스에 둔다 — 그 소스의 스키마로 옮긴다.
    const source = await this.rowSchemas.rowSourceFor(databaseId);
    const mapper = await this.rowSchemas.mapperFor(databaseId, source);
    const changes = diffRowProperties(null, current.data);
    const { properties, skipped } = mapper.toNotionPropertyChanges(changes, title, {
      current: current.data,
      uploads: await this.uploadsFor(mapper, changes.changed, path),
    });
    this.reportUnsent(path, mapper, skipped, "새 행 속성");
    const selectedPath = this.pipeline.selectPath(content);
    if (selectedPath === "block-api") {
      getLogger().warn(
        `[Im-Nobsidian] "${path}" contains block-api features (inline-db/column) — converted with reduced fidelity in v0.1.0`,
      );
    }
    const conversionResult = this.pipeline.convertToNotion(content, {
      direction: "push",
      path: selectedPath,
      filePath: path,
      parentMode: "database",
      anchors: await this.anchorLookup(content, null, path),
    });

    const placeholder = this.stateDb.upsert({
      obsidianPath: path,
      notionPageId: null,
      notionParentId: databaseId,
      contentHash: "",
      notionLastEdited: null,
      localLastModified: new Date().toISOString(),
      syncDirection: "both",
      fileType,
      status: "pending",
      baseSnapshot: null,
      localMtime: null,
      localFileSize: null,
    });
    const existingOp = this.stateDb.getIncompleteOpByState(placeholder.id, "create");
    if (existingOp) {
      const orphan = await this.recovery.findUntrackedRowByTitle(databaseId, title);
      if (orphan) {
        this.recovery.adoptOrphanPage(path, orphan.id, databaseId, placeholder);
        this.stateDb.markPendingCompleted(existingOp.id);
        getLogger().info(`[Im-Nobsidian] 앞선 생성 요청이 적용돼 있었음 — 행 입양: ${path}`);
        // 입양한 행은 이 노트가 보낸 요청으로 생긴 것이다. 반쯤 채워졌을 수 있어 원격과 견줘
        // 다른 속성과 본문을 모두 보낸다.
        await this.pushUpdate(path, { overwriteRemote: true });
        return;
      }
    }

    const walOpId =
      existingOp?.id ??
      this.stateDb.recordPendingOperation({
        syncStateId: placeholder.id,
        operation: "create",
        direction: "push",
        payload: JSON.stringify({ path, parentId: databaseId, parentType: "database", title }),
      });

    const { result, sent, overLimit } = await sendWithinLimits(
      properties,
      mapper,
      (within) =>
        this.pushCreatePage(
          databaseId,
          "database",
          title,
          conversionResult.content,
          within,
          { path, frontmatter: current.data },
          source,
        ),
      true,
    );
    const created = result!;
    const { page } = created;

    // 매핑을 먼저 적는다 — 첨부 업로드가 실패해도 다음 시도는 새로 만들지 않고 갱신한다.
    const mapping = this.stateDb.upsert({
      obsidianPath: path,
      notionPageId: page.id,
      notionParentId: databaseId,
      contentHash: "",
      ...this.observation.fieldsOf(page, null),
      localLastModified: new Date().toISOString(),
      syncDirection: "both",
      fileType,
      status: "pending",
      baseSnapshot: null,
      localMtime: null,
      localFileSize: null,
    });

    const settled = await this.finishCreatedPage(mapping.id, created, conversionResult, path);
    this.markRemoteUnverified(
      mapper
        .relationKeys(Object.keys(sent))
        .flatMap((key) => mapper.relationTargets(current.data[key])),
    );

    // 보내지 못한 relation 과 한도를 넘은 속성은 사본에서 빼 둔다 — 파일과 사본이 달라 다음 push 가 다시 고른다.
    // 한도는 다시 보내도 같다 — 이번 실행의 되풀이(unsentRelations)에는 넣지 않는다.
    const relations = mapper.relationKeys(skipped);
    const unsent = [...relations, ...this.noteOverLimit(path, overLimit)];
    const snapshot = unsent.length > 0 ? withUnsentProperties(content, unsent, null) : content;
    if (relations.length > 0) this.unsentRelations.add(path);
    const fileStat = unsent.length > 0 ? null : await this.vaultFs.getFileStat(path);
    this.stateDb.transaction(() => {
      this.stateDb.upsert({
        obsidianPath: path,
        notionPageId: page.id,
        notionParentId: databaseId,
        contentHash: computeHash(snapshot),
        ...this.observation.fieldsOf(settled.page, settled.bodyFingerprint),
        localLastModified: new Date().toISOString(),
        syncDirection: "both",
        fileType,
        status: "synced",
        baseSnapshot: Buffer.from(snapshot, "utf-8"),
        localMtime: fileStat?.mtime ?? null,
        localFileSize: fileStat?.size ?? null,
      });
      this.stateDb.upsertWikilink({
        obsidianPath: path,
        notionPageId: page.id,
        title,
        aliases: extractAliases(current.data),
      });
      this.stateDb.storePreserveMarkers(path, conversionResult.preserveMarkers);
    });
    // 수식 · 롤업 · ID · 생성일은 Notion 이 정한다 — 로컬 노트에는 없다. 우리가 만든 그대로라 보고 받지
    // 않으면 새 볼트로 받은 것과 영영 다르므로, 다음 pull 이 한 번 받아 적게 한다.
    if (mapper.hasComputedProperties()) this.markRemoteUnverified([page.id]);

    this.stateDb.markPendingCompleted(walOpId);
  }

  /**
   * 노트에 박힌 로컬 미디어를 Notion 에 올린다(R1).
   *
   * 먼저 본문 자리표시자를 실제 image/file 블록으로 **제자리** 교체한다. 그러고도 남은
   * 이미지만 페이지 끝에 덧붙이는 예전 경로로 흘린다 — 자리표시자를 찾지 못했어도
   * (조회 실패 · 블록 방식 push 등) 이미지 자체는 올라가야 하므로 폴백을 남긴다.
   *
   * @returns 페이지 본문을 고쳤을 수 있으면 true — 본문을 보낸 뒤 만든 지문이 더는 맞지 않는다.
   */
  private async syncEmbeddedMedia(
    pageId: string,
    conversionResult: ConversionResult,
    path: string,
    pushed?: PushedBody,
    syncedRefText = pushed?.syncedRefText ?? "",
  ): Promise<boolean> {
    // 보낸 본문으로 자리표시자가 남았는지 본다 — 모두 그대로 뒀으면 블록을 조회하지 않는다.
    const { handledTargets, touched } = await this.imageHandler.materializeLocalMedia(
      pageId,
      pushed?.sent ?? conversionResult.content,
      path,
      pushed?.kept,
    );
    // 동기화 블록 참조 안의 첨부는 원본의 것이다 — 보내지 않은 참조 안에만 있으면 페이지 끝에 붙이지 않는다.
    const leftovers = conversionResult.images.filter(
      (img) =>
        !img.localPath ||
        (!handledTargets.has(img.localPath) &&
          !syncedRefText.includes(encodeMarkerTarget(img.localPath))),
    );
    let appended = 0;
    if (leftovers.length > 0) {
      appended = (await this.imageHandler.uploadAndAppendImages(pageId, leftovers, path)).length;
    }
    return touched || appended > 0;
  }

  /**
   * 페이지 제목을 바꿔야 하면 새 제목, 아니면 null.
   *
   * frontmatter `title` 을 고쳤을 때만 보낸다. 예전에는 갱신마다 `title` 을 보내, 파일 이름으로
   * 만든 페이지는 첫 갱신에서 제목이 뒤집히고, 이름을 바꿔 올린 제목도 다음 갱신이 옛 `title` 로
   * 되돌렸다(S-11). `title` 을 지웠으면 파일 이름으로 돌아간다. frontmatter 를 읽지 못하면
   * 제목을 건드리지 않는다 — 못 읽은 것을 «지웠다» 로 보면 제목이 파일 이름으로 바뀐다.
   */
  private changedPageTitle(record: SyncRecord, content: string, path: string): string | null {
    let current: Record<string, unknown>;
    try {
      current = parseFrontmatter(content).data;
    } catch {
      return null;
    }
    const written = explicitTitle(current);
    const base = snapshotFrontmatter(record.baseSnapshot);
    if (base === null) return written;
    if (written === explicitTitle(base)) return null;
    return written ?? wikilinkTitleFromPath(path);
  }

  /**
   * 새 행의 레코드 종류. DB 모드의 노트는 행이어도 페이지 레코드로 적는다 — DB 모드의 pull · 복원 ·
   * 렌더는 그 볼트의 노트를 모두 페이지 레코드로 다루고, 행인지는 전역 모드로 가른다(rowDatabaseOf).
   */
  private newRowFileType(path: string): FileType {
    if (!isDatabaseMode(this.config)) return "db-row";
    return isFolderNotePath(path) ? "folder-note" : "file";
  }

  /**
   * DB 행 갱신(S-01 · S-02).
   *
   * 행은 페이지가 아니다. 속성은 DB 스키마의 속성으로 보내고 본문에 YAML 로 끼우지 않는다.
   * 무엇을 보낼지는 비교 기준이 정한다 — 보내기 전에 행을 한 번 읽어 고른다.
   *
   * - 원격이 지난 동기화 뒤 그대로면 지난 동기화 사본(baseSnapshot)과 견줘 **바뀐 것만**
   *   보낸다. 통째로 보내면 로컬이 평문으로만 아는 서식(굵게 · 링크 · 멘션)이 매번 지워진다.
   *   본문도 바뀌었을 때만 보낸다 — 다시 쓰면 블록 ID 와 블록에 달린 댓글이 사라진다.
   * - 원격도 바뀌었으면 똑같이 로컬에서 바꾼 것만 보내되 notionLastEdited 를 올리지 않는다.
   *   올리면 다음 pull 이 원격 변경을 «이미 받은 것» 으로 여겨 영영 가져오지 않는다. 본문은
   *   통째로 바꾸므로 원격 본문이 그대로일 때만 보낸다 — 아니면 pull 을 먼저 하라며 거절한다.
   *   원격이 바뀌었는지는 같은 분 안의 편집까지 내용으로 가른다(N-05,
   *   {@link RemoteDriftChecker.remoteDrift}).
   * - 충돌 해소 결과를 보낼 때(`overwriteRemote`)는 원격의 지금 값과 견줘 다른 것을 모두
   *   보내고 본문도 보낸다 — 로컬이 이긴다(페이지가 본문을 통째로 바꾸는 것과 같다).
   */
  private async pushRowUpdate(
    path: string,
    record: SyncRecord,
    databaseId: string,
    content: string,
    options: { overwriteRemote: boolean },
  ): Promise<boolean> {
    const pageId = record.notionPageId!;
    // frontmatter 를 못 읽으면 멈춘다. 파이프라인은 읽지 못한 frontmatter 를 «속성 없음» 으로
    // 넘기므로, 그대로 견주면 모든 속성을 지우라는 요청이 된다.
    let current: ReturnType<typeof parseFrontmatter>;
    try {
      current = parseFrontmatter(content);
    } catch (error) {
      throw new Error(
        `frontmatter 를 읽지 못해 행을 보내지 않음 (${path}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    // 빈 해시 · 지문 없음은 자리를 바꾼 뒤 맞추지 못한 행이다(ADR-047) — 지난 사본이 아니라 원격의 지금 값과 견준다.
    if (record.contentHash === "" && record.notionBodyFingerprint === null) {
      options = { ...options, overwriteRemote: true };
    }
    const remote = await this.livePage(record);
    // 행이 사는 data source 의 스키마로 — 합친 스키마는 다른 소스에만 있는 속성까지 보내 행 전체가 거절된다.
    const mapper = await this.rowSchemas.mapperFor(databaseId, dataSourceIdOf(remote));
    const interrupted =
      !options.overwriteRemote && this.drift.interruptedOwnWrite(record, remote, content);
    const drift: RemoteDrift =
      options.overwriteRemote || interrupted
        ? "none"
        : await this.drift.remoteDrift(record, remote);
    const against = options.overwriteRemote
      ? this.remoteRowState(mapper, remote)
      : this.baseRowState(record);

    const title = noteTitle(current.data, path);
    const changes = diffRowProperties(
      against?.properties ?? null,
      options.overwriteRemote ? mapper.writableValues(current.data) : current.data,
    );
    const { properties, skipped } = mapper.toNotionPropertyChanges(
      changes,
      against?.title === title ? null : title,
      // 글 속성 · 제목은 방금 읽은 원격의 서식 위에 바뀐 글자만 고친다 — 로컬은 평문만 안다(F-08).
      {
        current: current.data,
        remote: pagePropertiesOf(remote),
        // 지난 동기화 사본과 견주어 바뀐 첨부만 올린다. 사본이 없거나 원격을 덮을 때는 받은 첨부까지 바뀐 것으로
        // 보여, 올리면 원격 파일이 같은 내용의 사본으로 바뀐다 — 그때는 예전처럼 보내지 않는다.
        ...(against === null || options.overwriteRemote
          ? {}
          : { uploads: await this.uploadsFor(mapper, changes.changed, path) }),
      },
    );
    this.reportUnsent(path, mapper, skipped, "행 속성");

    const bodyChanged = against?.body == null || against.body !== current.body;
    // 수정 시각을 올려도 되는가 — 원격의 변경을 모두 로컬이 덮었거나 원격이 그대로일 때만.
    const settles = drift === "none";
    const overwrites = this.drift.overwritesRemote(record, options.overwriteRemote);
    if (bodyChanged && !overwrites) refuseUnpulledBody(drift, path);
    let unseenEdit = false;
    let conversionResult: ConversionResult | null = null;
    let bodyFingerprint: string | null | undefined;
    if (bodyChanged) {
      const selectedPath = this.pipeline.selectPath(content);
      if (selectedPath === "block-api") {
        getLogger().warn(
          `[Im-Nobsidian] "${path}" contains block-api features (inline-db/column) — converted with reduced fidelity in v0.1.0`,
        );
      }
      conversionResult = this.pipeline.convertToNotion(content, {
        direction: "push",
        path: selectedPath,
        filePath: path,
        parentMode: "database",
        anchors: await this.anchorLookup(content, pageId, path),
      });
      const converted = conversionResult;
      const pushed = await this.journal.run(record.id, computeHash(content), () =>
        this.pushUpdatePage(
          pageId,
          converted.content,
          path,
          bodyExpectation(record, overwrites, interrupted),
        ),
      );
      bodyFingerprint = pushed.fingerprint;
      unseenEdit = pushed.unseenEdit;
      let touched = await this.fillDeferredBlocks(
        record.id,
        pageId,
        conversionResult.deferredCode,
        pushed.syncedRefs,
      );
      if (await this.syncEmbeddedMedia(pageId, conversionResult, path, pushed)) touched = true;
      if (touched) {
        const settled = await this.fingerprintAfterTouch(pageId, bodyFingerprint);
        bodyFingerprint = settled.fingerprint;
        unseenEdit ||= settled.unseenEdit;
      }
    }

    const decorated = await this.decorations.push(
      pageId,
      path,
      current.data,
      options.overwriteRemote
        ? { remote }
        : {
            base: against?.properties ?? null,
            remote,
            remoteSettled: remote.last_edited_time === record.notionLastEdited,
          },
    );

    // notionLastEdited 는 서버가 돌려준 값으로 적는다(pushUpdate 와 같은 이유 — I5).
    // 보낸 것이 없으면(스키마에 없는 키만 바뀜) 원격은 그대로이므로 옛 값을 둔다.
    let written: RemotePageStamp | null = null;
    const { result, sent, overLimit } = await sendWithinLimits(properties, mapper, (within) =>
      this.notionClient.updatePageProperties(pageId, within),
    );
    if (result) {
      written = result;
      // 새로 가리킨 행과 더는 가리키지 않는 행 둘 다 반대쪽 relation 이 바뀐다.
      this.markRemoteUnverified(
        mapper
          .relationKeys(Object.keys(sent))
          .flatMap((key) => [
            ...mapper.relationTargets(current.data[key]),
            ...mapper.relationTargets(against?.properties[key]),
          ]),
      );
    } else if (decorated) {
      written = decorated;
    } else if (bodyChanged && settles) {
      written = await this.notionClient.getPage(pageId);
    }
    if (!settles) {
      getLogger().info(
        `[Im-Nobsidian] Notion 에서도 바뀐 행 — 로컬에서 바꾼 것만 보냈고 Notion 쪽 변경은 ` +
          `다음 pull 에서 받음: ${path}`,
      );
    }

    // 보내지 못한 relation 과 한도를 넘은 속성은 Notion 에 남은 값으로 사본에 적는다(pushCreateRow 와 같은 이유).
    // 파일의 시각 · 크기도 적지 않는다 — 적으면 빠른 변경 감지가 이 노트를 그대로라고 본다.
    const relations = mapper.relationKeys(skipped);
    const unsent = [...relations, ...this.noteOverLimit(path, overLimit)];
    const snapshot =
      unsent.length > 0
        ? withUnsentProperties(content, unsent, against?.properties ?? null)
        : content;
    if (relations.length > 0) this.unsentRelations.add(path);
    else this.unsentRelations.delete(path);
    const hash = computeHash(snapshot);
    const fileStat = unsent.length > 0 ? null : await this.vaultFs.getFileStat(path);
    this.stateDb.transaction(() => {
      this.journal.finish(record.id);
      this.stateDb.updateHash(record.id, hash, Buffer.from(snapshot, "utf-8"));
      this.stateDb.updateStatus(record.id, "synced");
      if (written !== null && settles) {
        this.observation.record(record.id, written, bodyFingerprint);
      } else if (bodyFingerprint !== undefined) {
        this.stateDb.setNotionBodyFingerprint(record.id, bodyFingerprint);
      }
      if (fileStat) {
        this.stateDb.updateStatCache(record.id, fileStat.mtime, fileStat.size);
      }
      if (conversionResult) {
        this.stateDb.storePreserveMarkers(path, conversionResult.preserveMarkers);
      }
      this.stateDb.upsertWikilink({
        obsidianPath: path,
        notionPageId: pageId,
        title,
        aliases: extractAliases(current.data),
      });
    });
    if (unseenEdit) this.leaveForPull(record.id, pageId, path);
    // 볼트에서 고친 읽기 전용 속성은 보내지 못했다 — 사본에는 볼트의 값이 남고 Notion 은 그대로라, 우리가 쓴 그대로라
    // 보고 받지 않으면 둘이 영영 다르다. 다음 pull 이 내용으로 견주어 Notion 값으로 되돌리게 한다(알림과 같은 말).
    if (mapper.readOnlyKeys(withoutDecorations(skipped)).length > 0)
      this.markRemoteUnverified([pageId]);
    return bodyChanged || Object.keys(sent).length > 0 || decorated !== null;
  }

  /**
   * 지난 동기화 시점의 행. 사본이 없거나 읽지 못하면 null — 호출측은 비교할 기준이 없다고
   * 보고 비어 있지 않은 속성을 모두 보낸다(지우는 요청은 보내지 않는다).
   */
  private baseRowState(record: SyncRecord): RowState | null {
    if (!record.baseSnapshot) return null;
    try {
      const base = parseFrontmatter(record.baseSnapshot.toString("utf-8"));
      return {
        properties: base.data,
        title: noteTitle(base.data, record.obsidianPath),
        body: base.body,
      };
    } catch {
      return null;
    }
  }

  /** 원격의 지금 행 — 보낼 수 있는 속성만. 본문은 읽지 않는다(null: 늘 보낸다). */
  private remoteRowState(
    mapper: PropertyMapper,
    page: Awaited<ReturnType<NotionClient["getPage"]>>,
  ): RowState {
    return {
      properties: mapper.writableValues(mapper.fromNotionProperties(pagePropertiesOf(page))),
      title: this.notionClient.extractTitle(page),
      body: null,
    };
  }

  /**
   * 페이지를 새 부모로 옮기고 제목을 바꾼 뒤 이동 WAL 을 지운다. 바꿀 것이 없으면 요청하지 않는다.
   *
   * @param change.parentId 새 부모 페이지. null 이면 부모는 그대로(행).
   * @param change.title Notion 의 지금 제목을 받아 새 제목을 돌려준다(그대로면 null). 제목이 바뀔
   *   수 없으면 null — 그러면 페이지를 읽지 않는다.
   */
  private async relocatePage(
    record: SyncRecord,
    change: {
      readonly parentId: string | null;
      readonly title: ((remoteTitle: string) => string | null) | null;
      readonly opId: string | null;
    },
  ): Promise<void> {
    const pageId = record.notionPageId!;
    const newParent =
      change.parentId !== null &&
      !(record.notionParentId !== null && notionIdsEqual(change.parentId, record.notionParentId))
        ? change.parentId
        : null;

    let written: RemotePageStamp | null = null;
    let remoteChanged = false;
    if (newParent !== null || change.title) {
      const remote = await this.livePage(record);
      // 같은 분 안의 편집도 «바뀜» 으로 본다(N-05) — 옮기기와 제목은 그래도 반영한다.
      remoteChanged = this.observation.verdict(record, remote) !== "unchanged";
      const title = change.title ? change.title(this.notionClient.extractTitle(remote)) : null;
      if (newParent !== null) await this.notionClient.movePage(pageId, newParent);
      if (title !== null) {
        written = await this.notionClient.updatePageProperties(
          pageId,
          titleProperty(title, pagePropertiesOf(remote)),
        );
      } else if (newParent !== null) {
        written = await this.notionClient.getPage(pageId);
      }
    }

    this.stateDb.transaction(() => {
      if (newParent !== null) this.stateDb.setNotionParentId(record.id, newParent);
      // Notion 에서도 바뀐 페이지는 기준 시각을 올리지 않는다 — 올리면 다음 pull 이 그 변경을
      // «이미 받은 것» 으로 여긴다. 옮기기와 제목은 본문을 바꾸지 않는다 — 지문은 그대로 둔다.
      if (written !== null && !remoteChanged) this.observation.record(record.id, written);
      if (change.opId !== null) this.stateDb.markPendingCompleted(change.opId);
    });
  }

  /**
   * 페이지 · 행을 만든다. 본문을 markdown 으로 보냈으면 그 markdown 도 돌려준다 — Notion 이 만들며
   * 버린 맨 앞 `# H1` 을 호출측이 매핑을 적은 뒤 되살린다({@link restoreCreatedHeading}). 블록으로
   * 보냈으면 null 이다 — 블록은 보낸 그대로 생긴다.
   */
  private async pushCreatePage(
    parentId: string,
    parentType: "page" | "database",
    title: string,
    markdownContent: string,
    properties: Record<string, unknown> | undefined,
    note: { readonly path: string; readonly frontmatter: Readonly<Record<string, unknown>> },
    /** 행을 둘 data source — 데이터 소스가 여럿인 DB 의 행만. */
    dataSourceId?: string | null,
  ): Promise<CreatedPage> {
    const parentSource = dataSourceId ? { dataSourceId } : {};
    // 아이콘 · 커버는 만든 뒤 따로 보낸다 — 모르는 아이콘 이름이면 Notion 이 요청 전체를 거절한다. 보관은 본문을 다
    // 채운 뒤에 한다(finishCreatedPage).
    const decorate = async (page: PageObjectResponse): Promise<PageObjectResponse> =>
      (await this.decorations.push(page.id, note.path, note.frontmatter, {}, ["icon", "cover"])) ??
      page;
    if (this.config.conversion.preferMarkdownApi !== false) {
      // 새 페이지에는 아무 블록도 없다 — 자리 태그는 모두 Notion 이 거절한다(N6).
      const deferred = deferSyncedReferences(obsidianToNotionEnhanced(markdownContent));
      const markdown = replaceMissingUnknownTags(
        deferred.nfm,
        new Set(),
        unknownTagFallbacks(markdownContent),
      ).nfm;
      const page = await decorate(
        await this.notionClient.createPageWithMarkdown({
          parentId,
          parentType,
          title,
          markdown,
          properties,
          ...parentSource,
        }),
      );
      return { page, markdown, syncedRefs: deferred.refs, syncedRefText: deferred.removed };
    }

    const { blocks } = blockModeBody(markdownContent);
    const page = await decorate(
      await this.notionClient.createPage({
        parentId,
        parentType,
        title,
        properties,
        ...parentSource,
      }),
    );
    if (blocks.length > 0) {
      await this.notionClient.appendBlockTree(page.id, blocks);
    }
    return { page, markdown: null, syncedRefs: [], syncedRefText: "" };
  }

  /**
   * 만든 페이지를 마저 채운다 — 버려진 맨 앞 제목을 되살리고, 자리표시로 보낸 코드를 채우고(S-22),
   * 첨부를 올린다. 호출측이 매핑을 먼저 적은 뒤 부른다.
   *
   * @returns 적을 원격 페이지와 본문 지문. 같은 토큰을 쓰는 다른 기기가 같은 분 안에 고친 글은 수정 시각 · 편집자로
   *   가려지지 않아, 지문이 없으면 다음 push 가 덮어썼다. 한 번에 많이 만들 때는 일부만
   *   받는다({@link RunObservation.takeCreateFingerprint}). 폴더 노트는 늘 받는다 — 곧 그 아래에 노트가 생겨 수정 시각이 바뀐다(자식은 지문에 들지 않는다).
   */
  private async finishCreatedPage(
    recordId: string,
    created: CreatedPage,
    conversionResult: ConversionResult,
    path: string,
  ): Promise<{ page: RemotePageStamp; bodyFingerprint: string | null }> {
    let page = await this.restoreCreatedHeading(created, path);
    // 자리표시로 보낸 코드 · 참조를 채운다 — 맨 앞 제목을 되살리는 교체가 자리표시를 다시 쓰므로 그 뒤에.
    let touched = await this.fillDeferredBlocks(
      recordId,
      created.page.id,
      conversionResult.deferredCode,
      created.syncedRefs,
    );
    if (
      await this.syncEmbeddedMedia(
        created.page.id,
        conversionResult,
        path,
        undefined,
        created.syncedRefText,
      )
    ) {
      touched = true;
    }
    if (touched) {
      // 코드 · 첨부가 본문을 고쳤다 — 수정 시각을 다시 받는다(I5). 옛 시각을 적으면 다음 push 가
      // 이 변경을 원격 편집으로 본다.
      page = await this.notionClient.getPage(created.page.id);
    }
    page =
      (await this.decorations.push(created.page.id, path, conversionResult.properties, {}, [
        ARCHIVED_KEY,
      ])) ?? page;
    const bodyFingerprint = isFolderNotePath(path)
      ? await this.drift.remoteBodyFingerprintOf(created.page.id)
      : await this.fingerprintOfCreated(created.page.id, path);
    return { page, bodyFingerprint };
  }

  /** 새 페이지의 본문 지문. 받지 못해도 만든 것은 그대로다 — 지문 없이 봇 규칙으로 가른다. */
  private async fingerprintOfCreated(pageId: string, path: string): Promise<string | null> {
    if (this.config.conversion.preferMarkdownApi === false) return null;
    if (!this.observation.takeCreateFingerprint()) return null;
    try {
      return await this.drift.remoteBodyFingerprintOf(pageId);
    } catch (error) {
      getLogger().warn(
        `[Im-Nobsidian] 만든 페이지를 다시 읽지 못함 — 같은 분 안의 다른 기기 편집을 가리지 못한다 (${path}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  /**
   * 만들며 버려진 맨 앞 `# H1` 을 되살리고(N-04) 적을 원격 페이지를 돌려준다. 되살렸으면 서버가
   * 다시 준 페이지다 — 만들 때의 시각을 적으면 다음 pull 이 이 교체를 원격 수정으로 본다(I5).
   *
   * 호출측이 매핑을 먼저 적고, 첨부를 올리기 전에 부른다 — 교체가 자리표시자를 첨부로 바꾼 본문을
   * 되돌리지 않는다. 여기서 던지면 그 항목만 실패하고, 다음 push 는 새로 만들지 않고 갱신으로 본문을
   * 다시 보낸다(본문 교체는 맨 앞 H1 을 남긴다).
   */
  private async restoreCreatedHeading(
    created: CreatedPage,
    path: string,
  ): Promise<RemotePageStamp> {
    const { page, markdown } = created;
    if (markdown === null) return page;
    try {
      if (!(await this.notionClient.restoreLeadingHeading(page.id, markdown))) {
        return page;
      }
      return await this.notionClient.getPage(page.id);
    } catch (error) {
      throw new Error(
        `맨 앞 제목을 Notion 에 되살리지 못함 — 다음 push 가 본문을 다시 보낸다 (${path}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** 행을 옮기면 대상 DB 에 열이 더해지나(`sync.rowMoveColumns`) — 더해지면 그 열을 알린다. */
  private addsMovedColumns(): boolean {
    return this.config.sync.rowMoveColumns !== "omit";
  }

  /**
   * `.base` 가 나타내는 Notion DB id 들 — 링크드 뷰의 `.base` 면 그 컨테이너. 아니면 옆 사이드카(`<이름>.notion.json`)의
   * DB 와, 그 DB 를 원본으로 둔 링크드 뷰 컨테이너(예전 pull 은 링크드 뷰를 원본의 `.base` 로 몰아 넣었다 — 그 노트를
   * 올릴 때도 링크드 뷰 블록을 지킨다). 사이드카가 없거나 읽지 못하면 빈 목록 — 호출측이 제목으로 맞춘다.
   */
  private async databaseIdsOfBase(basePath: string): Promise<string[]> {
    const container = new DbBaseFiles(this.stateDb).linkedContainerAt(basePath);
    if (container) return [container];
    // 부르는 쪽(child-tags)이 `.base` 로 끝나는 경로만 넘긴다.
    const sidecarPath = basePath.slice(0, -BASE_SUFFIX.length) + SIDECAR_SUFFIX;
    let databaseId: unknown;
    try {
      databaseId = (
        JSON.parse(await this.vaultFs.readFile(sidecarPath)) as { databaseId?: unknown }
      ).databaseId;
    } catch {
      return [];
    }
    if (typeof databaseId !== "string") return [];
    const own = compactNotionId(databaseId);
    // 새 루트로 올리며 만든 DB(ADR-036) — 사이드카는 받아 온 곳의 DB 를 적고 있다.
    const made = loadCreatedDatabases(this.stateDb).get(own)?.databaseId;
    const linked = [...loadLinkedDbMap(this.stateDb)]
      .filter(([, original]) => original === own)
      .map(([container]) => container);
    return [own, ...(made ? [compactNotionId(made)] : []), ...linked];
  }

  /**
   * 페이지 본문을 로컬 본문으로 바꾼다. 자식 페이지 · 자식 DB 는 지우지 않는다(S-03).
   *
   * Markdown API 경로는 {@link replacePageBody} 가 자식을 제자리에 두고 바꾼다. 블록 경로는
   * 기존 블록을 모두 지우고 새로 붙이므로 자식까지 지우게 된다 — 자식이 있으면 보내지 않고
   * 실패로 알린다. 예전처럼 조용히 건너뛰면 동기화됨으로 기록돼 편집이 영영 가지 않는다.
   *
   * 바뀌지 않은 미디어는 다시 올리지 않고 Notion 의 그 블록을 둔다({@link ImageHandler.keepUploadedMedia}).
   * 블록 방식은 노트의 미디어를 둘 수 없다 — 예전처럼 모두 다시 올린다. 페이지 끝의 폴더 첨부(ADR-056)는 노트 밖의 것이라
   * 블록째 두고 새 본문을 그 앞(맨 앞)에 넣는다.
   *
   * @param expected 원격 본문이 이 지문일 때만 바꾼다({@link ReplacePageBodyOptions.expectedFingerprint}). 블록 방식은
   *   견주며 쓸 길이 없다.
   * @returns 보낸 본문 · 그 지문 · 그대로 둔 미디어({@link PushedBody})
   */
  private async pushUpdatePage(
    pageId: string,
    markdownContent: string,
    notePath: string,
    expected: string | null | undefined,
  ): Promise<PushedBody> {
    if (this.config.conversion.preferMarkdownApi !== false) {
      const deferred = deferSyncedReferences(obsidianToNotionEnhanced(markdownContent));
      const { markdown: body, kept } = await this.imageHandler.keepUploadedMedia(
        pageId,
        deferred.nfm,
        notePath,
      );
      const folderFiles = await this.folderFileLines(pageId);
      const markdown = folderFiles ? `${body}\n${folderFiles}` : body;
      const written = await replacePageBody(this.notionClient, pageId, markdown, {
        databaseIdsOfBase: (basePath) => this.databaseIdsOfBase(basePath),
        unknownTagFallbacks: unknownTagFallbacks(markdownContent),
        expectedFingerprint: expected,
      }).catch((error: unknown) => {
        if (error instanceof RemoteBodyChangedError) {
          // 다음 pull 이 수정 시각만 보고 «그대로» 라 하지 않게.
          this.markRemoteUnverified([pageId]);
          getLogger().info(`[Im-Nobsidian] ${error.message}: ${notePath}`);
        }
        throw error;
      });
      // 응답의 본문은 다시 받은 본문과 같다 — 잘렸으면 온전한 본문을 다시 받는다.
      const fingerprint =
        written.truncated || (written.unknown_block_ids ?? []).length > 0
          ? await this.drift.remoteBodyFingerprintOf(pageId)
          : remoteBodyFingerprint(written.markdown);
      return {
        fingerprint,
        unseenEdit: expected !== undefined && hasUnsentEnds(markdown, written.markdown),
        kept,
        sent: markdown,
        syncedRefs: deferred.refs,
        syncedRefText: deferred.removed,
      };
    }

    // 휴지통 자식은 children.list 에 잡히지 않으므로 여기 보이는 자식은 모두 살아 있다.
    const existingBlocks = await this.notionClient.fetchAllChildren(pageId);
    if (existingBlocks.some((b) => b.type === "child_page" || b.type === "child_database")) {
      throw new Error(
        "자식 페이지 · DB 가 있는 페이지는 블록 방식으로 본문을 보내면 자식까지 지워져 보내지 않음 — " +
          "설정 conversion.preferMarkdownApi 를 기본값(true)으로 두고 다시 push 하세요",
      );
    }

    const folderFiles = this.folderFileBlocks(existingBlocks, pageId, notePath);
    const { nfm, blocks } = blockModeBody(markdownContent);
    if (blocks.length > 0) {
      await this.notionClient.appendBlockTree(
        pageId,
        blocks,
        folderFiles.size > 0 ? { atStart: true } : undefined,
      );
    }
    const deleteSema = new Sema(this.config.advanced.concurrency);
    await Promise.all(
      existingBlocks.map(async (block) => {
        if (folderFiles.has(block.id)) return;
        await deleteSema.acquire();
        try {
          await this.notionClient.deleteBlock(block.id);
        } finally {
          deleteSema.release();
        }
      }),
    );
    return {
      fingerprint: null,
      unseenEdit: false,
      kept: [],
      sent: nfm,
      syncedRefs: [],
      syncedRefText: "",
    };
  }

  /**
   * 본문을 바꾼 뒤 코드 · 참조 · 첨부를 붙인 본문의 지문. 붙이는 사이 사람이 고쳤으면(마지막 편집자가 이 봇이 아니다)
   * 그 글이 든 본문을 «우리가 쓴 것» 으로 적지 않는다.
   */
  private async fingerprintAfterTouch(
    pageId: string,
    before: string | null,
  ): Promise<{ fingerprint: string | null; unseenEdit: boolean }> {
    const fingerprint = await this.drift.remoteBodyFingerprintOf(pageId);
    const { botUserId } = this.observation.context;
    const editor = editorOf(await this.notionClient.getPage(pageId));
    const unseenEdit = botUserId !== null && editor !== null && editor !== botUserId;
    return unseenEdit ? { fingerprint: before, unseenEdit } : { fingerprint, unseenEdit };
  }

  /**
   * 보내는 사이 Notion 에서 더한 글이 있다 — 원격 본문을 모르는 것으로 적어 다음 pull 이 받게 한다. 그 전에 push 하면
   * pull 을 먼저 하라며 거절한다.
   */
  private leaveForPull(recordId: string, pageId: string, path: string): void {
    this.stateDb.setNotionBodyFingerprint(recordId, null);
    this.markRemoteUnverified([pageId]);
    getLogger().info(
      `[Im-Nobsidian] 보내는 사이 Notion 에서 고친 글이 있어 다음 pull 에서 받음: ${path}`,
    );
  }

  /**
   * 노트 페이지의 폴더 첨부 줄(ADR-056) — 본문을 통째로 바꿀 때 받은 줄 그대로 끝에 되실어야 Notion 이 그 블록을 둔다
   * ({@link ImageHandler.keepUploadedMedia} 와 같은 실측). 이 페이지에 적어 둔 폴더 첨부가 없으면 읽지 않는다. 읽지 못하면
   * 던진다 — 모르고 바꾸면 폴더 첨부가 지워진다.
   */
  private async folderFileLines(pageId: string): Promise<string> {
    const ids = new Set(folderFileIdsOf(this.stateDb, pageId).values());
    if (ids.size === 0) return "";
    const remote = (await this.notionClient.getPageMarkdown(pageId)).markdown;
    return (folderFilesInNote(remote, { knownIds: ids })?.lines ?? []).join("\n");
  }

  /**
   * 블록 방식으로 바꿀 본문에서 남길 폴더 첨부 블록(ADR-056) — 맨 위 블록 가운데 {@link isFolderFileBlock}. 예전에는 함께 지우고
   * 기록을 놓아 노트를 고칠 때마다 폴더 첨부를 다시 올렸다.
   *
   * 맨 위에 없는 폴더 첨부(Notion 에서 토글 안으로 옮긴 것)는 그 토글과 함께 지워진다 — 기록을 놓아 이어지는 첨부 push 가
   * 페이지 끝에 다시 올리게 한다. 두면 볼트의 기록만 남아 다음 pull 이 Notion 에서 지운 파일로 본다.
   */
  private folderFileBlocks(
    blocks: ReadonlyArray<{ readonly id: string; readonly type: string }>,
    pageId: string,
    notePath: string,
  ): Set<string> {
    const recorded = folderFileIdsOf(this.stateDb, pageId);
    const ids = new Set(recorded.values());
    const kept = blocks.filter((block) => isFolderFileBlock(block, ids));
    const keptIds = new Set(kept.map((block) => notionFileIdOf(fileUrlOfBlock(block) ?? "")));
    const lost = [...recorded].filter(([, fileId]) => !keptIds.has(fileId));
    for (const [localPath] of lost) {
      this.stateDb.deleteFileRegistry(localPath);
      forgetFolderFileId(this.stateDb, pageId, localPath);
    }
    if (lost.length > 0) {
      getLogger().info(
        `[Im-Nobsidian] 블록 방식으로 본문을 바꾸며 맨 위에 없던 폴더 첨부 ${lost.length}개를 다시 올림 (${notePath})`,
      );
    }
    return new Set(kept.map((block) => block.id));
  }

  /**
   * 자리표시로 보낸 코드를 채우고(S-22) 동기화 블록 참조를 붙인다({@link deferSyncedReferences}) — 본문을
   * 바꾼 뒤(블록 방식이면 옛 블록을 지운 뒤) 부른다.
   *
   * 채우다 멈추면 지금 원격을 «지난번에 본 원격» 으로 적고 던진다 — 원격은 이 도구가 막 쓴
   * 본문이다. 다음 push(이번 실행의 재시도 포함)는 이 쓰기를 pull 하지 않은 Notion 편집으로 보지
   * 않고 본문을 다시 보내 채운다. 그 사이 pull 도 받을 것이 없다고 본다 — 자리표시가 든 본문을
   * 노트로 받거나 충돌로 올리지 않는다. 레코드의 내용 해시는 그대로라 로컬은 여전히 올릴 변경이다.
   *
   * @returns 채웠으면 true — 본문이 바뀌었다.
   */
  private async fillDeferredBlocks(
    recordId: string,
    pageId: string,
    deferredCode: readonly DeferredCode[],
    syncedRefs: readonly DeferredSyncedRef[],
  ): Promise<boolean> {
    try {
      const filled = await fillDeferredCode(this.notionClient, pageId, deferredCode);
      return (await fillSyncedReferences(this.notionClient, pageId, syncedRefs)) || filled;
    } catch (error) {
      try {
        const page = await this.notionClient.getPage(pageId);
        this.observation.record(recordId, page, await this.drift.remoteBodyFingerprintOf(pageId));
      } catch (readError) {
        getLogger().warn(
          `[Im-Nobsidian] 코드 · 참조를 채우다 멈춘 페이지를 다시 읽지 못함 — 다음 push 가 pull 을 먼저 ` +
            `하라며 거절하면 pull 한 뒤 다시 push 하세요: ${
              readError instanceof Error ? readError.message : String(readError)
            }`,
        );
      }
      throw error;
    }
  }
}

/**
 * 원격 본문이 지녀야 할 지문 — 덮어써도 되면 undefined(견주지 않음), 쓰다 끊긴 본문이면 null(지금 읽은 것이 기준).
 */
function bodyExpectation(
  record: SyncRecord,
  overwrites: boolean,
  interrupted: boolean,
): string | null | undefined {
  if (overwrites) return undefined;
  return interrupted ? null : record.notionBodyFingerprint;
}

/**
 * 블록 방식 push 의 본문 — Markdown API 경로와 같은 NFM 을 Notion 이 그 NFM 을 읽는 규칙대로 블록으로
 * 만든다(ADR-035). 북마크는 볼트의 링크 쌍에서 주소를 받아 새로 만든다.
 */
function blockModeBody(markdownContent: string): { nfm: string; blocks: NfmBlock[] } {
  const nfm = obsidianToNotionEnhanced(markdownContent);
  return { nfm, blocks: nfmToBlocks(nfm, { bookmarks: vaultBookmarks(markdownContent) }) };
}

/** 보내지 않은 행 속성 가운데 아이콘 · 커버 · 보관은 뺀다 — 속성이 아니라 페이지의 것으로 따로 보낸다. */
function withoutDecorations(skipped: readonly string[]): string[] {
  return skipped.filter((key) => !isDecorationKey(key));
}

/** Notion 에서 지운 페이지를 고치지 않는 이유 — 실제 push 는 충돌로 남기고, dry-run 은 이유만 보인다. */
function trashedPageRefusal(path: string): string {
  return (
    `Notion 에서 지운 페이지라 올리지 않음 — 충돌로 남긴다. 충돌 해결에서 로컬 유지(새 페이지로 ` +
    `다시 만들기)나 원격 유지(볼트에서 지우기)를 고르세요: ${path}`
  );
}

/**
 * 페이지가 이미 그 자리에 있나 — 행이면 그 DB, 페이지면 그 부모 페이지. 옮기다 끊긴 것을 알아보는 데 쓴다.
 */
function placedAt(page: PageObjectResponse, targetId: string, asRow: boolean): boolean {
  const parent = page.parent as { type?: string; page_id?: string; database_id?: string };
  const at = asRow
    ? parent.type === "data_source_id" || parent.type === "database_id"
      ? parent.database_id
      : undefined
    : parent.type === "page_id"
      ? parent.page_id
      : undefined;
  return at !== undefined && notionIdsEqual(at, targetId);
}
