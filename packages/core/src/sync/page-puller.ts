import type { FileHandler } from "./file-handler.js";
import {
  embeddedNamesOf,
  folderFilesOf,
  folderFileIdsOf,
  isFolderFileBlock,
  noteFolderFilesOfPage,
  rootFilesPageOf,
  type FolderFileRef,
} from "./folder-files.js";
import { fileUrlOfBlock } from "../utils/notion-file-url.js";
import { DECORATION_KEYS } from "../notion/decoration-values.js";
import type { PageObjectResponse } from "@notionhq/client/build/src/api-endpoints.js";
import {
  extractChildTags,
  hasBodyBesidesChildren,
  type ChildTag,
} from "../converter/child-tags.js";
import { notionBodyToObsidian, pageBlocksToObsidian } from "./page-body.js";
import {
  notionBlockLinkIds,
  resolveNotionBlockLinks,
  resolveNotionIdWikilinks,
  type LinkTextOf,
  sameAsPendingLinks,
} from "../converter/notion-id-links.js";
import { readBlockAnchors } from "./block-anchors.js";
import type { ConversionPipeline } from "../converter/pipeline.js";
import { isCompactExport } from "../converter/post-processors/block-spacer.js";
import type { NotionClient } from "../notion/client.js";
import {
  isNotionAccessDenied,
  isNotionObjectNotFound,
  isTrashedOrArchived,
} from "../notion/client.js";
import type { PropertyMapper } from "../notion/property-mapper.js";
import type { IStateDB } from "../state/state-db-interface.js";
import type { Config } from "../types/config.js";
import type { ConversionContext, PreserveMarker } from "../types/convert.js";
import type { Conflict, RemoteChange, SyncRecord } from "../types/sync.js";
import { inClaimOrder, pagePathCandidates } from "../utils/db-row-path.js";
import { computeHash } from "../utils/hash.js";
import { normalizeNotionId, notionIdsEqual } from "../utils/id.js";
import { getLogger } from "../utils/logger.js";
import { sanitizeFileName } from "../utils/sanitize.js";
import { stripMarkdownExtension } from "../utils/markdown-path.js";
import { resolvePullConflict, sameNoteContent } from "./conflict-detector.js";
import type { DatabaseDiscovery } from "./database-discovery.js";
import type { DatabaseSyncer, PlannedResolution } from "./database-syncer.js";
import {
  childFolderOf,
  folderNoteOf,
  isFolderRecord,
  isFolderNotePath,
} from "./folder-container.js";
import type { FolderPlacement } from "./folder-placement.js";
import { uploadedFileNameFromUrl, type ImageHandler } from "./image-handler.js";
import { PageDecorations } from "./page-decorations.js";
import { moveOrigin } from "./local-moves.js";
import { extractAliases, extractTitle, followsFileName } from "./note-title.js";
import { extractParentId } from "./notion-parent.js";
import { isDatabaseMode } from "./parent-mode.js";
import type { PullOutcome } from "./pull-outcome.js";
import { applyRemoteDeletion, type RemoteDeletionOutcome } from "./remote-deletion.js";
import type { RemoteDetector } from "./remote-detector.js";
import type { RemoteDriftChecker } from "./remote-drift.js";
import { remoteBodyFingerprint } from "./remote-observation.js";
import { formSourceOf, type NotionMetaStore } from "./notion-meta-store.js";
import type { RunObservation } from "./run-observation.js";
import type { LocalForms } from "./local-forms.js";
import type { NoteLinks } from "./note-links.js";
import { readLocalNote, type VaultFS } from "./vault-fs.js";
import {
  findUntrackedNote,
  plannedRelinkRecord,
  relinkConflict,
  relinkOutcome,
} from "./untracked-note.js";
import { foldedOwnerOf, pathKey } from "../utils/path-key.js";

/**
 * 원격 페이지를 볼트에 받는다(pull) — Notion 에서 새로 생긴 페이지는 노트로 쓰고, 바뀐 페이지는
 * 로컬과 견줘 받거나 충돌로 남기고, 지운 페이지는 전략에 따라 지운다.
 *
 * 원격 페이지를 볼트에 쓸 본문으로 렌더하는 일({@link renderRemotePage})은 충돌 해소도 같이 쓴다 —
 * 받을 때와 «원격 유지» 로 해소할 때 같은 노트가 써져야 한다.
 */
/** 새로 받은 페이지의 노트 기록에 드는 것 — {@link PagePuller.recordPulledNote}. */
interface PulledNote {
  readonly pageId: string;
  readonly page: PageObjectResponse;
  readonly fingerprint: string | null;
  readonly parentId: string | null;
  readonly fileType: "file" | "folder-note";
  readonly title: string;
}

/**
 * 새 페이지를 받은 결과 — 쓴 노트(폴더) 경로. `excluded` 는 동기화에서 뺀 자리라 받지 않았다. `relinked` 는 상태 기록에 없던
 * 같은 자리의 노트를 이 페이지와 다시 이었다(P7) — 그때 `written` 은 원격으로 덮었고 `conflict` 는 충돌로 남겼다.
 */
export interface PulledCreate {
  readonly path: string;
  readonly excluded?: true;
  readonly relinked?: true;
  readonly written?: true;
  readonly conflict?: Conflict;
  /** 폴더로만 받는 페이지의 폴더가 이미 있었다 — 그 폴더를 이었다. 만든 것으로 세지 않는다. */
  readonly folderExisted?: true;
}

/** 경로 고르기 결과 — `existing` 은 상태 기록에 없는 노트가 이미 있는 자리다(이 페이지 id 를 단 이름 · 자연 이름). */
interface ClaimedPath {
  readonly path: string;
  readonly existing?: "own" | "name";
}

export class PagePuller {
  private dbSchemaLoaded = false;
  private _pullImageCount = 0;
  private _pullFileCount = 0;

  // 이번 pull 실행에서 이미 배정된 파일 경로. 워커 풀이 동시에 도는 동안 동명 페이지가
  // 같은 경로를 골라 서로를 덮어쓰는 것을 막는다({@link resolveUniqueFilePath}).
  // 실행마다 비운다 — 지난 실행에서 삭제된 경로를 영구히 막지 않기 위해.
  // 열쇠는 `pathKey` — 대소문자만 다른 두 이름은 macOS · Windows 에서 한 파일이다. 값은 고른 그대로의 경로.
  private readonly claimedPaths = new Map<string, string>();

  // 제목이 같은 새 페이지끼리 경로를 고르는 차례({@link orderCreates}) — 페이지 → 앞 차례가 경로를 고르면
  // 풀리는 약속과 내 차례를 끝내는 함수.
  private readonly claimTurns = new Map<
    string,
    { readonly previous: Promise<void>; readonly release: () => void }
  >();

  // Notion 에서 사라져 볼트에서 지운 페이지의 하위 폴더 — pull 이 마칠 때 비었으면 지운다({@link removeVacatedFolders}).
  private readonly vacatedFolders = new Set<string>();

  /**
   * 이번 pull 을 시작할 때 Notion 과 이은 노트가 하나도 없었다 — 상태 DB 를 잃었거나 처음 잇는 볼트다. 그때는 자연 이름에
   * 있는 노트의 글이 달라도 다시 잇는다({@link relinkExistingNote}). 시작할 때 정한다 — 받는 동안 기록이 생긴다.
   */
  private unlinkedVault = false;

