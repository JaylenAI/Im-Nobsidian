export type SyncDirection = "push" | "pull" | "both";
export type FileType = "file" | "folder-note" | "folder-only" | "db-row";
export type SyncStatus = "synced" | "pending" | "conflict" | "error";
export type OperationType = "create" | "update" | "delete" | "move";
/** 양쪽이 바뀌었을 때 무엇이 이기나 — 설정 검증(`ConfigSchema`)이 이 목록을 읽는다. */
export const CONFLICT_STRATEGIES = [
  "local-first",
  "remote-first",
  "manual",
  "duplicate",
  "merge",
] as const;
export type ConflictStrategy = (typeof CONFLICT_STRATEGIES)[number];

export interface SyncRecord {
  readonly id: string;
  readonly obsidianPath: string;
  readonly notionPageId: string | null;
  readonly notionParentId: string | null;
  readonly contentHash: string;
  readonly notionLastEdited: string | null;
  /** {@link RemoteObservation.lastEditedBy} — 모르면 null. */
  readonly notionLastEditedBy: string | null;
  /** {@link RemoteObservation.seenAt} — 모르면 null. */
  readonly notionSeenAt: string | null;
  /** 지난 동기화 사본에 해당하는 원격 본문의 지문(`remoteBodyFingerprint`). 모르면 null. */
  readonly notionBodyFingerprint: string | null;
  readonly localLastModified: string;
  readonly syncDirection: SyncDirection;
  readonly fileType: FileType;
  readonly status: SyncStatus;
  readonly baseSnapshot: Buffer | null;
  readonly localMtime: string | null;
  readonly localFileSize: number | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * 원격 페이지를 본 기록(N-05). Notion 의 수정 시각은 분 단위로 잘려, 시각만으로는 우리가 본 뒤
 * 같은 분 안에서 고친 것을 알 수 없다 — 누가 고쳤는지와 언제 봤는지를 함께 적는다.
 */
export interface RemoteObservation {
  /** Notion `last_edited_time` — 분 단위로 잘린 값. */
  readonly lastEdited: string;
  /** Notion `last_edited_by.id`. 응답에 없으면 null. */
  readonly lastEditedBy: string | null;
  /**
   * 이 기기 시계로 본 때 — 그 실행을 시작한 때(실제로 읽은 때보다 이르다). 이때까지의 원격
   * 편집은 레코드에 들어 있다. 모르면 null — 다음에 내용으로 확인한다.
   */
  readonly seenAt: string | null;
  /** 원격 본문 지문. 적지 않으면(undefined) 있던 값을 둔다 — 본문을 건드리지 않은 관측. */
  readonly bodyFingerprint?: string | null;
}

export interface LocalChange {
  readonly path: string;
  readonly type: "created" | "modified" | "deleted" | "moved";
  readonly currentHash: string;
  readonly previousHash: string | null;
  readonly movedFrom?: string;
}

/**
 * DB 행 frontmatter 의 속성 차이 — 지난 동기화 시점과 비교해 바뀐 것만(S-01).
 * `title` 은 속성이 아니라 행 제목이라 여기 들어가지 않는다.
 */
export interface RowPropertyChanges {
  /** 새로 생겼거나 값이 바뀐 속성과 그 새 값. 날짜는 적힌 모양의 문자열로 되돌려 둔다. */
  readonly changed: Readonly<Record<string, unknown>>;
  /** 로컬에서 비웠거나 지운 속성 이름. */
  readonly cleared: readonly string[];
}

export interface RemoteChange {
  readonly pageId: string;
  readonly type: "created" | "modified" | "deleted" | "moved";
  readonly lastEdited: string;
  readonly previousEdited: string | null;
  readonly movedFromParent?: string;
  /**
   * 추적 중인 노트의 볼트 경로. 화면이 내부 id 대신 노트 이름을 보이고, 그 노트만 받을 때 쓴다.
   * 아직 볼트에 없는 새 페이지는 없다.
   */
  readonly path?: string;
  /** Notion 제목 — 볼트 경로가 아직 없는 새 페이지를 화면이 이름으로 보일 때 쓴다. */
  readonly title?: string;
  /**
   * 수정 시각 · 편집자로는 바뀌었는지 가를 수 없다 — 같은 분 안의 편집일 수 있다(N-05).
   * 받는 쪽이 내용으로 확인한다. `modified` 에만 붙는다.
   */
  readonly unverified?: boolean;
}

export interface Conflict {
  readonly syncRecord: SyncRecord;
  readonly localChange: LocalChange;
  readonly remoteChange: RemoteChange;
  readonly baseContent: string | null;
  readonly localContent: string;
  readonly remoteContent: string;
}

export interface ProgressItem {
  readonly path: string;
  /** `move` — 볼트에서 옮기거나 이름을 바꾼 노트 · 폴더를 Notion 에 반영한다(push). */
  readonly operation: "create" | "update" | "delete" | "move";
  /** 받기(pull) · 올리기(push) 중 어느 쪽 항목인가 — `sync` 만 채운다. 둘을 한 번에 돌려 가를 수 없다. */
  readonly direction?: "pull" | "push";
  /**
   * 받아 봤지만 볼트에 쓰지 않았다(pull) — 바뀐 것이 없거나 로컬을 지켰다. 진행 수에는 들지만 화면이 바뀐
   * 노트로 적지 않는다. 다시 그리기(B14)는
   * 받아 둔 노트를 모두 받아 보므로, 적으면 바뀌지 않은 노트마다 「updated」 줄이 찍혔다.
   * push 는 보낼 것이 없던 고침 — 읽기 전용 속성만 고친 행.
   */
  readonly unchanged?: boolean;
}

export type ProgressCallback = (current: number, total: number, item: ProgressItem) => void;

/** push/pull/sync 가 공통으로 받는 동기화 옵션. */
export interface BaseSyncOptions {
  readonly paths?: string[];
  readonly force?: boolean;
  readonly dryRun?: boolean;
  readonly onProgress?: ProgressCallback;
  readonly signal?: AbortSignal;
}

/** 원격까지 보는 상태 확인(`status`)의 옵션. */
export interface StatusOptions {
  /** 취소하면 원격을 훑다 멈추고 {@link OperationAbortedError} 를 던진다 — 반쯤 본 상태를 돌려주지 않는다. */
  readonly signal?: AbortSignal;
}

export interface PushOptions extends BaseSyncOptions {
  readonly excludePaths?: string[];
}

export interface PullOptions extends BaseSyncOptions {
  /**
   * Notion 에서 바뀌지 않은 받아 둔 노트도 지금 변환기로 다시 그린다(B14, `sync/rerender-targets.ts`).
   * 볼트에서 고친 노트는 건드리지 않는다. dry-run 에서는 쓰지 않는다 — 다시 그려 봐야 바뀌는지 안다.
   */
  readonly rerender?: boolean;
}

export type SyncOptions = BaseSyncOptions;

export interface PushResult {
  /** 사이드카로 만든(dry-run 은 만들) Notion DB 수(ADR-036). 없으면 0. */
  readonly createdDatabases?: number;
  readonly created: number;
  readonly updated: number;
  readonly deleted: number;
  /**
   * Notion 에 옮김을 반영한 노트 · 폴더 수. 옮기며 본문도 고친 노트도 여기서만 센다 — updated 와
   * 겹치지 않는다. 예전에는 updated 에 섞여, 이름만 바꾼 노트도 「수정」 으로 보였다.
   */
  readonly moved: number;
  /** 폴더 첨부로 올린 파일 수(ADR-054) — 노트 임베드는 노트와 함께 가 여기 들지 않는다. 없으면 0. */
  readonly uploadedFiles?: number;
  readonly failed: FailedOperation[];
  readonly duration: number;
  /**
   * 볼트에서 고쳤지만 올리지 않은 읽기 전용 속성(수식 · 롤업 · ID …) — Notion 이 값을 정한다. 다음 pull 이 Notion
   * 값으로 되돌리므로 화면이 알린다. 예전에는 로그 한 줄만 남아 고친 값이 말없이 사라졌다. 없으면 빈 목록 · 생략.
   */
  readonly readOnlySkipped?: readonly ReadOnlySkip[];
  /**
   * Notion 이 받는 개수를 넘어 올리지 않은 속성(「한 개만」 으로 둔 파일 · 사람 · relation) — 볼트와 Notion 의 값이
   * 다른 채 남고, 노트에서 줄이면 다음 push 가 보낸다. 없으면 생략.
   */
  readonly overLimitSkipped?: readonly OverLimitSkip[];
  /**
   * 볼트에서 지웠지만 Notion 에서 지우지 않은 노트(`sync.deleteSync` 꺼짐) — 다음 pull 이 Notion 에서 되살린다.
   * 예전에는 아무 말 없이 대기로 적기만 해, 지운 파일이 다음 pull 에 말없이 돌아왔다(D8). 없으면 빈 목록 · 생략.
   */
  readonly unsentDeletions?: readonly string[];
  /**
   * 볼트에서 바꾼 DB 속성 이름(Obsidian 의 속성 이름 바꾸기)을 Notion 의 열 이름으로 바꾼 것 — dry-run 은 바꿀 것
   * (ADR-045). 없으면 생략.
   */
  readonly renamedProperties?: readonly PropertyRename[];
  /** 볼트에서 고친 사이드카의 속성을 Notion DB 에 올린 것 — dry-run 은 올릴 것(ADR-045). 없으면 생략. */
  readonly schemaEdits?: readonly SchemaEdit[];
  /** 볼트에서 고친 `.base` 보기를 Notion 보기에 올린 것(ADR-046) — dry-run 이면 올릴 것. */
  readonly viewEdits?: readonly ViewEdit[];
  /**
   * 볼트에서 DB 폴더 안팎 · 다른 DB 폴더로 옮겨 Notion 에서 페이지 ↔ 행 · 다른 DB 의 행이 된 노트(ADR-047) — dry-run 이면
   * 될 것. 없으면 생략.
   */
  readonly placementChanges?: readonly PlacementChange[];
  /** 볼트에서 옮기거나 이름을 바꾼 DB 폴더(ADR-047) — dry-run 이면 옮길 것. 없으면 생략. */
  readonly databaseMoves?: readonly DatabaseMove[];
}

/** 옮긴 DB 폴더 하나 — {@link PushResult.databaseMoves}. */
export interface DatabaseMove {
  readonly from: string;
  readonly to: string;
  /** Notion 의 DB 도 옮겼나(옮기나). false 면 DB 가 볼트가 받지 않는 곳에 있어 볼트 쪽 자리만 바뀐다. dry-run 은 모른다. */
  readonly inNotion?: boolean;
}

/** 옮긴 노트 하나가 Notion 에서 바뀐 자리 — {@link PushResult.placementChanges}. */
export interface PlacementChange {
  readonly path: string;
  /** 무엇이 되었나 — DB 의 행 · 페이지. */
  readonly becomes: "row" | "page";
  /** 다른 DB 에서 온 행이 대상 DB 에 더한(더할) 열 — Notion 이 값이 있는 속성을 열로 더한다. 없으면 생략. */
  readonly addedColumns?: readonly string[];
}

/** 고친 `.base` 의 보기 하나가 Notion 보기에 한 일 — {@link PushResult.viewEdits}. */
export interface ViewEdit {
  /** `.base` 경로. */
  readonly path: string;
  /** 보기 이름(바꿨으면 새 이름). */
  readonly view: string;
  /** 이름을 바꿨으면 옛 이름. */
  readonly from?: string;
  /** 볼트에서 더해 Notion 에 만든 보기 · 지워 Notion 에서 지운 보기. 없으면 고친 보기. */
  readonly action?: "created" | "deleted";
  /** 올린 것 — 이름 · 열 · 정렬 · 필터. 만들고 지운 보기는 비었다. */
  readonly changed: readonly ("name" | "columns" | "sort" | "filter")[];
}

/** 고친 사이드카 하나가 Notion DB 에 한 일 — {@link PushResult.schemaEdits}. */
export interface SchemaEdit {
  /** 사이드카 경로. */
  readonly path: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  /** 옛 이름 → 새 이름. */
  readonly renamed: ReadonlyArray<readonly [string, string]>;
  /** 속성 이름 → 새 타입. */
  readonly retyped: ReadonlyArray<readonly [string, string]>;
  /** 설정(수식 · 숫자 형식 · 옵션)을 바꾼 속성. */
  readonly redefined: readonly string[];
  /**
   * 지운 선택 옵션 — 속성 이름 → 옵션 이름. Notion 은 그 옵션을 가진 행의 값을 비운다. 없으면 지운 옵션이 없다.
   */
  readonly droppedOptions?: ReadonlyArray<readonly [string, readonly string[]]>;
  /** 이름을 바꾼 선택 옵션 — 속성 이름 · 옛 이름 · 새 이름. 그 값을 가진 Notion 행도 새 이름으로 옮긴다. */
  readonly renamedOptions?: ReadonlyArray<readonly [string, string, string]>;
}

/** 볼트에서 바꾼 DB 속성 이름 하나 — {@link PushResult.renamedProperties}. */
export interface PropertyRename {
  /** DB 폴더. */
  readonly folder: string;
  readonly from: string;
  readonly to: string;
}

/** 노트 하나에서 올리지 않은 읽기 전용 속성. */
export interface ReadOnlySkip {
  readonly path: string;
  readonly properties: readonly string[];
}

/** 노트 하나에서 개수 한도를 넘어 올리지 않은 속성. */
export interface OverLimitSkip {
  readonly path: string;
  readonly properties: readonly {
    readonly name: string;
    /** Notion 이 받는 개수. */
    readonly limit: number;
    /** 노트에 적힌 개수. */
    readonly given: number;
  }[];
}

/**
 * 전체 대조를 한 이유 (ADR-027).
 *
 * - `first` — 받은 것이 없다(처음 pull · 빈 상태 DB).
 * - `forced` — `--force`.
 * - `database-mode` — 루트가 DB 하나라 그 DB 조회가 곧 전체 대조다.
 * - `every-pull` — 주기(`sync.fullReconcileInterval`)가 0 이다.
 * - `due` — 주기가 됐다.
 */
export type FullScanReason = "first" | "forced" | "database-mode" | "every-pull" | "due";

/**
 * 이번 실행이 원격을 얼마나 훑었나 (ADR-027). `incremental` 은 지난 pull 뒤에 바뀐 페이지 · 행 · DB 만
 * 찾았다는 뜻이다 — 원격에서 지운 것 · 범위 밖으로 옮긴 것은 다음 전체 대조가 반영한다. 화면은 이것으로
 * 그 사실과 다음 전체 대조 시각을 알린다.
 */
export interface RemoteScanInfo {
  readonly kind: "full" | "incremental";
  /** 전체 대조한 이유 — `full` 에만. */
  readonly reason?: FullScanReason;
  /** 마지막으로 전체 대조를 마친 때. 한 번도 없으면 null. */
  readonly lastFullAt: string | null;
  /** 다음 전체 대조 예정 시각 — `incremental` 에만. null 이면 이미 때가 됐다(다음 pull 이 한다). */
  readonly nextFullAt: string | null;
  /**
   * Notion 에서 지운 노트가 아직 볼트에 반영되지 않았을 수 있나 — 바뀐 것만 찾았고 원격 삭제를 볼트에
   * 반영하는 설정(`sync.deleteSync`)일 때. pull 은 추적 중인 것을 차례로 몇 개씩 묻는다 — 이번에 모두
   * 물었으면 false 다. 나머지는 다음 pull 들 · 다음 전체 대조가 반영한다. 설정이 꺼져 있으면 원격 삭제는
   * 볼트에 반영하지 않으므로 늘 false 다.
   */
  readonly deletionsDeferred: boolean;
  /** 바뀐 것이 보이지 않아 조회하지 않은 DB 수 — pull 에만. */
  readonly skippedDatabases?: number;
}

/** Notion 에서 바뀐 DB 속성을 행 노트의 키에 옮긴 것(ADR-045). */
export interface SchemaFollowed {
  /** DB 폴더. */
  readonly folder: string;
  /** 옛 이름 → 새 이름. */
  readonly renamed: ReadonlyArray<readonly [string, string]>;
  /** Notion 에서 지운 속성. */
  readonly removed: readonly string[];
  /** 키를 바꾼 행 노트 수. */
  readonly rows: number;
  /** 지운 속성이지만 올리지 않은 로컬 값이 있어 노트에 남긴 키. */
  readonly kept: ReadonlyArray<{ readonly path: string; readonly key: string }>;
}

export interface PullResult {
  readonly created: number;
  readonly updated: number;
  readonly deleted: number;
  /**
   * 로컬에서 사라졌다가 리모트 원본으로 되살린 파일 수.
   * updated 와 분리해 보고한다 — "수정 N건" 에 섞이면 사용자는 자기 볼트에서
   * 파일이 없어졌다가 복구됐다는 사실 자체를 알 수 없다.
   */
  readonly restored: number;
  /** 되살린(dry-run 은 되살릴) 노트 · 행의 경로 — {@link restored} 의 목록. 없으면 생략. */
  readonly restoredPaths?: readonly string[];
  /**
   * 양쪽이 다른 줄을 고쳐 받은 원격에 로컬 편집을 합친 노트 · 행(`sync.conflictStrategy: "merge"`) — {@link updated} 에도 센다.
   * 합친 글은 아직 Notion 에 없다 — 이어지는 push(`sync` 는 같은 실행)가 올린다. 없으면 생략.
   */
  readonly mergedPaths?: readonly string[];
  /**
   * 상태 기록에 없던 같은 자리의 노트 · 행을 그 Notion 페이지와 다시 이은 것(P7) — 상태 DB 를 잃었거나 처음 잇는 볼트.
   * 새로 받은 것({@link created})에 세지 않는다. 글이 달라 충돌로 이은 것은 {@link conflicts} 에도 든다. 없으면 생략.
   */
  readonly relinkedPaths?: readonly string[];
  /**
   * dry-run 만 — {@link relinkedPaths} 는 이은 것이 아니라 실제 pull 이 다시 이을 것이다(P7). 미리 보기는 노트 글을 받아
   * 견주지 않아 글이 다른 노트는 실제 pull 에서 충돌로 남는다. 자연 이름의 노트는 이은 노트가 없는 볼트에서만 이을 것으로
   * 센다 — 이은 노트가 있는 볼트는 글이 같아야 잇는다. 이을 노트가 없으면 생략.
   */
  readonly relinkPending?: true;
  /**
   * dry-run 만 — 본문을 읽지 않은 새 페이지 안의 DB 행은 세지 않았다. 받아 봐야 그 DB 가 있는지 안다. 루트 아래 · 미리 보며
   * 읽은 본문 안의 새 DB 는 센다. 없으면 생략.
   */
  readonly undiscoveredDatabases?: true;
  /**
   * 볼트에서 고쳐 덮어쓰지 않은 사이드카(`.notion.json`) — push 하면 고친 속성을 Notion 에 올린다(ADR-045). 없으면 생략.
   */
  readonly heldSidecars?: readonly string[];
  /**
   * 볼트에서 보기를 고쳐 덮어쓰지 않은 `.base` — push 하면 고친 보기 이름 · 열 · 정렬 · 필터와 더하고 지운 보기를 Notion 에 올린다(ADR-046).
   * 없으면 생략.
   */
  readonly heldBases?: readonly string[];
  /** Notion 에서 바뀐 속성을 행 노트에 옮긴 DB 마다(ADR-045). 없으면 생략. */
  readonly schemaFollowed?: readonly SchemaFollowed[];
  readonly conflicts: Conflict[];
  readonly writtenPaths: string[];
  readonly failed: FailedOperation[];
  readonly duration: number;
  readonly imageCount: number;
  readonly fileCount: number;
  readonly linkCount: number;
  /** 원격을 얼마나 훑었나. 원격을 보지 않은 실행(받기 방향이 아님 · 취소)에는 없다. */
  readonly remoteScan?: RemoteScanInfo;
  /** Notion 에서 옮긴 페이지를 볼트에서 옮긴 것(ADR-039) — dry-run 은 옮길 것. 없으면 옮긴 것이 없다. */
  readonly moved?: readonly RemoteMove[];
  /**
   * Notion 휴지통에 있지만 `sync.deleteSync` 가 꺼져 있어 볼트에 남긴 노트(ADR-058). 예전에는 아무 말이 없다가 그 노트를
   * 고쳐 push 할 때서야 실패했다. 없으면 생략.
   */
  readonly remoteTrashed?: readonly string[];
  /** Notion 에서 옮겼지만 볼트에서 옮기지 않은 것과 그 까닭. */
  readonly moveSkipped?: readonly RemoteMoveSkip[];
  /** 옮기거나 이름을 바꾼 노트를 가리키던 링크를 고친 노트 — 없으면 고친 것이 없다. 이 연결이 보지 않는 노트는 볼트 맨 위 기준 경로다. */
  readonly relinked?: readonly string[];
  /**
   * Notion 에 새로 생겼지만 동기화에서 뺀 자리(paths · `.im-nobsidian-ignore`)에 놓일 것이라 받지 않은 페이지 —
   * 받았다면 놓였을 경로. dry-run 은 받지 않을 것.
   */
  readonly excluded?: readonly string[];
}

/** Notion 에서 옮긴 페이지를 볼트에서 옮긴 것 하나 — 노트 하나거나 폴더 하나다. */
export interface RemoteMove {
  readonly from: string;
  readonly to: string;
  /** Notion 에서 바꾼 제목으로 이름을 바꾼 것(`sync.renameOnTitleChange`) — 없으면 옮긴 것. */
  readonly renamed?: boolean;
}

/** 옮기지 않고 둔 것과 그 까닭 — 볼트에서 직접 옮기면 다음 push 가 Notion 을 맞춘다. */
export interface RemoteMoveSkip {
  readonly path: string;
  readonly reason: string;
}

export interface SyncResult {
  readonly push: PushResult;
  readonly pull: PullResult;
  readonly conflicts: Conflict[];
  readonly duration: number;
}

/** 볼트에서 옮기거나 이름을 바꾼 폴더 — 다음 push 가 Notion 에 반영한다(DB 폴더는 볼트 쪽만). */
export interface FolderMoveChange {
  readonly from: string;
  readonly to: string;
}

/**
 * 변경 하나를 줄 비교로 보이는 두 글 — `SyncOrchestrator.localChangeDiff` · `remoteChangeDiff` 가 내고,
 * `lineDiff` 로 견준다.
 */
export interface ChangeDiff {
  /** 볼트 경로 — 옮긴 노트는 새 자리. */
  readonly path: string;
  readonly type: LocalChange["type"];
  /** 옮긴 노트의 옛 자리. */
  readonly movedFrom?: string;
  /** 지난 동기화 때의 글. 새 노트는 null — 견줄 옛 글이 없다. */
  readonly before: string | null;
  /** 지금 글 — 로컬 변경은 볼트의 글, 원격 변경은 Notion 의 글. 지운 노트 · 페이지는 null. */
  readonly after: string | null;
}

export interface StatusResult {
  readonly localChanges: LocalChange[];
  /** 옮긴 폴더. 그 안의 노트는 `localChanges` 에 `moved` 로 따로 있다. */
  readonly folderMoves: readonly FolderMoveChange[];
  readonly remoteChanges: RemoteChange[];
  readonly conflicts: Conflict[];
  readonly conflictRecords: SyncRecord[];
  readonly pendingOperations: number;
  readonly lastSyncAt: string | null;
  /**
   * 마지막으로 원격을 전체 대조한 pull 이 시작한 때. 한 번도 없으면 null. Notion 에서 지운 노트는 전체
   * 대조 때 볼트에 반영된다 — 화면은 이것으로 그때를 알린다 (ADR-027).
   */
  readonly lastFullScanAt: string | null;
  /** 원격을 얼마나 훑었나. 로컬만 본 확인(`statusLocal`)에는 없다. */
  readonly remoteScan?: RemoteScanInfo;
  /**
   * 다음 pull 이 볼트에서 옮기거나(Notion 에서 옮긴 페이지) 이름을 바꿀(바꾼 제목) 노트 · 옮기지 않을 것과 까닭.
   * 원격을 본 확인에만 있다. 옮기기만 하고 고치지 않은 페이지는 전체 대조(pull)에서야 보인다.
   */
  readonly remoteMoves?: readonly RemoteMove[];
  readonly remoteMoveSkipped?: readonly RemoteMoveSkip[];
  /** Notion 에 새로 생겼지만 뺀 자리에 놓일 것이라 다음 pull 이 받지 않을 페이지의 경로. `remoteChanges` 에서 뺐다. */
  readonly remoteExcluded?: readonly string[];
  /** Notion 휴지통에 있지만 볼트에 남긴 노트(`sync.deleteSync` 꺼짐) — 지난 pull 이 확인한 것. 없으면 생략. */
  readonly remoteTrashed?: readonly string[];
}

export interface FailedOperation {
  readonly path: string;
  readonly operation: OperationType;
  readonly error: string;
}