  /** 이번 pull 을 시작할 때 Notion 과 이은 노트가 하나도 없었나 — DB 행 받기도 같은 판정을 쓴다. */
  get unlinkedVaultAtStart(): boolean {
    return this.unlinkedVault;
  }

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
    private readonly propertyMapper: PropertyMapper,
    private readonly databaseSyncer: DatabaseSyncer,
    private readonly observation: RunObservation,
    private readonly drift: RemoteDriftChecker,
    private readonly placement: FolderPlacement,
    private readonly detector: RemoteDetector,
    private readonly discovery: DatabaseDiscovery,
    private readonly fileHandler: FileHandler,
    private readonly noteLinks: NoteLinks,
    private readonly localForms: LocalForms,
    /** 메타 DB(ADR-061) — 없으면 받기 직전의 로컬 노트로만 로컬 표기를 되살린다. */
    private readonly metaStore?: NotionMetaStore,
  ) {}

  /**
   * pull 을 시작한다 — 지난 실행의 경로 선점 장부와 내려받은 수를 비운다. 장부를 비우지 않으면
   * 지난 실행에서 삭제된 경로를 계속 막는다.
   */
  beginPull(): void {
    this.claimedPaths.clear();
    for (const turn of this.claimTurns.values()) turn.release();
    this.claimTurns.clear();
    this._pullImageCount = 0;
    this._pullFileCount = 0;
    this.vacatedFolders.clear();
    this.unlinkedVault = !this.stateDb.getAll().some((record) => record.notionPageId !== null);
    this.metaStore?.startRun();
  }

  /**
   * 로컬 표기를 되살릴 노트 — 로컬 노트가 없거나 마지막 동기화 뒤 고치지 않았으면 메타 DB 의 노트(ADR-061). 다른 볼트가
   * 올린 주석 · 콜아웃 접힘 · 표 정렬이 이 볼트에도 온다. 로컬에서 고친 노트는 로컬 노트로 — 고친 것을 덮지 않는다.
   */
  private async formSource(
    pageId: string,
    local: string | undefined,
    record: SyncRecord | null,
  ): Promise<{ content: string | undefined; markers: PreserveMarker[] }> {
    const own = record === null ? [] : this.stateDb.getPreserveMarkers(record.obsidianPath);
    const meta = await formSourceOf(
      this.metaStore,
      pageId,
      local,
      record?.contentHash ?? null,
      computeHash,
    );
    if (meta) return { content: meta.note, markers: meta.markers };
    return { content: local, markers: own };
  }

  /**
   * 이번 pull 이 지운 페이지의 폴더가 비었으면 지운다 — 안쪽부터, 그래야 바깥이 빈다. 예전에는 노트만 지우고
   * 폴더를 남겨 볼트에 빈 폴더가 쌓였다. 사용자 파일 · 숨김 파일이 하나라도 남은 폴더는 둔다
   * ({@link VaultFS.removeEmptyFolder}).
   */
  async removeVacatedFolders(): Promise<void> {
    const folders = [...this.vacatedFolders].sort(
      (a, b) => b.split("/").length - a.split("/").length,
    );
    this.vacatedFolders.clear();
    for (const folder of folders) {
      try {
        await this.vaultFs.removeEmptyFolder?.(folder);
      } catch (error) {
        getLogger().warn(`[Im-Nobsidian] 빈 폴더 ${folder} 를 지우지 못함:`, error);
      }
    }
  }

  /**
   * 원격에서 사라진 페이지의 하위 폴더를 적어 둔다 — 그 아래 페이지도 함께 사라졌으면 pull 끝에 빈다. 볼트 맨 위와
   * DB 폴더는 적지 않는다 — DB 는 페이지가 아니다.
   */
  private noteVacatedFolder(record: SyncRecord): void {
    const lookup = this.placement.folderLookup();
    if (isFolderRecord(record) && lookup.databaseAt(record.obsidianPath)) return;
    const folder = childFolderOf(record, lookup);
    if (folder !== "" && !lookup.databaseAt(folder)) this.vacatedFolders.add(folder);
  }

  /** 이번 pull 이 내려받은 이미지 수. */
  get imageCount(): number {
    return this._pullImageCount;
  }

  /** 이번 pull 이 내려받은 첨부 파일 수. */
  get fileCount(): number {
    return this._pullFileCount;
  }

  /**
   * 이번 pull 의 변경을 일할 차례로 — 제목이 같은 새 페이지끼리 ID 순으로 경로를 고른다(B10).
   *
   * 워커 풀에서는 먼저 준비된 페이지가 자연 이름을 얻어, 같은 이름의 두 페이지가 실행마다 · 볼트마다 다른
   * 경로를 얻었다. 그래서 그 페이지들을 놓인 자리 안에서 ID 순으로 바꿔 놓고, 뒤 차례는 앞 차례가 경로를 고를
   * 때까지 기다린다. 돌려준 차례대로 일을 시작해야 한다 — 앞 차례가 늘 먼저 시작하므로 서로 기다리는 일은 없다.
   */
  async orderCreates<T extends RemoteChange>(changes: readonly T[]): Promise<T[]> {
    const names = new Map<T, string>();
    for (const change of changes) {
      if (change.type !== "created" || change.title === undefined) continue;
      names.set(change, await this.fileNameFor(change.pageId, change.title));
    }
    const titleOf = (change: T): string | null => names.get(change) ?? null;
    const counts = new Map<string, number>();
    for (const change of changes) {
      const title = titleOf(change);
      if (title !== null) counts.set(title, (counts.get(title) ?? 0) + 1);
    }
    const shared = (change: T): string | null => {
      const title = titleOf(change);
      return title !== null && counts.get(title)! > 1 ? title : null;
    };

    const ordered = inClaimOrder(
      changes,
      (change) => shared(change) !== null,
      (c) => c.pageId,
    );
    const lastTurn = new Map<string, Promise<void>>();
    for (const change of ordered) {
      const title = shared(change);
      if (title === null) continue;
      let release!: () => void;
      const claimed = new Promise<void>((resolve) => (release = resolve));
      this.claimTurns.set(normalizeNotionId(change.pageId), {
        previous: lastTurn.get(title) ?? Promise.resolve(),
        release,
      });
      lastTurn.set(title, claimed);
    }
    return ordered;
  }

  /**
   * 새로 받을 페이지의 파일 이름(확장자 없이) — 노트를 올린 볼트가 제목과 다르게 지었으면 그 이름(ADR-078), 아니면 제목으로.
   */
  async fileNameFor(pageId: string, title: string): Promise<string> {
    return (await this.metaStore?.placeOf(pageId))?.file ?? sanitizeFileName(title);
  }

  /**
   * @returns 쓴 노트(폴더) 경로. 동기화에서 뺀 자리에 놓일 페이지면 `excluded` — 받지 않았다.
   */
  async pullCreate(pageId: string): Promise<PulledCreate> {
    try {
      return await this.createPulledPage(pageId);
    } finally {
      // 경로를 고르기 전에 실패해도 뒤 차례를 풀어 준다.
      this.claimTurns.get(normalizeNotionId(pageId))?.release();
    }
  }

  /**
   * 새 원격 페이지가 동기화에서 뺀 자리(paths · `.im-nobsidian-ignore`)에 놓일 것이면 그 자리 — 아니면 null.
   * dry-run 이 받지 않을 것을 미리 알리는 데 쓴다. 볼트도 상태 DB 도 바꾸지 않는다.
   */
  async plannedExclusion(pageId: string): Promise<string | null> {
    if (!this.vaultFs.excludesPath) return null;
    const page = this.detector.discoveredPage(pageId) ?? (await this.notionClient.getPage(pageId));
    return this.excludedCreatePath(
      await this.resolveParentPath(page),
      await this.fileNameFor(pageId, this.notionClient.extractTitle(page)),
    );
  }

  /**
   * dry-run — 새 페이지를 실제 pull 이 받을 자리(부모의 자리 + 제목). 그 안에서 찾은 DB 의 폴더를 실제처럼 그 옆에 둔다 — 예전에는
   * 자리를 몰라 `databases/` 아래로 보였다. 같은 이름이 있으면 실제 pull 은 접미사를 붙이지만 여기서는 붙이지 않는다(선점하지
   * 않는다). 볼트도 상태 DB 도 바꾸지 않는다.
   */
  async plannedNotePath(pageId: string): Promise<string> {
    const page = this.detector.discoveredPage(pageId) ?? (await this.notionClient.getPage(pageId));
    const parent = await this.resolveParentPath(page);
    const name = `${await this.fileNameFor(pageId, this.notionClient.extractTitle(page))}.md`;
    return parent ? `${parent}/${name}` : name;
  }

  /**
   * dry-run — 실제 pull({@link createPulledPage})이 이 새 페이지를 새로 받지 않고 상태 기록에 없던 노트 · 폴더와 다시 잇는가(P7).
   * 다시 이을 노트(`note` — 충돌로 남길 것이면 `conflict`) · 이미 있는 폴더(`folder` — 폴더로만 받는 페이지), 아니면 null.
   * 그 자리에 무엇이 있을 때만 본문을 받아 실제 pull 처럼 렌더해 견준다 — 미디어는 받되 볼트에 쓰지 않는다
   * ({@link ImageHandler.preview}). `taken` 은 이번 미리 보기가 이미 이은 자리({@link pathKey}) — 고르면 더한다. 볼트도 상태 DB 도
   * 바꾸지 않는다.
   */
  async plannedRelink(
    pageId: string,
    taken: Set<string>,
  ): Promise<{
    readonly path: string;
    readonly kind: "note" | "folder";
    readonly conflict?: Conflict;
  } | null> {
    const page = this.detector.discoveredPage(pageId) ?? (await this.notionClient.getPage(pageId));
    const title = this.notionClient.extractTitle(page);
    const safeName = await this.fileNameFor(pageId, title);
    const parentPath = await this.resolveParentPath(page);
    if (this.excludedCreatePath(parentPath, safeName) !== null) return null;
    const folder = parentPath ? `${parentPath}/${safeName}` : safeName;
    const untrackedIn = (dir: string) =>
      findUntrackedNote(this.stateDb, this.vaultFs, dir, safeName, pageId, (key) => taken.has(key));
    const folderExists = async () =>
      !taken.has(pathKey(folder)) &&
      this.stateDb.getByPath(folder) === null &&
      (await this.vaultFs.exists(folder));
    // 그 자리에 아무것도 없으면 새로 받는다 — 본문을 받지 않는다(미리 보기를 가볍게).
    if (
      !(await untrackedIn(parentPath)) &&
      !(await untrackedIn(folder)) &&
      !(await folderExists())
    ) {
      return null;
    }

    const fetched = await this.fetchPageMarkdown(pageId);
    const hasChildPages = this.hasChildContainers(pageId, fetched.children);
    const folderOnly =
      (hasChildPages && !fetched.hasBody) ||
      (fetched.folderFiles !== null && (hasChildPages || fetched.folderFiles.named));
    if (folderOnly) {
      // 폴더로만 받는 페이지 — 그 폴더가 이미 있으면 만들지 않는다.
      if (!(await folderExists())) return null;
      taken.add(pathKey(folder));
      return { path: folder, kind: "folder" };
    }
    const found = await untrackedIn(hasChildPages ? folder : parentPath);
    if (!found) return null;
    const local = await readLocalNote(this.vaultFs, found.path);
    if (local === undefined) return null;
    const rendered = await this.imageHandler.preview(() =>
      this.renderPageNote({
        pageId,
        page,
        fetched,
        filePath: found.path,
        title,
        titleFollowsName: extractTitle(found.path) === title,
        downloadMedia: true,
        local: { content: local, markers: [] },
        adoptLocalMedia: true,
      }),
    );
    const same =
      sameNoteContent(local, rendered.content) || sameAsPendingLinks(local, rendered.content);
    const outcome = relinkOutcome(
      found.existing,
      same,
      this.unlinkedVault,
      this.config.sync.conflictStrategy,
    );
    if (outcome === null) return null;
    taken.add(pathKey(found.path));
    if (outcome !== "conflict") return { path: found.path, kind: "note" };
    const parentId = await extractParentId(this.notionClient, page);
    return {
      path: found.path,
      kind: "note",
      conflict: relinkConflict({
        record: plannedRelinkRecord({
          path: found.path,
          pageId,
          parentId,
          remote: rendered.content,
          lastEdited: page.last_edited_time,
          fileType: hasChildPages ? "folder-note" : "file",
        }),
        path: found.path,
        local,
        remote: rendered.content,
        pageId,
        lastEdited: page.last_edited_time,
        title,
      }),
    };
  }

  /**
   * 새 페이지가 놓일 자리가 뺀 자리인가 — 부모 폴더 · 노트 이름 · 폴더 노트가 될 때의 폴더를 본다. 받기 전에는 폴더 노트가
   * 될지 모른다(본문을 받아 봐야 안다) — 어느 쪽이든 빠지면 뺀다. 자연 이름으로 보고, 같은 이름이 있을 때 붙는 id 접미사는
   * 보지 않는다.
   */
  private excludedCreatePath(parentPath: string, safeName: string): string | null {
    const excludes = this.vaultFs.excludesPath?.bind(this.vaultFs);
    if (!excludes) return null;
    const folder = parentPath ? `${parentPath}/${safeName}` : safeName;
    const note = `${folder}.md`;
    const blocked =
      (parentPath !== "" && excludes(parentPath, "folder")) ||
      excludes(note) ||
      excludes(folder, "folder");
    return blocked ? note : null;
  }

  private async createPulledPage(pageId: string): Promise<PulledCreate> {
    const page = this.detector.discoveredPage(pageId) ?? (await this.notionClient.getPage(pageId));
    const title = this.notionClient.extractTitle(page);
    const safeName = await this.fileNameFor(pageId, title);

    const parentPath = await this.resolveParentPath(page);
    // 뺀 자리에 놓일 페이지는 받지 않는다 — 받은 노트는 목록에서 빠져 push 가 보지 못하고, 사용자가 뺀 폴더에 파일이 생긴다.
    const excluded = this.excludedCreatePath(parentPath, safeName);
    if (excluded !== null) return { path: excluded, excluded: true };

    const fetched = await this.fetchPageMarkdown(pageId);
    const hasChildPages = this.hasChildContainers(pageId, fetched.children);
    // 본문이 폴더 첨부뿐이면 폴더다 — 자식이 없는 페이지는 push 가 남긴 표시(캡션 = 파일 이름)가 있을 때만(ADR-054).
    const folderFiles =
      fetched.folderFiles && (hasChildPages || fetched.folderFiles.named)
        ? fetched.folderFiles.files
        : null;
    if ((hasChildPages && !fetched.hasBody) || folderFiles) {
      const created = await this.createFolderOnly(
        pageId,
        page,
        fetched.fingerprint,
        parentPath,
        safeName,
      );
      if (folderFiles) await this.receiveFolderFiles(created.path, pageId, folderFiles);
      return created;
    }

    // 노트를 올린 볼트가 폴더 옆에 두었으면(`X.md` + `X/`) 같은 자리에 — 하위 페이지는 `X/` 에 든다(P29 · 메타 DB).
    const beside = hasChildPages && (await this.metaStore?.placeOf(pageId))?.layout === "beside";
    const asFolderNote = hasChildPages && !beside;
    const fileType: "file" | "folder-note" = asFolderNote ? "folder-note" : "file";
    const childFolder = parentPath ? `${parentPath}/${safeName}` : safeName;
    const noteDir = asFolderNote ? childFolder : parentPath;
    if (hasChildPages) await this.vaultFs.ensureFolder(childFolder);
    const claim = await this.resolveUniqueFilePath(noteDir, safeName, pageId, { adopt: true });
    let filePath = claim.path;
    const render = async (path: string, local?: string) =>
      await this.renderPageNote({
        pageId,
        page,
        fetched,
        filePath: path,
        title,
        titleFollowsName: extractTitle(path) === title,
        downloadMedia: true,
        ...(local !== undefined
          ? { local: { content: local, markers: [] }, adoptLocalMedia: true }
          : { local: await this.formSource(pageId, undefined, null) }),
      });

    // 부모 해소는 파일 기록 전에 끝낸다. parent 가 block 일 때 resolveBlockToPageId 가
    // API 를 호출(429 가능)하는데, 이를 writeFile 뒤에 두면 기록만 되고 sync_state 등록 전에
    // throw → 재시도 시 같은 페이지가 `(1)` 로 재생성되며 첫 파일이 고아가 된다. 기록↔등록
    // 사이에는 throw 가능한 원격 호출을 두지 않는다(원자적 등록 보장).
    const resolvedParentId = await extractParentId(this.notionClient, page);
    const note = {
      pageId,
      page,
      fingerprint: fetched.fingerprint,
      parentId: resolvedParentId,
      fileType,
      title,
    };

    let rendered: { content: string; properties: Record<string, unknown> };
    if (claim.existing) {
      const local = await readLocalNote(this.vaultFs, filePath);
      rendered = await render(filePath, local);
      const relinked =
        local === undefined
          ? null
          : this.relinkExistingNote(filePath, claim.existing, local, rendered, note);
      if (relinked) {
        await this.receiveNoteFiles(filePath, fileType, pageId, fetched);
        return relinked;
      }
      // 자연 이름에 있던 다른 노트다 — 예전처럼 id 를 붙인 새 이름으로 받는다.
      this.claimedPaths.delete(pathKey(filePath));
      filePath = (await this.resolveUniqueFilePath(noteDir, safeName, pageId)).path;
      rendered = await render(filePath);
    } else {
      rendered = await render(filePath);
    }

    await this.vaultFs.writeFile(filePath, rendered.content);
    await this.recordPulledNote(filePath, note, {
      content: rendered.content,
      properties: rendered.properties,
      status: "synced",
    });
    await this.receiveNoteFiles(filePath, fileType, pageId, fetched);
    return { path: filePath };
  }

  /** 새로 받은 노트 페이지의 폴더 첨부를 그 노트의 폴더에 받는다(ADR-056) — 폴더 노트는 그 폴더, 노트는 이름의 폴더. */
  private async receiveNoteFiles(
    filePath: string,
    fileType: "file" | "folder-note",
    pageId: string,
    fetched: { readonly noteFiles: readonly FolderFileRef[]; readonly noteFilesComplete: boolean },
  ): Promise<void> {
    if (fetched.noteFiles.length === 0) return;
    await this.receiveFolderFiles(
      childFolderOf({ fileType, obsidianPath: filePath }, this.placement.folderLookup()),
      pageId,
      fetched.noteFiles,
      fetched.noteFilesComplete,
    );
  }

  /**
   * 상태 기록에 없는 노트가 이 페이지가 놓일 자리에 이미 있다 — 상태 DB 를 잃었거나 처음 잇는 볼트다(P7).
   * 예전에는 남의 노트로 보고 id 를 붙인 이름으로 또 받아 모든 노트가 두 벌이 됐다(push 는 모든 페이지를 또 만들었다).
   * 받은 글과 견줘 {@link relinkOutcome} 대로 잇는다 — 잇지 않으면 null(id 를 단 새 이름으로 받는다).
   */
  private relinkExistingNote(
    filePath: string,
    existing: "own" | "name",
    local: string,
    rendered: { content: string; properties: Record<string, unknown> },
    note: PulledNote,
  ): Promise<PulledCreate> | null {
    const same =
      sameNoteContent(local, rendered.content) || sameAsPendingLinks(local, rendered.content);
    const outcome = relinkOutcome(
      existing,
      same,
      this.unlinkedVault,
      this.config.sync.conflictStrategy,
    );
    if (outcome === null) return null;
    return (async () => {
      if (outcome === "relink") {
        await this.recordPulledNote(filePath, note, {
          content: rendered.content,
          properties: rendered.properties,
          status: "synced",
          // 같으면 로컬 글로 적어 바뀐 것이 없게 · local-first 는 받은 글로 적어 다음 push 가 로컬을 올리게.
          hashOf: same ? local : rendered.content,
          ...(same ? {} : { differsOnDisk: true as const }),
        });
        return { path: filePath, relinked: true };
      }
      if (outcome === "overwrite") {
        await this.vaultFs.writeFile(filePath, rendered.content);
        await this.recordPulledNote(filePath, note, {
          content: rendered.content,
          properties: rendered.properties,
          status: "synced",
        });
        return { path: filePath, relinked: true, written: true };
      }
      await this.recordPulledNote(filePath, note, {
        content: rendered.content,
        properties: rendered.properties,
        status: "conflict",
        snapshot: null,
        differsOnDisk: true,
      });
      const conflict = relinkConflict({
        record: this.stateDb.getByPath(filePath)!,
        path: filePath,
        local,
        remote: rendered.content,
        pageId: note.pageId,
        lastEdited: note.page.last_edited_time,
        title: note.title,
      });
      return { path: filePath, relinked: true, conflict };
    })();
  }

  /**
   * 받은 노트를 상태 기록 · 위키링크 표에 적는다. 해시는 `hashOf`(기본은 받은 글), 지난 사본은 `snapshot`(기본은 받은 글 —
   * 충돌로 이은 노트는 공통 조상을 모르므로 null). `differsOnDisk` 는 노트가 적는 해시와 다르다는 뜻이다 — stat 을 적지 않아
   * 변경 확인이 내용을 읽게 한다. 적으면 stat 이 맞아 바뀐 노트를 읽지 않고 지나쳤다(B5).
   */
  private async recordPulledNote(
    filePath: string,
    note: PulledNote,
    input: {
      readonly content: string;
      readonly properties: Record<string, unknown>;
      readonly status: "synced" | "conflict";
      readonly hashOf?: string;
      readonly snapshot?: null;
      readonly differsOnDisk?: true;
    },
  ): Promise<void> {
    const pullStat = input.differsOnDisk ? null : await this.vaultFs.getFileStat(filePath);
    this.stateDb.transaction(() => {
      this.stateDb.upsert({
        obsidianPath: filePath,
        notionPageId: note.pageId,
        notionParentId: note.parentId,
        contentHash: computeHash(input.hashOf ?? input.content),
        ...this.observation.fieldsOf(note.page, note.fingerprint),
        localLastModified: new Date().toISOString(),
        syncDirection: "both",
        fileType: note.fileType,
        status: input.status,
        baseSnapshot: input.snapshot === null ? null : Buffer.from(input.content, "utf-8"),
        localMtime: pullStat?.mtime ?? null,
        localFileSize: pullStat?.size ?? null,
      });
      this.stateDb.upsertWikilink({
        obsidianPath: filePath,
        notionPageId: note.pageId,
        title: note.title,
        aliases: extractAliases(input.properties),
      });
    });
  }

  /**
   * 자식 말고 본문이 없는 페이지는 폴더로만 받는다 — 노트를 쓰지 않고 폴더 경로를 추적한다(폴더 레코드).
   *
   * push 가 폴더 노트 없는 폴더로 만든 페이지가 그렇다. 그 볼트에서는 폴더 레코드라 노트가 없는데, 새 볼트로
   * 받으면 자식 태그가 `[[자식]]` 줄로 바뀐 본문을 «본문» 으로 보고 `X/X.md` 를 썼다(실데이터 재왕복 19 폴더).
   * 본문이 생기면 다음 pull 이 폴더 노트로 받는다({@link pullFolderRecord}).
   */
  private async createFolderOnly(
    pageId: string,
    page: PageObjectResponse,
    fingerprint: string | null,
    parentPath: string,
    safeName: string,
  ): Promise<PulledCreate> {
    const folderPath = stripMarkdownExtension(
      (await this.resolveUniqueFilePath(parentPath, safeName, pageId)).path,
    );
    const resolvedParentId = await extractParentId(this.notionClient, page);
    // 상태 DB 를 잃은 볼트에서는 그 폴더가 이미 있다 — 만든 것이 아니라 이은 것이다(P7, ADR-049).
    const existed = await this.vaultFs.exists(folderPath);
    await this.vaultFs.ensureFolder(folderPath);
    this.stateDb.upsert({
      obsidianPath: folderPath,
      notionPageId: pageId,
      notionParentId: resolvedParentId,
      contentHash: "",
      ...this.observation.fieldsOf(page, fingerprint),
      localLastModified: new Date().toISOString(),
      syncDirection: "both",
      fileType: "folder-only",
      status: "synced",
    });
    return existed ? { path: folderPath, folderExisted: true } : { path: folderPath };
  }

  /**
   * dry-run 이 알릴, 로컬도 고친 노트를 실제 pull({@link pullUpdate})이 어떻게 처리할지 — 받은 원격과 견주는 판정은
   * 실제 pull 과 같다. 첨부를 내려받지 않고 렌더하며 상태 DB 를 바꾸지 않는다. 로컬을 고치지 않았거나 · 읽지 못했거나
   * · 폴더로 추적하는 페이지면 null(받는다).
   */
  async previewUpdate(change: RemoteChange): Promise<PlannedResolution | null> {
    const record = this.stateDb.getByNotionId(change.pageId);
    if (!record || isFolderRecord(record)) return null;
    let localContent: string;
    try {
      localContent = await this.vaultFs.readFile(record.obsidianPath);
    } catch {
      return null;
    }
    if (computeHash(localContent) === record.contentHash) return null;
    const page = await this.notionClient.getPage(change.pageId);
    const rendered = await this.renderRemotePage(record, change.pageId, page, {
      downloadMedia: false,
    });
    const resolution = resolvePullConflict({
      record,
      localContent,
      remoteContent: rendered.content,
      remoteUnchanged:
        (await this.drift.unchangedSinceSync(record, page, rendered.bodyFingerprint)) ||
        this.drift.interruptedOwnWrite(record, page, localContent),
      remoteChange: change,
      strategy: this.config.sync.conflictStrategy,
    });
    if (resolution.action === "conflict") {
      return { action: "conflict", conflict: resolution.conflict! };
    }
    return resolution.action === "write" ? null : { action: resolution.action };
  }

  async pullUpdate(change: RemoteChange): Promise<PullOutcome> {
    let record = this.stateDb.getByNotionId(change.pageId);
    if (!record) return { action: "unchanged" };

    const page = await this.notionClient.getPage(change.pageId);

    // push 가 만든 폴더 페이지에는 볼트 파일이 없다 — 폴더로 받는다(S-17).
    if (isFolderRecord(record)) {
      const folderNote = await this.pullFolderRecord(record, page);
      if (!folderNote) return { action: "unchanged", path: record.obsidianPath };
      record = folderNote;
    }

    // 리모트가 휴지통/보관 상태인데 로컬 파일도 없다면 양쪽 다 없는 것이다 — 복원 스캔이
    // 올린 항목이라도 되살릴 원본이 없으므로 빈 껍데기를 만들지 않고 무동작으로 끝낸다.
    // (deleteSync 가 켜져 있으면 전체 스캔이 이 페이지를 deleted 로 따로 처리한다.)
    const remoteGone = isTrashedOrArchived(page);
    if (remoteGone && !(await this.vaultFs.exists(record.obsidianPath))) {
      return { action: "unchanged", path: record.obsidianPath };
    }

    const rendered = await this.renderRemotePage(record, change.pageId, page);
    const remoteContent = rendered.content;
    // 노트 페이지의 폴더 첨부는 노트와 따로 받는다(ADR-056) — 노트가 충돌로 남아도 파일은 제 규칙대로 받는다.
    if (rendered.folderFiles && !remoteGone) {
      await this.receiveFolderFiles(
        childFolderOf(record, this.placement.folderLookup()),
        change.pageId,
        rendered.folderFiles.files,
        rendered.folderFiles.complete,
      );
    }

    let localContent: string;
    // 읽기 실패를 곧바로 "파일 없음"으로 단정하지 않는다 — 권한 오류로 못 읽은 파일까지
    // 복원 대상으로 삼으면 멀쩡한 로컬 편집을 덮어쓴다. 실패 경로에서만 존재 여부를
    // 한 번 더 물어 '없음'과 '못 읽음'을 가른다.
    let localExists = true;
    try {
      localContent = await this.vaultFs.readFile(record.obsidianPath);
    } catch {
      localContent = "";
      localExists = await this.vaultFs.exists(record.obsidianPath);
    }

    // 받은 원격이 지난 사본 그대로인지 내용으로 가른다 — push 와 같은 규칙(N-05). 렌더한 글이
    // 달라도 받을 것이 없으면, 그 사이 로컬 편집을 충돌로 올리지 않는다. 사라진 파일은 되살린다.
    // 이 도구가 이 노트를 쓰다 끊긴 원격도 받을 것이 없다 — 노트는 그때 보내던 글 그대로라 push 가 마저 올린다.
    const sameRemote =
      localExists && (await this.drift.unchangedSinceSync(record, page, rendered.bodyFingerprint));
    // 같은 분 안이라 확인하러 읽었을 뿐이고 그대로다 — 노트를 받은 모양으로 다시 쓰지 않는다(행은 unverifiedRowUnchanged).
    // 수정 시각이 바뀐 페이지는 본문이 같아도 자식 링크가 늘었을 수 있어 받는다. 폴더 노트는 같은 분 안에도 그렇다.
    if (sameRemote && change.unverified === true && !isFolderNotePath(record.obsidianPath)) {
      this.observation.record(record.id, page, rendered.bodyFingerprint);
      return { action: "unchanged", path: record.obsidianPath };
    }
    const remoteUnchanged =
      localExists && (sameRemote || this.drift.interruptedOwnWrite(record, page, localContent));

    const resolution = resolvePullConflict({
      record,
      localContent,
      localExists,
      remoteContent,
      remoteUnchanged,
      remoteChange: change,
      strategy: this.config.sync.conflictStrategy,
    });

    if (resolution.action === "skip") {
      // 원격이 지난 사본 그대로다 — 본 것만 적는다. 로컬 편집은 이어지는 push 가 올린다.
      if (resolution.remoteUnchanged) {
        this.observation.record(record.id, page, rendered.bodyFingerprint);
        return { action: "unchanged", path: record.obsidianPath };
      }
      // local-first: 로컬을 지키고 원격 변경은 받지 않는다. 본 것도 적지 않는다 — 로컬을 올려
      // 원격을 맞출 때까지 다음 pull 이 다시 본다.
      return { action: "skipped", path: record.obsidianPath };
    }
    if (resolution.action === "conflict") {
      this.stateDb.updateStatus(record.id, "conflict");
      return { action: "conflict", path: record.obsidianPath, conflict: resolution.conflict! };
    }
    // merge: 합친 글을 쓰고 지난 사본은 받은 원격으로 적는다 — 합친 글이 원격과 다른 만큼(로컬 편집)이
    // 바뀐 노트로 남아 이어지는 push 가 올린다. 파일 stat 은 비운다 — 적으면 변경 확인이 내용을 읽지 않고
    // 바뀌지 않은 노트로 본다(B5).
    if (resolution.action === "merge") {
      await this.vaultFs.writeFile(record.obsidianPath, resolution.merged!);
      this.stateDb.transaction(() => {
        this.stateDb.upsert({
          obsidianPath: record.obsidianPath,
          notionPageId: change.pageId,
          notionParentId: record.notionParentId,
          contentHash: computeHash(remoteContent),
          ...this.observation.fieldsOf(page, rendered.bodyFingerprint),
          localLastModified: new Date().toISOString(),
          syncDirection: record.syncDirection,
          fileType: record.fileType,
          status: "synced",
          baseSnapshot: Buffer.from(remoteContent, "utf-8"),
          localMtime: null,
          localFileSize: null,
        });
        this.stateDb.upsertWikilink({
          obsidianPath: record.obsidianPath,
          notionPageId: change.pageId,
          title: rendered.title,
          aliases: extractAliases(rendered.properties),
        });
      });
      return { action: "merged", path: record.obsidianPath };
    }

    // I5 false-churn 차단: 리모트 변환 결과가 디스크 내용과 바이트 동일하면 Notion 이
    // last_edited 만 갱신한 '가짜 수정'이다. 파일을 재기록하면 mtime 이 바뀌어 다음 push 가
    // 로컬 수정으로 오인 → push↔pull 무한 churn. 파일은 건드리지 않고 추적 메타
    // (notionLastEdited)만 현재 원격값으로 정렬해 재감지를 멈춘다. content_hash 비교로
    // 진짜 변경과 가짜 변경을 구분하는 핵심 멱등 지점이다.
    // localExists 를 반드시 함께 본다: 파일이 사라졌고 원격도 빈 페이지면 둘 다 "" 라
    // 동일 판정이 나면서 파일을 되쓰지 않고 synced 로 마감돼 삭제가 굳는다.
    // 파일 끝 개행만 다르면 로컬을 그대로 두고 로컬을 사본으로 적는다(sameNoteContent).
    if (localExists && sameNoteContent(remoteContent, localContent)) {
      const stat = await this.vaultFs.getFileStat(record.obsidianPath);
      this.stateDb.upsert({
        obsidianPath: record.obsidianPath,
        notionPageId: change.pageId,
        notionParentId: record.notionParentId,
        contentHash: computeHash(localContent),
        ...this.observation.fieldsOf(page, rendered.bodyFingerprint),
        localLastModified: record.localLastModified,
        syncDirection: record.syncDirection,
        fileType: record.fileType,
        status: "synced",
        baseSnapshot: Buffer.from(localContent, "utf-8"),
        localMtime: stat?.mtime ?? record.localMtime ?? null,
        localFileSize: stat?.size ?? record.localFileSize ?? null,
      });
      return { action: "unchanged", path: record.obsidianPath };
    }

    await this.vaultFs.writeFile(record.obsidianPath, remoteContent);

    const updateStat = await this.vaultFs.getFileStat(record.obsidianPath);
    const newHash = computeHash(remoteContent);
    this.stateDb.transaction(() => {
      this.stateDb.upsert({
        obsidianPath: record.obsidianPath,
        notionPageId: change.pageId,
        notionParentId: record.notionParentId,
        contentHash: newHash,
        ...this.observation.fieldsOf(page, rendered.bodyFingerprint),
        localLastModified: new Date().toISOString(),
        syncDirection: record.syncDirection,
        fileType: record.fileType,
        status: "synced",
        baseSnapshot: Buffer.from(remoteContent, "utf-8"),
        localMtime: updateStat?.mtime ?? null,
        localFileSize: updateStat?.size ?? null,
      });

      const aliases = extractAliases(rendered.properties);
      this.stateDb.upsertWikilink({
        obsidianPath: record.obsidianPath,
        notionPageId: change.pageId,
        title: rendered.title,
        aliases,
      });
    });

    return { action: "written", path: record.obsidianPath };
  }

  /**
   * Notion 에서 사라진 페이지를 볼트에 반영한다. 올리지 않은 로컬 편집이 있으면 전략을 따른다
   * ({@link applyRemoteDeletion}) — 지우지 않고 충돌로 남기거나(manual · duplicate) 파일을 둔다
   * (local-first).
   *
   * @returns `path` 는 진행 표시용 — 추적하지 않던 페이지면 없다.
   */
  async pullDelete(
    change: RemoteChange,
  ): Promise<(RemoteDeletionOutcome | { readonly action: "untracked" }) & { path?: string }> {
    const record = this.stateDb.getByNotionId(change.pageId);
    if (!record) return { action: "untracked" };

    // push 가 만든 폴더 페이지는 추적만 놓는다 — 볼트에서는 폴더다. 안의 노트는 각자의 레코드가
    // 지운다. 예전에는 폴더 경로를 파일처럼 지워, Obsidian 에서는 올리지 않은 노트까지 폴더째
    // 휴지통으로 갔다(S-17).
    if (isFolderRecord(record)) {
      this.stateDb.transaction(() => {
        this.stateDb.delete(record.id);
        this.stateDb.deleteWikilink(record.obsidianPath);
      });
      if (this.config.sync.deleteSync) this.noteVacatedFolder(record);
      return { action: "untracked", path: record.obsidianPath };
    }

    const outcome = await applyRemoteDeletion(this.stateDb, this.vaultFs, record, {
      deleteFile: this.config.sync.deleteSync,
      strategy: this.config.sync.conflictStrategy,
      remoteChange: change,
    });
    if (outcome.action === "deleted" && this.config.sync.deleteSync) this.noteVacatedFolder(record);
    return { ...outcome, path: record.obsidianPath };
  }

  /**
   * 원격 페이지를 **pull 과 동일한 파이프라인**으로 볼트에 쓸 수 있는 본문까지 렌더한다.
   * (본문 변환 → 이미지/첨부 내려받기 → 속성 주입 → preserve marker → 압축형 간격 판정)
   *
   * pull 경로와 충돌 해소 경로가 이 한 곳을 공유해야 한다. 예전엔 충돌 목록만
   * {@link fetchPageMarkdown} 원문을 그대로 담아, `nobsi resolve` 에서 "원격 유지"를 고르면
   * 프론트매터도 첨부도 없는 반쪽 본문이 볼트에 덮여 썼다 — 해소가 곧 손실이었다.
   *
   * @returns 렌더된 본문과 함께, 호출자가 위키링크 레지스트리 등에 쓰는 제목·속성.
   *          여기서 이미 읽은 값을 되돌려 줘야 호출자가 같은 페이지를 다시 파싱하지 않는다.
   */
  async renderRemotePage(
    record: SyncRecord,
    pageId: string,
    page: Awaited<ReturnType<NotionClient["getPage"]>>,
    options?: { downloadMedia?: boolean },
  ): Promise<{
    content: string;
    title: string;
    properties: Record<string, unknown>;
    /** 받은 원격 본문의 지문 — 모르면 null. */
    bodyFingerprint: string | null;
    /** 노트 · 행 끝에서 뗀 폴더 첨부(ADR-056) — 받는 것은 호출측이 정한다. */
    folderFiles?: { readonly files: readonly FolderFileRef[]; readonly complete: boolean };
  }> {
    // 표시 전용 호출(diff)은 첨부를 내려받지 않는다 — 비교를 보려다 볼트에 파일이 생기면
    // 안 된다. 이때 새 미디어는 원격 URL 그대로 남지만, 비교 화면에서만 보이는 차이다.
    const downloadMedia = options?.downloadMedia !== false;
    if (record.fileType === "db-row") {
      // 행은 pull 과 같은 렌더러로 — 페이지처럼 렌더하면 본문 첫머리의 옛 속성 블록이
      // 실제 속성 값을 덮는다(S-02). 충돌 «원격 선택» 은 이 렌더를 파일에 그대로 쓴다.
      return this.databaseSyncer.renderRow(page, record.obsidianPath, { downloadMedia });
    }
    const local = await readLocalNote(this.vaultFs, record.obsidianPath);
    const fetched = await this.fetchPageMarkdown(pageId, {
      embedded: embeddedNamesOf(local === undefined ? [] : [local]),
    });
    const title = this.notionClient.extractTitle(page);
    const { content, properties } = await this.renderPageNote({
      pageId,
      page,
      fetched,
      filePath: record.obsidianPath,
      title,
      titleFollowsName: this.titleFollowsName(record, title),
      downloadMedia,
      local: await this.formSource(pageId, local, record),
    });
    return {
      content,
      title,
      properties,
      bodyFingerprint: fetched.fingerprint,
      folderFiles: { files: fetched.noteFiles, complete: fetched.noteFilesComplete },
    };
  }

  /**
   * 받은 페이지 본문을 볼트에 쓸 노트로 — 새로 받기(`createPulledPage`)와 다시 받기({@link renderRemotePage})가
   * 같은 길을 쓴다(B9). 예전에는 두 벌이라 한쪽에만 고친 것이 다른 쪽에 없었다 — DB 모드에서 Notion 이
   * 정하는 키(F-08)는 다시 받기에만 있었다.
   *
   * 이 노트가 올린 미디어는 내려받지 않고 원래 임베드로 되돌리고, 나머지 미디어는 내려받는다(`downloadMedia`).
   * 다시 받을 때는 받기 직전 로컬 노트와 보존 마커로 로컬 표기를 지킨다(`local`).
   */
  private async renderPageNote(input: {
    readonly pageId: string;
    readonly page: PageObjectResponse;
    readonly fetched: {
      readonly content: string;
      readonly compact: boolean;
      readonly children: readonly ChildTag[];
    };
    readonly filePath: string;
    readonly title: string;
    /** 파일 이름으로 제목을 되살릴 수 있다 — frontmatter 에 `title:` 을 넣지 않는다(D2). */
    readonly titleFollowsName: boolean;
    /** 표시 전용 렌더(diff)는 첨부를 내려받지 않는다 — 비교를 보려다 볼트에 파일이 생기면 안 된다. */
    readonly downloadMedia: boolean;
    readonly local?: {
      readonly content: string | undefined;
      readonly markers: PreserveMarker[];
    };
    /** 다시 잇는 노트(P7) — 받은 미디어가 노트가 가리키는 볼트 파일과 같으면 사본을 받지 않고 그 임베드로 되살린다. */
    readonly adoptLocalMedia?: true;
  }): Promise<{ content: string; properties: Record<string, unknown> }> {
    const { pageId, page, filePath, title } = input;
    let properties: Record<string, unknown>;
    // DB 모드의 행에서 Notion 이 정하는 키 — 속성과 제목. 나머지는 로컬 키다(F-08).
    let notionKeys: string[] | undefined;
    if (isDatabaseMode(this.config)) {
      await this.ensureDbSchema();
      const raw = (page as unknown as { properties: Record<string, unknown> }).properties;
      properties = this.propertyMapper.fromNotionProperties(raw);
      notionKeys = [...this.propertyMapper.ownedKeys(raw), "title", ...DECORATION_KEYS];
    } else {
      // 아래에서 제목 · 꾸밈을 더한다 — 받은 객체를 고치지 않게 복사한다.
      properties = { ...this.notionClient.extractProperties(page) };
    }
    // D2(page 모드): 파일명 stem 으로 복원 가능한 제목은 프론트매터에 주입하지 않는다 — 원본에 없던 `title:`
    // 키가 pull 마다 생기는 가짜 diff 의 원인. sanitize · `(1)` 접미사로 파일명이 제목과 달라진 경우만
    // 보존한다(DB 모드 title 은 Name 컬럼 데이터라 항상 유지).
    if (isDatabaseMode(this.config) || !input.titleFollowsName) {
      properties.title = title;
    }
    // 아이콘 · 커버 — 예전에는 행 렌더러로 받는 행에만 적었다(행 렌더러와 같은 차례로).
    Object.assign(
      properties,
      await this.decorations.pulled(page, sanitizeFileName(title), input.downloadMedia),
    );

    let markdown = await this.imageHandler.restoreUploadedMedia(
      input.fetched.content,
      pageId,
      filePath,
      input.adoptLocalMedia ? input.local?.content : undefined,
    );
    if (input.downloadMedia && this.config.conversion.imageDownload === "immediate") {
      const imageResult = await this.imageHandler.downloadAllImages(markdown, title, pageId);
      markdown = imageResult.content;
      this._pullImageCount += imageResult.downloads.length;
    }
    if (input.downloadMedia) {
      const fileResult = await this.imageHandler.downloadAllFiles(markdown, title, pageId);
      markdown = fileResult.content;
      this._pullFileCount += fileResult.downloads.length;
    }

    const markers = input.local?.markers ?? [];
    const context: ConversionContext = {
      direction: "pull",
      path: "markdown-api",
      filePath,
      parentMode: this.config.notion.parentMode,
    };
    const metadata = {
      properties,
      preserveMarkers: markers.length > 0 ? markers : undefined,
      notionExportCompact: input.fetched.compact,
      localContent: input.local?.content,
      notionKeys,
      remoteChildren: input.fetched.children,
    };
    const content = this.pipeline.convertToMarkdown(markdown, context, metadata);
    this.localForms.remember(pageId, content, context, metadata);
    return { content, properties };
  }

  /**
   * 페이지 본문을 볼트 쪽 markdown 으로 받는다.
   *
   * @param options.embedded 로컬 노트가 임베드한 파일 이름 — 폴더 첨부({@link folderFilesInNote})를 노트에서 떼어
   *   `noteFiles` 로 돌려줄 때, 이 이름 · 이 볼트가 노트 첨부로 올린 파일은 노트의 것으로 둔다(ADR-056).
   * @returns `fingerprint` 는 받은 원격 본문의 지문({@link remoteBodyFingerprint}). 블록 API 로
   *   받았으면 null — 지문은 Markdown API 의 본문으로만 견준다.
   */
  async fetchPageMarkdown(
    pageId: string,
    options: { readonly embedded?: ReadonlySet<string> } = {},
  ): Promise<{
    content: string;
    compact: boolean;
    children: ChildTag[];
    fingerprint: string | null;
    /** 자식 페이지 · 자식 DB 태그와 빈 블록 말고 본문이 있는가 — 받은 원문으로 본다({@link hasBodyBesidesChildren}). */
    hasBody: boolean;
    /** 본문이 폴더 첨부뿐이면 그 파일들 — `named` 는 모두 캡션이 파일 이름인가({@link folderFilesOf}). */
    folderFiles: { files: FolderFileRef[]; named: boolean } | null;
    /** 노트에서 뗀 폴더 첨부(ADR-056) — 없거나 떼지 않았으면 빈 목록. */
    noteFiles: readonly FolderFileRef[];
    /**
     * `noteFiles` 가 이 페이지의 폴더 첨부 전부인가 — 그럴 때만 빠진 파일을 Notion 에서 지운 것으로 본다. 본문이 잘렸거나, 적어
     * 둔 폴더 첨부가 노트에 남았으면(같은 이름을 노트가 임베드했다) false.
     */
    noteFilesComplete: boolean;
  }> {
    const noteFilesOf = (markdown: string) =>
      noteFolderFilesOfPage(this.stateDb, pageId, markdown, options.embedded);
    if (this.config.conversion.preferMarkdownApi !== false) {
      try {
        const result = await this.notionClient.getPageMarkdown(pageId);
        this.discovery.collectInlineDbRefs(pageId, result.markdown);
        this.detector.noteBodyChildren(pageId, result.markdown);
        const { found, holdsAll } = noteFilesOf(result.markdown);
        return {
          content: await this.resolveBlockLinks(
            this.resolveNotionIdWikilinks(
              await notionBodyToObsidian(
                this.notionClient,
                found?.markdown ?? result.markdown,
                pageId,
              ),
              pageId,
            ),
            pageId,
          ),
          // 압축형 판정은 반드시 원시 export 기준 — enhanced 변환이 <empty-block/> 을
          // 빈 줄로 바꾼 뒤에는 BlockSpacer 가 저작형과 구분할 수 없다(D1).
          compact: isCompactExport(result.markdown),
          children: extractChildTags(result.markdown),
          fingerprint: remoteBodyFingerprint(result.markdown),
          hasBody: hasBodyBesidesChildren(result.markdown),
          folderFiles: folderFilesInBody(result.markdown),
          noteFiles: found?.files ?? [],
          noteFilesComplete: !result.truncated && holdsAll,
        };
      } catch (error) {
        // Markdown API 실패 시 blocks API fallback — 잘린 블록이 상한보다 많을 때(S-06)도 여기로 온다.
        getLogger().warn(
          `[Im-Nobsidian] Markdown API 로 받지 못해 블록 API 로 받음 (${pageId}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    // 블록을 Notion 의 export 와 같은 모양으로 옮겨 위와 같은 변환을 거친다. 지문은 남기지 않는다 —
    // 지문은 Markdown API 의 본문끼리만 견준다.
    let noteFiles: readonly FolderFileRef[] = [];
    let noteFilesComplete = true;
    const fallback = await pageBlocksToObsidian(this.notionClient, pageId, (markdown) => {
      const { found, holdsAll } = noteFilesOf(markdown);
      noteFiles = found?.files ?? [];
      noteFilesComplete = holdsAll;
      return found?.markdown ?? markdown;
    });
    this.discovery.collectInlineDbRefs(pageId, fallback.markdown);
    this.detector.noteBodyChildren(pageId, fallback.markdown);
    return {
      content: await this.resolveBlockLinks(
        this.resolveNotionIdWikilinks(fallback.content, pageId),
        pageId,
      ),
      compact: isCompactExport(fallback.markdown),
      children: extractChildTags(fallback.markdown),
      fingerprint: null,
      hasBody: hasBodyBesidesChildren(fallback.markdown),
      folderFiles: folderFilesInBody(fallback.markdown),
      noteFiles,
      noteFilesComplete,
    };
  }

  /**
   * 볼트 맨 위 파일 — 루트 페이지 끝의 폴더 첨부(「📁 이름」 · 적어 둔 것)를 볼트 맨 위에 받는다({@link rootFilesPageOf}).
   * 루트의 다른 블록(사용자가 붙인 파일 포함)은 받지 않는다. Markdown API 로 읽지 못하면 맨 위 블록에서 찾되 빠진 파일을
   * 지운 것으로 보지 않는다 — 토글 안으로 옮긴 것은 보이지 않는다. 읽지 못하면 경고만 남긴다(다음 pull 이 다시 읽는다).
   */
  async receiveRootFiles(): Promise<void> {
    const rootId = rootFilesPageOf(this.config);
    if (!rootId) return;
    try {
      let files: readonly FolderFileRef[];
      let complete: boolean;
      try {
        const result = await this.notionClient.getPageMarkdown(rootId);
        const { found, holdsAll } = noteFolderFilesOfPage(this.stateDb, rootId, result.markdown);
        files = found?.files ?? [];
        complete = !result.truncated && holdsAll;
      } catch {
        const ids = new Set(folderFileIdsOf(this.stateDb, rootId).values());
        files = (await this.notionClient.fetchAllChildren(rootId)).flatMap((block) => {
          const url = isFolderFileBlock(block, ids) ? fileUrlOfBlock(block) : null;
          const name = url ? uploadedFileNameFromUrl(url) : null;
          return url && name ? [{ url, name }] : [];
        });
        complete = false;
      }
      await this.receiveFolderFiles("", rootId, files, complete);
    } catch (error) {
      getLogger().warn(
        `[Im-Nobsidian] 볼트 맨 위 파일을 루트 페이지에서 받지 못함: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** 폴더 첨부를 받아 받은 파일 수에 더한다 — 행의 폴더 첨부도 여기로 받는다(`DatabaseSyncer`). */
  async receiveFolderFiles(
    folder: string,
    pageId: string,
    files: readonly FolderFileRef[],
    complete = false,
  ): Promise<void> {
    this._pullFileCount += await this.fileHandler.receiveFolderFiles(
      folder,
      pageId,
      files,
      complete,
    );
  }

  /**
   * 이 폴더 레코드의 Notion 페이지에서 받을 본문이 있나 — dry-run 이 실제 pull({@link pullFolderRecord})과 같게 센다.
   * 본문이 하위 페이지뿐이면 실제 pull 은 본 것만 적고 고친 것으로 세지 않는다.
   */
  async folderPageHasBody(record: SyncRecord): Promise<boolean> {
    const page = await this.notionClient.getPage(record.notionPageId!);
    if (isTrashedOrArchived(page)) return false;
    const { markdown } = await this.notionClient.getPageMarkdown(page.id);
    return (
      hasBodyBesidesChildren(markdown) &&
      folderFilesOf(markdown, false) === null &&
      this.folderNoteRefusal(record.obsidianPath) === null
    );
  }

  /** 이 폴더에 폴더 노트를 둘 수 없는 까닭 — 둘 수 있으면 null. */
  private folderNoteRefusal(folder: string): string | null {
    if (isDatabaseMode(this.config)) return "DB 모드는 폴더 노트를 받지 않음";
    return this.placement.folderLookup().databaseAt(folder)
      ? "그 폴더는 DB 라 폴더 노트를 둘 수 없음"
      : null;
  }

  /**
   * push 가 만든 폴더 페이지(폴더 레코드)의 원격 변경을 받는다(S-17). 폴더 레코드에는 볼트 파일이
   * 없다 — 예전에는 폴더 경로를 파일로 읽어 «빈 로컬 파일» 과 원격 본문의 충돌로 남겼다.
   *
   * - 자식 말고 본문이 없으면 받을 것이 없다. 그 아래에 페이지가 생겨도 Notion 이 수정 시각을
   *   올린다 — 시각만 맞춰 다음 pull 이 다시 읽지 않게 한다.
   * - 본문이 생겼으면 그 페이지는 이제 폴더 노트다(ADR-012) — 레코드를 폴더 노트 경로로 옮겨 적고
   *   돌려준다. 호출자가 보통 노트처럼 받는다: 로컬 폴더 노트가 없으면 쓰고, 올리지 않은 로컬
   *   폴더 노트가 있으면 그 노트와의 충돌이 된다.
   * - 폴더 노트를 둘 자리가 없으면 본문은 Notion 에만 둔다 — 시각만 맞추고 알린다. DB 모드는
   *   노트가 행이고, v0.3 이 DB 폴더 자리에 만든 폴더 페이지는 그 폴더가 DB 라 행만 든다.
   *
   * @returns 폴더 노트로 옮겨 적은 레코드. 받을 것이 없으면 null.
   * @throws 받을 자리가 없을 때 — 이유와 함께 실패로 남고, 다음 pull 이 다시 본다(기준 시각이
   *         이 변경 앞에 묶인다).
   */
  private async pullFolderRecord(
    record: SyncRecord,
    page: PageObjectResponse,
  ): Promise<SyncRecord | null> {
    const folder = record.obsidianPath;
    if (isTrashedOrArchived(page)) return null;

    const { markdown, truncated } = await this.notionClient.getPageMarkdown(page.id);
    if (!hasBodyBesidesChildren(markdown)) {
      // 남은 폴더 첨부가 없다 — Notion 에서 모두 지웠으면 볼트에서도 지운다(deleteSync)
      await this.receiveFolderFiles(folder, page.id, [], !truncated);
      this.observation.record(record.id, page, remoteBodyFingerprint(markdown));
      return null;
    }
    // 폴더 첨부뿐이면 폴더 그대로 — 파일만 받는다. 예전에는 폴더 노트를 새로 쓰고 올린 파일의 사본을 받았다(ADR-054).
    const files = folderFilesOf(markdown, false);
    if (files) {
      await this.receiveFolderFiles(folder, page.id, files, !truncated);
      this.observation.record(record.id, page, remoteBodyFingerprint(markdown));
      return null;
    }
    const noPlace = this.folderNoteRefusal(folder);
    if (noPlace) {
      getLogger().warn(
        `[Im-Nobsidian] 폴더(${folder})의 Notion 페이지에 본문이 있지만 ${noPlace} — Notion 에만 있다`,
      );
      this.observation.record(record.id, page, remoteBodyFingerprint(markdown));
      return null;
    }

    if (this.stateDb.getIncompleteOpByState(record.id, "move")) {
      throw new Error(
        `폴더(${folder})의 이동을 Notion 에 반영하기 전이라 폴더 페이지의 본문을 받지 않음 — ` +
          `push 뒤 pull 이 받는다`,
      );
    }
    const notePath = folderNoteOf(folder);
    if (this.stateDb.getByPath(notePath)) {
      // 두 겹으로 생긴 폴더(S-15 이전 push) — 폴더 노트가 다른 페이지다.
      throw new Error(
        `폴더(${folder})의 Notion 페이지에 본문이 생겼지만 폴더 노트(${notePath})가 다른 ` +
          `페이지라 받지 않음 — 두 페이지 중 하나를 정리해야 한다`,
      );
    }

    this.stateDb.transaction(() => {
      this.stateDb.updatePath(record.id, notePath);
      this.stateDb.deleteWikilink(folder);
    });
    getLogger().info(
      `[Im-Nobsidian] 폴더 페이지에 Notion 에서 쓴 본문을 폴더 노트로 받음: ${folder} → ${notePath}`,
    );
    return this.stateDb.getByPath(notePath);
  }

  /**
   * 페이지가 폴더(자식 페이지·자식 DB 보유)인지 판정한다 — 요청 없이.
   *
   * 결함(폴더노트 본문분리)의 근본 원인은 얕은 판정이었다 — 최상위 블록 첫 페이지에서
   * child_page 만 검사하면 callout·column·toggle 안에 중첩된 자식 페이지나 child_database 를
   * 놓쳐 폴더노트가 file 로 오분류되고, 본문이 폴더 밖 최상위로 밀려 resolveUniqueFilePath
   * 충돌(' (1).md')로 쪼개졌다.
   *
   * 1차: 발견 단계에서 전 페이지의 부모를 해소하며 만든 집합({@link RemoteDetector.hasChildPages}).
   * 2차: 받은 본문의 자식 태그 — Markdown API 는 컨테이너 · 목록 안에 중첩된 자식 페이지(`<page>`)와
   *      자식 DB(`<database>`, 링크드 보기 포함)를 모두 싣는다. 페이지 링크 블록은 `<page>` 가 아니다.
   *      예전에는 집합에 없는 페이지(자식이 없는 모든 잎)마다 블록을 끝까지 다시 훑었다 — 실데이터
   *      51 노트 받기에서 페이지 하나에 평균 8.6회(v0.7 성능, 2026-10-23).
   */
  private hasChildContainers(pageId: string, children: readonly ChildTag[]): boolean {
    return this.detector.hasChildPages(pageId) || children.length > 0;
  }

  /**
   * 이 제목을 파일 이름으로 되살릴 수 있는가 — 그러면 frontmatter 에 `title` 을 적지 않는다(D2).
   *
   * 옮기고 아직 Notion 에 반영하지 않은 노트는 Notion 제목이 옛 파일 이름을 따른다. 그 제목을
   * 새 파일의 `title` 로 적으면 push 가 그것을 «사용자가 정한 제목» 으로 보고, 이름 변경을
   * 제목에 반영하지 않는다(S-11).
   *
   * 파일 이름이 늘 제목을 따르는 볼트(`sync.renameOnTitleChange`)에서 옮기고 아직 올리지 않은 노트는 그 사이 Notion 제목이
   * 바뀌었어도(다른 볼트가 이름을 바꿈) 적지 않는다 — 이 pull 은 이름 바꾸기를 다음 push 에 맡겼고, push 가 새 파일 이름을
   * 제목으로 올린다. 적으면 두 볼트의 파일 이름이 말없이 갈렸다(P29 상태기계 시험).
   */
  private titleFollowsName(record: SyncRecord, title: string): boolean {
    if (extractTitle(record.obsidianPath) === title) return true;
    const op = this.stateDb.getIncompleteOpByState(record.id, "move");
    if (op && this.config.sync.renameOnTitleChange) return true;
    const origin = moveOrigin(op?.payload ?? null);
    return origin !== null && followsFileName(title, origin);
  }

  private async resolveParentPath(page: PageObjectResponse): Promise<string> {
    const parentId = await extractParentId(this.notionClient, page);
    if (!parentId || notionIdsEqual(parentId, this.config.notion.rootPageId)) return "";

    const parentRecord = this.stateDb.getByNotionId(parentId);
    if (parentRecord) return childFolderOf(parentRecord, this.placement.folderLookup());

    try {
      const parentPage = await this.notionClient.getPage(parentId);
      const parentTitle = this.notionClient.extractTitle(parentPage);
      const grandparentPath = await this.resolveParentPath(parentPage);
      const safeName = await this.fileNameFor(parentId, parentTitle);
      return grandparentPath ? `${grandparentPath}/${safeName}` : safeName;
    } catch (error) {
      // 이 통합이 볼 수 없는 부모(없음 · 권한 없음)만 볼트 맨 위로 받는다. 일시 오류까지 ""로 바꾸면 노트가
      // 맨 위에 받아지고 그 경로가 상태 DB 에 굳는다 — 던지면 이 페이지만 실패하고 다음 pull 이 다시 받는다.
      if (isNotionObjectNotFound(error) || isNotionAccessDenied(error)) return "";
      throw error;
    }
  }

  /**
   * 신규 pull 페이지가 쓸 파일 경로를 충돌 없이 결정하고 **그 자리에서 선점**한다.
   *
   * DB 행과 **같은 규칙**({@link pagePathCandidates})을 쓴다. 예전에는 `(1)`, `(2)` …
   * 순번을 99 까지 훑고 고갈되면 **원본 경로를 그대로 돌려줬는데**, 그러면 남의 노트를
   * 조용히 덮어써 내용이 사라진다. 순번은 그때의 볼트 상태로 정해져 실행마다 페이지끼리
   * 접미사가 뒤바뀔 수도 있었다(pull 마다 파일이 갈아엎히는 churn).
   *
   * 점유 판정은 세 가지를 모두 본다:
   *   · 이번 실행의 선점 장부 — 아래 참조.
   *   · 추적 레코드 — 다른 페이지가 소유한 경로면 피하고, 자기 소유면 그대로 재사용한다.
   *   · 볼트 파일 — 추적되지 않는 사용자 노트가 놓여 있으면 피한다.
   *
   * 선점 장부가 필요한 이유는 pull 이 워커 풀로 **동시 실행**되기 때문이다. 조회와 기록
   * 사이에 await 가 끼면 동명 페이지 여럿이 나란히 "비어 있음"을 보고 같은 경로를 고른다.
   * 그러면 마지막에 쓴 페이지만 남고 나머지 본문이 사라진다(실측 재현: 동명 3페이지 →
   * 파일 1개·레코드 1건). 그래서 마지막 확인과 등록을 **await 없는 동기 구간**에 묶는다 —
   * 그 사이에는 다른 작업이 끼어들 수 없으므로 두 페이지가 같은 경로를 얻는 일이 없다.
   */
  private async resolveUniqueFilePath(
    dir: string,
    safeName: string,
    pageId: string,
    options?: { readonly adopt?: boolean },
  ): Promise<ClaimedPath> {
    const turn = this.claimTurns.get(normalizeNotionId(pageId));
    await turn?.previous;
    try {
      if (options?.adopt) {
        const existing = await this.claimExistingNote(dir, safeName, pageId);
        if (existing) return existing;
      }
      return { path: await this.claimFilePath(dir, safeName, pageId) };
    } finally {
      turn?.release();
    }
  }

  /**
   * 상태 기록에 없는 노트가 이미 있는 자리를 고른다 — 이 페이지 id 를 단 이름(지난번 이 페이지를 받은 이름)이 먼저, 그 다음 자연
   * 이름. 다시 이을지는 받은 글과 견줘 호출측이 정한다({@link relinkExistingNote}) — 잇지 않으면 장부에서 지운다.
   */
  private async claimExistingNote(
    dir: string,
    safeName: string,
    pageId: string,
  ): Promise<ClaimedPath | null> {
    const taken = (key: string): boolean => this.claimedPaths.has(key);
    for (;;) {
      const found = await findUntrackedNote(
        this.stateDb,
        this.vaultFs,
        dir,
        safeName,
        pageId,
        taken,
      );
      if (!found) return null;
      // ── 동기 구간(await 금지) ── 찾는 동안 다른 작업이 선점했으면 그 자리를 빼고 다시 찾는다.
      const key = pathKey(found.path);
      if (this.claimedPaths.has(key)) continue;
      this.claimedPaths.set(key, found.path);
      return found;
    }
  }

  private async claimFilePath(dir: string, safeName: string, pageId: string): Promise<string> {
    const candidates = pagePathCandidates(dir, safeName, pageId);

    for (const candidate of candidates) {
      const key = pathKey(candidate);
      const claimed = this.claimedPaths.get(key);
      if (claimed === candidate) continue;

      const owner = this.stateDb.getByPath(candidate);
      if (owner) {
        // 자기 소유면 재사용해야 멱등하다(레코드가 남은 채 파일만 지워진 복원 시나리오). 대소문자만 다른 이름을 다른
        // 페이지가 골랐어도 — 이미 따로 있는 두 노트(Linux)다.
        if (owner.notionPageId != null && notionIdsEqual(owner.notionPageId, pageId)) {
          this.claimedPaths.set(key, candidate);
          return candidate;
        }
        continue;
      }
      if (claimed !== undefined || this.foldedOwner(candidate, pageId)) continue;

      if (await this.vaultFs.exists(candidate)) continue;

      // ── 여기부터 동기 구간(await 금지) ── 위 await 동안 다른 작업이 선점했을 수 있다.
      if (this.claimedPaths.has(key)) continue;
      this.claimedPaths.set(key, candidate);
      return candidate;
    }

    // 전체 ID(32 글자) 후보는 전역 유일하므로 위 루프에서 반드시 반환된다.
    // 도달 불가 경로이나 방어적으로 가장 유일한 후보를 돌려준다.
    const fallback = candidates[candidates.length - 1]!;
    this.claimedPaths.set(pathKey(fallback), fallback);
    return fallback;
  }

  /**
   * 대소문자 · NFC 만 다른 이름을 다른 페이지가 기록에 갖고 있나 — macOS · Windows 에서 그 파일을 덮는다. 같은 페이지의
   * 옛 이름(제목의 대소문자만 바꾼 것)은 막지 않는다 — 그 자리로 옮겨 간다.
   */
  private foldedOwner(candidate: string, pageId: string): boolean {
    return foldedOwnerOf(this.stateDb, candidate, pageId);
  }

  // pull 시 url 기반 page mention 은 `[[notion:<id>]]` 로 1차 변환된다(notionEnhancedToObsidian).
  // 이를 state DB 역조회로 원래 `[[제목]]` 위키링크로 복원해 push↔pull 라운드트립을 수렴시킨다.
  // 볼트 밖/미추적 페이지면 `[[notion:<id>]]` 를 그대로 두어 정보 손실을 막는다.
  private resolveNotionIdWikilinks(markdown: string, pageId: string): string {
    return resolveNotionIdWikilinks(
      markdown,
      (id) => this.stateDb.getByNotionId(normalizeNotionId(id))?.obsidianPath ?? null,
      this.linkTextIn(pageId),
    ).markdown;
  }

  /** 이 페이지의 노트에 적을 링크 글자 — 새 페이지는 자리를 아직 몰라, 이름이 겹치는 노트로 가는 링크는 링크 패스에 미룬다. */
  private linkTextIn(pageId: string): LinkTextOf {
    const source = this.stateDb.getByNotionId(normalizeNotionId(pageId))?.obsidianPath ?? null;
    return (path) => this.noteLinks.linkTo(path, source);
  }

  /**
   * 볼트에 있는 페이지로 가는 블록 링크를 `[[노트#제목]]` 으로 — 그 블록을 읽어 앵커를 안다(anchor-links). 아직 받지
   * 않은 페이지로 가는 것은 pull 끝의 링크 패스가 푼다.
   */
  private async resolveBlockLinks(markdown: string, pageId: string): Promise<string> {
    const pathOf = (id: string): string | null =>
      this.stateDb.getByNotionId(normalizeNotionId(id))?.obsidianPath ?? null;
    const blockIds = notionBlockLinkIds(markdown, pathOf);
    if (blockIds.length === 0) return markdown;
    const anchors = await readBlockAnchors(this.notionClient, blockIds);
    return resolveNotionBlockLinks(
      markdown,
      pathOf,
      (id) => anchors.get(id) ?? null,
      pageId,
      this.linkTextIn(pageId),
    ).markdown;
  }

  private async ensureDbSchema(): Promise<void> {
    if (this.dbSchemaLoaded || !isDatabaseMode(this.config)) return;
    const schema = await this.notionClient.getDatabaseSchema(this.config.notion.databaseId!);
    this.propertyMapper.loadSchema(schema);
    this.dbSchemaLoaded = true;
  }
}

/** 받은 원문이 폴더 첨부뿐이면 그 파일들과 표시 여부({@link folderFilesOf}). */
function folderFilesInBody(markdown: string): { files: FolderFileRef[]; named: boolean } | null {
  const files = folderFilesOf(markdown, false);
  return files ? { files, named: folderFilesOf(markdown, true) !== null } : null;
}
