import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  getLogger,
  setLogger,
  SyncBusyError,
  type Conflict,
  type ResolutionChoice,
  type SyncOrchestrator,
  type SyncRecord,
} from "@im-nobsidian/core";
import { SyncController } from "../../src/sync/sync-controller.js";
import type { SyncControllerHooks } from "../../src/sync/sync-controller.js";

interface MockOrchestrator {
  push: ReturnType<typeof vi.fn>;
  pull: ReturnType<typeof vi.fn>;
  sync: ReturnType<typeof vi.fn>;
  status: ReturnType<typeof vi.fn>;
  statusLocal: ReturnType<typeof vi.fn>;
  recordLocalRename: ReturnType<typeof vi.fn>;
  recordLocalDelete: ReturnType<typeof vi.fn>;
  listConflicts: ReturnType<typeof vi.fn>;
  clearStaleConflicts: ReturnType<typeof vi.fn>;
  resolveConflict: ReturnType<typeof vi.fn>;
  discardLocalChange: ReturnType<typeof vi.fn>;
  prepareFolderDatabase: ReturnType<typeof vi.fn>;
  localChangeDiff: ReturnType<typeof vi.fn>;
  remoteChangeDiff: ReturnType<typeof vi.fn>;
  userBaseFilterFixes: ReturnType<typeof vi.fn>;
  resolveUserBaseFilterFixes: ReturnType<typeof vi.fn>;
}

function createMockOrchestrator(): MockOrchestrator {
  return {
    push: vi
      .fn()
      .mockResolvedValue({ created: 0, updated: 0, deleted: 0, moved: 0, failed: [], duration: 0 }),
    pull: vi.fn().mockResolvedValue({
      created: 0,
      updated: 0,
      deleted: 0,
      conflicts: [],
      writtenPaths: [],
      failed: [],
      duration: 0,
    }),
    sync: vi.fn().mockResolvedValue({
      pull: { created: 0, updated: 0, deleted: 0, failed: [] },
      push: { created: 0, updated: 0, deleted: 0, moved: 0, failed: [] },
      conflicts: [],
      duration: 0,
    }),
    status: vi.fn().mockResolvedValue({
      lastSyncAt: null,
      localChanges: [],
      folderMoves: [],
      remoteChanges: [],
      conflicts: [],
      conflictRecords: [],
      pendingOperations: 0,
    }),
    discardLocalChange: vi.fn().mockResolvedValue(undefined),
    prepareFolderDatabase: vi.fn(),
    localChangeDiff: vi.fn(),
    remoteChangeDiff: vi.fn(),
    userBaseFilterFixes: vi.fn(() => []),
    resolveUserBaseFilterFixes: vi.fn(async () => []),
    statusLocal: vi.fn().mockResolvedValue({
      lastSyncAt: null,
      localChanges: [],
      folderMoves: [],
      conflicts: [],
      conflictRecords: [],
    }),
    recordLocalRename: vi.fn(),
    recordLocalDelete: vi.fn(),
    listConflicts: vi.fn().mockResolvedValue([]),
    clearStaleConflicts: vi.fn(() => []),
    resolveConflict: vi.fn(async (conflict: Conflict, choice: ResolutionChoice) => ({
      path: conflict.syncRecord.obsidianPath,
      choice,
      success: true,
    })),
  };
}

/** 충돌 하나 — 컨트롤러는 경로와 원격 변경 종류만 본다. */
function conflictAt(path: string, remote: "modified" | "deleted" = "modified"): Conflict {
  return { syncRecord: { obsidianPath: path }, remoteChange: { type: remote } } as Conflict;
}

/** 상태 DB 의 충돌 기록 — 패널은 id 와 경로만 본다. */
function conflictRecord(path: string): SyncRecord {
  return { id: `record:${path}`, obsidianPath: path } as SyncRecord;
}

/** 로컬 새로고침(`statusLocal`)이 읽을 상태 DB — 충돌로 남은 노트를 준다. 원격을 읽지 않아 `conflicts` 는 늘 비었다. */
function localStatus(conflictPaths: string[] = [], overrides: Record<string, unknown> = {}) {
  return {
    lastSyncAt: null,
    localChanges: [],
    folderMoves: [],
    remoteChanges: [],
    conflicts: [],
    conflictRecords: conflictPaths.map(conflictRecord),
    pendingOperations: conflictPaths.length,
    ...overrides,
  };
}

function createHooks(): {
  hooks: Required<Pick<SyncControllerHooks, "onState" | "onNotice" | "onStatusBar">>;
  onState: ReturnType<typeof vi.fn>;
  onNotice: ReturnType<typeof vi.fn>;
  onStatusBar: ReturnType<typeof vi.fn>;
} {
  const onState = vi.fn();
  const onNotice = vi.fn();
  const onStatusBar = vi.fn();
  return { hooks: { onState, onNotice, onStatusBar }, onState, onNotice, onStatusBar };
}

function makeController(mock: MockOrchestrator, hooks: SyncControllerHooks): SyncController {
  return new SyncController(mock as unknown as SyncOrchestrator, hooks);
}

describe("SyncController", () => {
  let mock: MockOrchestrator;

  beforeEach(() => {
    mock = createMockOrchestrator();
  });

  describe("직접 만든 .base 의 폴더 필터", () => {
    const fix = { path: "내/할일.base", from: "A/T", to: "A/U" };

    it("작업이 끝난 뒤 묻고, 고치기를 고르면 고친다", async () => {
      mock.userBaseFilterFixes.mockReturnValue([fix]);
      mock.resolveUserBaseFilterFixes.mockResolvedValue(["내/할일.base"]);
      const { hooks, onNotice } = createHooks();
      let busyWhileAsking: boolean | null = null;
      const controller = makeController(mock, {
        ...hooks,
        confirmBaseFilterFixes: async (fixes) => {
          expect(fixes).toEqual([fix]);
          busyWhileAsking = controller.isSyncing();
          return true;
        },
      });

      await controller.pull();

      expect(busyWhileAsking).toBe(false);
      expect(mock.resolveUserBaseFilterFixes).toHaveBeenCalledWith(true);
      expect(onNotice).toHaveBeenCalledWith("Im-Nobsidian: .base 1개의 폴더 필터를 고쳤습니다");
    });

    it("그대로 두기는 기록만 지우고, 답하지 않고 닫으면 다음에 다시 묻는다", async () => {
      mock.userBaseFilterFixes.mockReturnValue([fix]);
      const answers: Array<boolean | null> = [false, null];
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, {
        ...hooks,
        confirmBaseFilterFixes: async () => answers.shift()!,
      });

      await controller.push();
      expect(mock.resolveUserBaseFilterFixes).toHaveBeenCalledWith(false);
      await controller.push();
      expect(mock.resolveUserBaseFilterFixes).toHaveBeenCalledTimes(1);
      expect(onNotice).not.toHaveBeenCalledWith(expect.stringContaining("폴더 필터를 고쳤"));
    });

    it("물을 것이 없으면 묻지 않는다", async () => {
      const ask = vi.fn();
      const { hooks } = createHooks();
      await makeController(mock, { ...hooks, confirmBaseFilterFixes: ask }).sync();
      expect(ask).not.toHaveBeenCalled();
    });
  });

  describe("push", () => {
    it("성공 시 시작·완료 상태와 요약 알림을 방출하고 상태를 새로고침한다", async () => {
      mock.push.mockResolvedValue({
        created: 1,
        updated: 2,
        deleted: 0,
        failed: [],
        duration: 1500,
      });
      const { hooks, onState, onNotice, onStatusBar } = createHooks();
      const controller = makeController(mock, hooks);

      await controller.push();

      // 시작: 상태바 syncing + operationType push
      expect(onStatusBar).toHaveBeenNthCalledWith(1, "syncing");
      expect(onState).toHaveBeenCalledWith(
        expect.objectContaining({ syncState: "syncing", operationType: "push" }),
      );
      expect(onNotice).toHaveBeenCalledWith("Im-Nobsidian: Push 시작...");
      // 완료: 요약 + ready
      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Push 완료 — 생성 1 / 수정 2 / 삭제 0 (1.5s)",
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("ready");
      expect(onState).toHaveBeenCalledWith(
        expect.objectContaining({
          completionSummary: "Push 완료 — 생성 1 / 수정 2 / 삭제 0",
          operationType: null,
        }),
      );
      // 완료 후 로컬 상태 새로고침
      expect(mock.statusLocal).toHaveBeenCalledTimes(1);
      expect(controller.isSyncing()).toBe(false);
    });

    it("실패 건수를 요약에 포함한다", async () => {
      mock.push.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        failed: [{ path: "a.md" }, { path: "b.md" }],
        duration: 0,
      });
      const { hooks, onNotice } = createHooks();
      await makeController(mock, hooks).push();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Push 완료 — 생성 0 / 수정 0 / 삭제 0 / 실패 2 (0.0s)",
      );
    });

    it("올리지 않은 읽기 전용 속성은 오래 남는 알림으로 따로 알린다 — 다음 Pull 이 되돌린다", async () => {
      mock.push.mockResolvedValue({
        created: 0,
        updated: 1,
        deleted: 0,
        failed: [],
        duration: 0,
        readOnlySkipped: [{ path: "db/행.md", properties: ["합계", "ID"] }],
      });
      const { hooks, onNotice } = createHooks();
      await makeController(mock, hooks).push();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Push 완료 — 생성 0 / 수정 1 / 삭제 0 (0.0s)",
      );
      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 읽기 전용 속성은 Notion 이 값을 정해 올리지 않았습니다 — 다음 Pull 이 Notion 값으로 되돌립니다: 합계, ID (노트 1개)",
        expect.any(Number),
      );
    });

    it("개수 한도를 넘어 올리지 않은 속성을 알린다", async () => {
      mock.push.mockResolvedValue({
        created: 0,
        updated: 1,
        deleted: 0,
        failed: [],
        duration: 0,
        overLimitSkipped: [
          { path: "db/행.md", properties: [{ name: "담당", limit: 1, given: 2 }] },
        ],
      });
      const { hooks, onNotice } = createHooks();
      await makeController(mock, hooks).push();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Notion 이 받는 개수를 넘은 속성은 올리지 않았습니다 — 노트에서 줄이면 올립니다: 담당(1개까지) (노트 1개)",
        expect.any(Number),
      );
    });

    it("볼트에서 바꾼 속성 이름을 Notion 열에 옮긴 것을 Push 때 알린다 (ADR-045)", async () => {
      mock.push.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        failed: [],
        duration: 0,
        renamedProperties: [{ folder: "할 일", from: "점수", to: "점수표" }],
      });
      const { hooks, onNotice } = createHooks();
      await makeController(mock, hooks).push();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 볼트에서 바꾼 속성 이름을 Notion 열에 옮겼습니다: 점수 → 점수표",
        expect.any(Number),
      );
    });

    it("사이드카에서 고친 속성은 Push 때 올린 것을, Pull 때 덮어쓰지 않은 것을 알린다 (ADR-045)", async () => {
      mock.push.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        failed: [],
        duration: 0,
        schemaEdits: [
          {
            path: "a.notion.json",
            added: ["마감"],
            removed: [],
            renamed: [],
            retyped: [],
            redefined: [],
          },
        ],
      });
      mock.pull.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        restored: 0,
        heldSidecars: ["a.notion.json"],
        conflicts: [],
        writtenPaths: [],
        failed: [],
        duration: 0,
      });
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.push();
      await controller.pull();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 사이드카에서 고친 속성을 Notion 에 올렸습니다: 마감 더함",
        expect.any(Number),
      );
      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 고친 사이드카는 덮어쓰지 않았습니다 — Push 하면 고친 속성을 Notion 에 올립니다: a.notion.json",
        expect.any(Number),
      );
    });

    it("거절한 로컬 삭제는 Push 때 되살아날 것을, Pull 때 되살린 것을 알린다 (D8)", async () => {
      mock.push.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        failed: [],
        duration: 0,
        unsentDeletions: ["가.md", "나.md", "다.md", "라.md"],
      });
      mock.pull.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        restored: 1,
        restoredPaths: ["가.md"],
        conflicts: [],
        writtenPaths: ["가.md"],
        failed: [],
        duration: 0,
      });
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.push();
      await controller.pull();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 볼트에서 지운 노트 4개는 Notion 에서 지우지 않았습니다(삭제 동기화 꺼짐) — 다음 Pull 이 되살립니다: 가.md, 나.md, 다.md 외 1개",
        expect.any(Number),
      );
      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 볼트에서 지운 노트 1개를 Notion 에서 되살렸습니다 — 삭제 동기화가 꺼져 있어 Notion 에 보내지 않습니다: 가.md",
        expect.any(Number),
      );
    });

    it("상태 기록을 잃은 볼트에서 다시 이은 노트를 알린다 (P7)", async () => {
      mock.pull.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        restored: 0,
        relinkedPaths: ["가.md", "나.md"],
        conflicts: [],
        writtenPaths: [],
        failed: [],
        duration: 0,
      });
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.pull();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 상태 기록에 없던 노트 2개를 같은 자리의 Notion 페이지와 다시 이었습니다 — 새로 받지 않았습니다: 가.md, 나.md",
        expect.any(Number),
      );
    });

    it("옮긴 노트 · 폴더는 수정과 따로 「이동」 으로 요약한다", async () => {
      mock.push.mockResolvedValue({
        created: 0,
        updated: 1,
        deleted: 0,
        moved: 3,
        failed: [],
        duration: 0,
      });
      mock.sync.mockResolvedValue({
        pull: { created: 0, updated: 0, deleted: 0, failed: [] },
        push: { created: 0, updated: 0, deleted: 0, moved: 2, failed: [] },
        conflicts: [],
        duration: 0,
      });
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.push();
      await controller.sync();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Push 완료 — 생성 0 / 수정 1 / 삭제 0 / 이동 3 (0.0s)",
      );
      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Sync 완료 — Pull(+0 ~0 -0) Push(+0 ~0 -0 →2) (0.0s)",
      );
    });

    it("진행률 콜백은 syncing 상태와 진행도를 방출한다", async () => {
      const { hooks, onState } = createHooks();
      await makeController(mock, hooks).push();

      const onProgress = mock.push.mock.calls[0]![0].onProgress as (
        c: number,
        t: number,
        i: { path: string },
      ) => void;
      onProgress(5, 10, { path: "note.md" });

      expect(onState).toHaveBeenCalledWith({
        syncState: "syncing",
        progress: { current: 5, total: 10, currentPath: "note.md" },
      });
    });

    it("실패 시 error 상태와 메시지를 방출한다", async () => {
      mock.push.mockRejectedValue(new Error("network down"));
      const { hooks, onNotice, onStatusBar, onState } = createHooks();
      const controller = makeController(mock, hooks);

      await controller.push();

      expect(onNotice).toHaveBeenCalledWith("Im-Nobsidian Push 실패: network down");
      expect(onStatusBar).toHaveBeenLastCalledWith("error");
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ syncState: "error", errorMessage: "network down" }),
      );
      expect(controller.isSyncing()).toBe(false);
    });
  });

  describe("pull", () => {
    it("옮긴 노트와 이름을 바꾼 노트를 따로 세고, 링크를 고친 노트 수를 알린다 (ADR-040)", async () => {
      mock.pull.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        conflicts: [],
        writtenPaths: [],
        failed: [],
        duration: 1000,
        moved: [
          { from: "a.md", to: "b.md", renamed: true },
          { from: "c.md", to: "D/c.md" },
          { from: "e.md", to: "f.md", renamed: true },
        ],
        relinked: ["x.md"],
        excluded: ["Private/a.md"],
      });
      mock.statusLocal.mockResolvedValue(localStatus([]));
      const { hooks, onNotice } = createHooks();
      await makeController(mock, hooks).pull();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Pull 완료 — 생성 0 / 수정 0 / 삭제 0 / 이동 1 / 이름 변경 2 / 링크 고침 1 / 받지 않음 1(동기화 범위 밖) (1.0s)",
      );
    });

    it("받은 그림 · 파일 수를 알린다 — 다른 볼트가 고친 첨부만 받아도 바뀐 것이 보인다", async () => {
      mock.pull.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        conflicts: [],
        writtenPaths: [],
        failed: [],
        duration: 1000,
        imageCount: 2,
        fileCount: 1,
      });
      mock.statusLocal.mockResolvedValue(localStatus([]));
      const { hooks, onNotice } = createHooks();
      await makeController(mock, hooks).pull();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Pull 완료 — 생성 0 / 수정 0 / 삭제 0 / 받은 그림 2 / 받은 파일 1 (1.0s)",
      );
    });

    it("충돌이 있으면 conflict 상태와 충돌 건수를 요약에 포함한다", async () => {
      mock.pull.mockResolvedValue({
        created: 1,
        updated: 0,
        deleted: 0,
        conflicts: [{ path: "x.md" }],
        writtenPaths: [],
        failed: [],
        duration: 2000,
      });
      mock.statusLocal.mockResolvedValue(localStatus(["x.md"]));
      const { hooks, onNotice, onStatusBar, onState } = createHooks();
      await makeController(mock, hooks).pull();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Pull 완료 — 생성 1 / 수정 0 / 삭제 0 / 충돌 1 (2.0s)",
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("conflict");
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          syncState: "conflict",
          conflictRecords: [conflictRecord("x.md")],
        }),
      );
    });

    it("끝난 뒤 로컬 새로고침이 실패해도 「동기화 중」 에 남지 않는다 — 작업이 정한 단계에 선다", async () => {
      mock.pull.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        conflicts: [{ path: "x.md" }],
        writtenPaths: [],
        failed: [],
        duration: 0,
      });
      mock.statusLocal.mockRejectedValue(new Error("vault read failed"));
      const { hooks, onStatusBar, onState } = createHooks();
      await makeController(mock, hooks).pull();

      expect(onStatusBar).toHaveBeenLastCalledWith("conflict");
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ syncState: "conflict", operationType: null, progress: null }),
      );
    });
  });

  describe("sync", () => {
    it("Pull 이 받은 파일 수를 요약에 적는다", async () => {
      mock.sync.mockResolvedValue({
        pull: { created: 0, updated: 0, deleted: 0, failed: [], imageCount: 0, fileCount: 3 },
        push: { created: 0, updated: 0, deleted: 0, failed: [] },
        conflicts: [],
        duration: 1000,
      });
      const { hooks, onNotice } = createHooks();
      await makeController(mock, hooks).sync();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Sync 완료 — Pull(+0 ~0 -0) Push(+0 ~0 -0) / 받은 파일 3 (1.0s)",
      );
    });

    it("Pull/Push 양방향 요약을 방출한다", async () => {
      mock.sync.mockResolvedValue({
        pull: { created: 2, updated: 1, deleted: 0, failed: [] },
        push: { created: 3, updated: 0, deleted: 1, failed: [] },
        conflicts: [],
        duration: 3000,
      });
      const { hooks, onNotice } = createHooks();
      await makeController(mock, hooks).sync();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Sync 완료 — Pull(+2 ~1 -0) Push(+3 ~0 -1) (3.0s)",
      );
    });
  });

  describe("변경 패널 항목별 동작", () => {
    it("항목 올리기는 그 노트만 push 한다", async () => {
      const { hooks } = createHooks();
      await makeController(mock, hooks).push(["a/노트.md"]);
      expect(mock.push).toHaveBeenCalledWith(expect.objectContaining({ paths: ["a/노트.md"] }));
    });

    it("되돌리기는 그 노트를 되돌리고 로컬 변경을 새로고친다", async () => {
      const { hooks, onNotice } = createHooks();
      await makeController(mock, hooks).discard("노트.md");
      expect(mock.discardLocalChange).toHaveBeenCalledWith("노트.md");
      expect(mock.statusLocal).toHaveBeenCalled();
      expect(onNotice).toHaveBeenCalledWith(expect.stringContaining("노트.md"));
    });

    it("되돌리지 못하면 이유를 알린다", async () => {
      mock.discardLocalChange.mockRejectedValueOnce(
        new Error("추적하지 않는 새 노트라 되돌릴 원본이 없습니다"),
      );
      const { hooks, onState, onNotice } = createHooks();
      await makeController(mock, hooks).discard("새.md");
      expect(onNotice).toHaveBeenCalledWith(expect.stringContaining("추적하지 않는 새 노트"));
      expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ syncState: "error" }));
    });

    it("폴더를 DB 로 올릴 준비 — 무엇을 만들지 알리고 변경 목록을 새로고친다", async () => {
      mock.prepareFolderDatabase.mockResolvedValueOnce({
        folder: "Books",
        sidecarPath: "Books/Books.notion.json",
        rows: 3,
        properties: [{ name: "별점", type: "number", reason: "" }],
        views: ["전체"],
        skipped: [{ what: "보기 지도", reason: "" }],
        pagesToRows: 2,
      });
      const { hooks, onState, onNotice } = createHooks();
      await makeController(mock, hooks).prepareDatabase("Books", ".obsidian");
      expect(mock.prepareFolderDatabase).toHaveBeenCalledWith("Books", ".obsidian");
      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Books 를 다음 push 에서 Notion DB 로 만듭니다 — 행 3 · 속성 1 · 보기 1 · " +
          "옮기지 않은 것 1. 속성 타입은 Books/Books.notion.json 에서 고칠 수 있습니다. " +
          "이미 올린 노트 2개는 같은 페이지째 행으로 옮깁니다.",
      );
      expect(mock.statusLocal).toHaveBeenCalled();
      expect(onState).not.toHaveBeenCalledWith(expect.objectContaining({ syncState: "error" }));
    });

    it("준비를 거절하면 까닭만 알린다 — 오류 상태로 두지 않는다", async () => {
      mock.prepareFolderDatabase.mockRejectedValueOnce(
        new Error("하위 폴더에 Notion 에 올린 노트 · 폴더가 있다"),
      );
      const { hooks, onState, onNotice } = createHooks();
      await makeController(mock, hooks).prepareDatabase("Books", ".obsidian");
      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: DB 로 올릴 준비를 하지 못함 — 하위 폴더에 Notion 에 올린 노트 · 폴더가 있다",
      );
      expect(onState).not.toHaveBeenCalledWith(expect.objectContaining({ syncState: "error" }));
    });

    it("항목 받기는 그 노트만 pull 한다 — 전체 받기는 범위를 싣지 않는다", async () => {
      const { hooks } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.pull(["a/노트.md"]);
      await controller.pull();
      expect(mock.pull.mock.calls[0][0]).toMatchObject({ paths: ["a/노트.md"] });
      expect(mock.pull.mock.calls[1][0]).not.toHaveProperty("paths");
    });

    it("전체 확인 pull 은 원격을 전체 대조하라고 넘기고 그렇게 알린다 — 보통 pull 은 넘기지 않는다", async () => {
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.pull(undefined, { force: true });
      await controller.pull();

      expect(mock.pull.mock.calls[0][0]).toMatchObject({ force: true });
      expect(mock.pull.mock.calls[0][0]).not.toHaveProperty("paths");
      expect(mock.pull.mock.calls[1][0]).not.toHaveProperty("force");
      expect(onNotice).toHaveBeenCalledWith("Im-Nobsidian: Pull(전체 확인) 시작...");
    });

    it("다시 그리기 pull 은 받아 둔 노트를 다시 그리라고 넘기고 그렇게 알린다(B14)", async () => {
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.pull(undefined, { rerender: true });
      await controller.pull();

      expect(mock.pull.mock.calls[0][0]).toMatchObject({ rerender: true });
      expect(mock.pull.mock.calls[1][0]).not.toHaveProperty("rerender");
      expect(onNotice).toHaveBeenCalledWith("Im-Nobsidian: Pull(다시 그리기) 시작...");
    });
  });

  describe("받은 원격 변경은 목록에서 빠진다", () => {
    const edited = {
      pageId: "3e813b18-d382-8127-a761-c5dc986d858a",
      type: "modified",
      path: "a/가.md",
    };
    const other = { pageId: "p-b", type: "modified", path: "나.md" };
    const fresh = { pageId: "p-c", type: "created", title: "Notion 새 페이지" };

    function pulled(overrides: Record<string, unknown> = {}) {
      return {
        created: 0,
        updated: 0,
        deleted: 0,
        restored: 0,
        conflicts: [],
        writtenPaths: [],
        failed: [],
        duration: 0,
        imageCount: 0,
        fileCount: 0,
        linkCount: 0,
        ...overrides,
      };
    }

    /** 원격까지 확인해 세 변경을 목록에 올린 컨트롤러. */
    async function checked() {
      mock.status.mockResolvedValue({
        lastSyncAt: null,
        localChanges: [],
        remoteChanges: [edited, other, fresh],
        conflicts: [],
        conflictRecords: [],
        pendingOperations: 0,
      });
      const { hooks, onState } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.refreshStatus(true);
      onState.mockClear();
      const shown = () =>
        onState.mock.calls
          .map(([patch]) => patch)
          .filter((patch) => "remoteChanges" in patch)
          .at(-1)?.remoteChanges;
      return { controller, shown };
    }

    it("항목 받기는 그 노트만 뺀다 — 이어 받으면 남은 목록에서 이어 뺀다", async () => {
      const { controller, shown } = await checked();
      mock.pull.mockResolvedValue(pulled({ updated: 1 }));
      await controller.pull(["a/가.md"]);
      expect(shown()).toEqual([other, fresh]);
      await controller.pull(["나.md"]);
      expect(shown()).toEqual([fresh]);
    });

    it("전체 받기는 모두 뺀다", async () => {
      const { controller, shown } = await checked();
      mock.pull.mockResolvedValue(pulled({ created: 1, updated: 2 }));
      await controller.pull();
      expect(shown()).toEqual([]);
    });

    it("받지 못한 노트는 남긴다 — 실패가 있으면 어느 새 페이지가 실패했는지 몰라 새 페이지도 남긴다", async () => {
      const { controller, shown } = await checked();
      mock.pull.mockResolvedValue(
        pulled({ failed: [{ path: "나.md", operation: "update", error: "429" }] }),
      );
      await controller.pull();
      expect(shown()).toEqual([other, fresh]);
    });

    it("충돌한 노트는 남긴다 — id 를 쓰는 모양이 달라도 같은 페이지로 본다", async () => {
      const { controller, shown } = await checked();
      mock.pull.mockResolvedValue(
        pulled({
          conflicts: [{ remoteChange: { pageId: "3e813b18d3828127a761c5dc986d858a" } }],
        }),
      );
      await controller.pull();
      expect(shown()).toEqual([edited]);
    });

    it("취소한 pull 은 무엇을 받았는지 몰라 목록을 그대로 둔다", async () => {
      const { controller, shown } = await checked();
      mock.pull.mockImplementation(async () => {
        controller.cancel();
        return pulled({ updated: 1 });
      });
      await controller.pull();
      expect(shown()).toBeUndefined();
    });

    it("Sync · 볼트 이벤트 sync 도 받은 것을 뺀다", async () => {
      const sync = { push: pulled(), pull: pulled({ updated: 1 }), conflicts: [], duration: 0 };
      mock.sync.mockResolvedValue(sync);

      const user = await checked();
      await user.controller.sync();
      expect(user.shown()).toEqual([]);

      const vault = await checked();
      await vault.controller.vaultSync();
      expect(vault.shown()).toEqual([]);
    });
  });

  describe("처리하지 못한 것 · 알림 밖의 결과를 남긴다 (P8)", () => {
    const failure = (path: string, error: string) => ({ path, operation: "update", error });

    it("실패한 노트의 까닭을 알리고 패널에 남긴다 — 예전엔 수만 알렸다", async () => {
      mock.push.mockResolvedValue({
        created: 0,
        updated: 1,
        deleted: 0,
        moved: 0,
        failed: [failure("a.md", "Notion 400: body too long"), failure("b.md", "429")],
        duration: 0,
      });
      const { hooks, onNotice, onState, onStatusBar } = createHooks();
      await makeController(mock, hooks).push();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 2개를 처리하지 못했습니다 — a.md: Notion 400: body too long · b.md: 429",
        8000,
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("error");
      expect(onState).toHaveBeenCalledWith(
        expect.objectContaining({
          syncState: "error",
          errorMessage: expect.stringContaining("a.md: Notion 400: body too long"),
        }),
      );
    });

    it("넷 이상이면 셋만 보이고 동기화 기록에 모두 남긴다", async () => {
      const failed = ["a", "b", "c", "d", "e"].map((name) => failure(`${name}.md`, "500"));
      mock.pull.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        conflicts: [],
        writtenPaths: [],
        failed,
        duration: 0,
      });
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.pull();

      expect(onNotice).toHaveBeenCalledWith(
        expect.stringContaining("c.md: 500 외 2개(명령 「동기화 기록」 에 모두)"),
        8000,
      );
      const [entry] = controller.syncLog();
      expect(entry).toMatchObject({ label: "Pull", failed });
      expect(entry!.summary).toContain("실패 5");
    });

    it("Sync 요약에 Pull · Push 의 실패를 함께 센다", async () => {
      mock.sync.mockResolvedValue({
        pull: { created: 0, updated: 0, deleted: 0, failed: [failure("a.md", "x")] },
        push: { created: 0, updated: 0, deleted: 0, moved: 0, failed: [failure("b.md", "y")] },
        conflicts: [conflictAt("c.md")],
        duration: 0,
      });
      const { hooks, onNotice, onStatusBar } = createHooks();
      await makeController(mock, hooks).sync();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Sync 완료 — Pull(+0 ~0 -0) Push(+0 ~0 -0) / 충돌 1 / 실패 2 (0.0s)",
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("error");
    });

    it("자동 동기화도 실패 · 경고를 버리지 않는다 — 요약은 알리지 않는다", async () => {
      mock.sync.mockResolvedValue({
        pull: {
          created: 0,
          updated: 0,
          deleted: 0,
          failed: [],
          mergedPaths: ["m.md"],
        },
        push: { created: 0, updated: 0, deleted: 0, moved: 0, failed: [failure("a.md", "409")] },
        conflicts: [],
        duration: 0,
      });
      const { hooks, onNotice, onState, onStatusBar } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.vaultSync();

      expect(onNotice).toHaveBeenCalledTimes(1);
      expect(onNotice).toHaveBeenCalledWith(
        expect.stringMatching(
          /^Im-Nobsidian: 자동 동기화 — 1개를 처리하지 못했습니다 — a\.md: 409\n.*m\.md/s,
        ),
        8000,
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("error");
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          syncState: "error",
          errorMessage: expect.stringContaining("a.md: 409"),
        }),
      );
      expect(controller.syncLog()[0]).toMatchObject({ label: "자동 동기화" });
    });

    it("범위 밖이라 받지 않은 페이지 · 미룬 원격 삭제는 알리지 않고 기록에 남긴다", async () => {
      mock.pull.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        conflicts: [],
        writtenPaths: [],
        failed: [],
        excluded: ["drafts/x.md"],
        remoteScan: {
          kind: "incremental",
          lastFullAt: null,
          nextFullAt: "2026-10-31T12:00:00Z",
          deletionsDeferred: true,
        },
        duration: 0,
      });
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.pull();

      expect(onNotice).not.toHaveBeenCalledWith(expect.anything(), 8000);
      const details = controller.syncLog()[0]!.details;
      expect(details).toEqual([
        expect.stringContaining("밖이라 받지 않음 — drafts/x.md"),
        expect.stringMatching(/^Notion 에서 지운 노트는 다음 전체 확인\(.+\)에 볼트에 반영됩니다/),
      ]);
    });

    it("옮기지 않은 Notion 이동 · Notion 에 그대로인 DB · 만든 DB 를 알린다", async () => {
      mock.push.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        moved: 2,
        createdDatabases: 1,
        databaseMoves: [
          { from: "A", to: "B", inNotion: false },
          { from: "C", to: "D", inNotion: true },
        ],
        failed: [],
        duration: 0,
      });
      mock.pull.mockResolvedValue({
        created: 0,
        updated: 0,
        deleted: 0,
        conflicts: [],
        writtenPaths: [],
        failed: [],
        moveSkipped: [{ path: "x.md", reason: "그 자리에 다른 노트" }],
        duration: 0,
      });
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.push();
      await controller.pull();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Push 완료 — 생성 0 / 수정 0 / 삭제 0 / 이동 2 / DB 생성 1 (0.0s)",
      );
      expect(onNotice).toHaveBeenCalledWith(
        expect.stringContaining("Notion 의 DB 는 볼트가 받지 않는 곳에 있어 그대로입니다: A → B"),
        8000,
      );
      expect(onNotice).toHaveBeenCalledWith(
        expect.stringContaining("x.md(그 자리에 다른 노트)"),
        8000,
      );
      const [pullEntry, pushEntry] = controller.syncLog();
      expect(pullEntry!.label).toBe("Pull");
      expect(pushEntry!.details).toContain("Notion 의 DB 도 옮겼습니다 — C → D");
    });

    it("기록은 최근 것이 앞이고 50개까지만 둔다", async () => {
      const controller = makeController(mock, createHooks().hooks);
      for (let index = 0; index < 52; index++) await controller.push();
      expect(controller.syncLog()).toHaveLength(50);
    });
  });

  describe("vaultSync", () => {
    it("알림 · 진행 표시 없이 돌고, 끝나면 패널의 목록을 새로고친다 — 올린 노트가 변경으로 남지 않는다", async () => {
      let pushed = false;
      mock.sync.mockImplementation(async () => {
        pushed = true;
        return {
          pull: { created: 0, updated: 0, deleted: 0, failed: [] },
          push: { created: 0, updated: 1, deleted: 0, failed: [] },
          conflicts: [],
          duration: 0,
        };
      });
      mock.statusLocal.mockImplementation(async () =>
        localStatus([], {
          lastSyncAt: pushed ? "2026-09-28T05:00:00Z" : null,
          localChanges: pushed ? [] : [{ path: "a.md", type: "modified" }],
        }),
      );
      const { hooks, onState, onNotice, onStatusBar } = createHooks();
      await makeController(mock, hooks).vaultSync();

      expect(mock.sync).toHaveBeenCalledTimes(1);
      expect(onStatusBar).toHaveBeenNthCalledWith(1, "syncing");
      expect(onStatusBar).toHaveBeenLastCalledWith("ready");
      // 도는 동안 패널을 「동기화 중」 으로 바꾸지 않는다 — 끝난 뒤 새로고침 한 번뿐이다
      expect(onState).toHaveBeenCalledTimes(1);
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          lastSyncAt: "2026-09-28T05:00:00Z",
          localChanges: [],
          syncState: "ready",
        }),
      );
      expect(onNotice).not.toHaveBeenCalled();
    });

    it("자동 동기화가 만든 충돌도 패널에 보인다", async () => {
      mock.sync.mockResolvedValue({
        pull: { created: 0, updated: 0, deleted: 0, failed: [] },
        push: { created: 0, updated: 0, deleted: 0, failed: [] },
        conflicts: [conflictAt("a.md")],
        duration: 0,
      });
      mock.statusLocal.mockResolvedValue(localStatus(["a.md"]));
      const { hooks, onState, onStatusBar } = createHooks();
      await makeController(mock, hooks).vaultSync();

      expect(onStatusBar).toHaveBeenLastCalledWith("conflict");
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          syncState: "conflict",
          conflictRecords: [conflictRecord("a.md")],
        }),
      );
    });

    it("실패하면 알림 없이 상태바를 오류로 두고 이유를 사이드바에 남긴다", async () => {
      mock.sync.mockRejectedValueOnce(new Error("Notion 502 bad gateway"));
      const { hooks, onState, onNotice, onStatusBar } = createHooks();
      await makeController(mock, hooks).vaultSync();

      expect(onStatusBar).toHaveBeenLastCalledWith("error");
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          syncState: "error",
          errorMessage: expect.stringContaining("Notion 502 bad gateway"),
        }),
      );
      expect(onNotice).not.toHaveBeenCalled();
    });

    it("진행 중에 온 호출은 겹치지 않고 끝난 뒤 한 번 돈다 — 여러 번 와도 한 번 (S-09)", async () => {
      let resolveSync: (() => void) | null = null;
      mock.sync.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSync = () =>
              resolve({
                pull: { created: 0, updated: 0, deleted: 0, failed: [] },
                push: { created: 0, updated: 0, deleted: 0, failed: [] },
                conflicts: [],
                duration: 0,
              });
          }),
      );
      const { hooks } = createHooks();
      const controller = makeController(mock, hooks);

      const first = controller.vaultSync();
      await controller.vaultSync(); // 진행 중 → 미룬다
      await controller.vaultSync();
      expect(mock.sync).toHaveBeenCalledTimes(1);

      resolveSync!();
      await first;
      await vi.waitFor(() => expect(controller.isSyncing()).toBe(false));

      // 그 사이의 편집을 버리지 않는다 — 예전에는 무시해 다음 이벤트 · 주기까지 올리지 않았다
      expect(mock.sync).toHaveBeenCalledTimes(2);
    });
  });

  describe("cancel", () => {
    it("신호를 abort 하고, 작업이 멈춘 뒤에 취소 상태를 방출한다 — 멈출 때까지 새 작업을 받지 않는다 (S-09)", async () => {
      let finish!: () => void;
      mock.push.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ created: 1, updated: 0, deleted: 0, failed: [], duration: 0 });
          }),
      );
      const { hooks, onNotice, onStatusBar, onState } = createHooks();
      const controller = makeController(mock, hooks);

      const pushing = controller.push();
      expect(controller.isSyncing()).toBe(true);
      const signal = mock.push.mock.calls[0]![0].signal as AbortSignal;

      controller.cancel();

      expect(signal.aborted).toBe(true);
      expect(onNotice).toHaveBeenLastCalledWith(
        "Im-Nobsidian: 취소하는 중 — 처리 중인 항목을 마친 뒤 멈춥니다",
      );
      // 처리 중인 항목은 끝까지 간다 — 예전에는 여기서 잠금을 풀어 새 작업과 겹쳤다
      expect(controller.isSyncing()).toBe(true);
      await controller.pull();
      expect(mock.pull).not.toHaveBeenCalled();

      finish();
      await pushing;

      expect(onNotice).toHaveBeenCalledWith("Im-Nobsidian: 동기화 취소됨");
      expect(onNotice).not.toHaveBeenCalledWith(expect.stringContaining("Push 완료"));
      expect(onStatusBar).toHaveBeenLastCalledWith("ready");
      expect(onState).toHaveBeenCalledWith(
        expect.objectContaining({ completionSummary: "동기화가 취소되었습니다" }),
      );
      expect(controller.isSyncing()).toBe(false);
    });

    it("진행 중이 아니면 아무 동작도 하지 않는다", () => {
      const { hooks, onNotice, onStatusBar, onState } = createHooks();
      makeController(mock, hooks).cancel();

      expect(onNotice).not.toHaveBeenCalled();
      expect(onStatusBar).not.toHaveBeenCalled();
      expect(onState).not.toHaveBeenCalled();
    });
  });

  describe("refreshStatus", () => {
    /** 취소할 때까지 끝나지 않는 원격 확인 — 취소하면 core 처럼 「취소됨」 으로 거절한다. */
    const statusUntilCancelled = () =>
      mock.status.mockImplementation(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(new Error("취소됨"))),
          ),
      );

    it("원격 확인은 취소할 수 있다 — 취소는 실패로 알리지 않는다 (B6)", async () => {
      statusUntilCancelled();
      const { hooks, onNotice, onState } = createHooks();
      const controller = makeController(mock, hooks);

      const refreshing = controller.refreshStatus(true);
      await vi.waitFor(() => expect(mock.status).toHaveBeenCalled());
      controller.cancel();
      await refreshing;

      expect(onNotice).toHaveBeenCalledWith("Im-Nobsidian: 상태 확인 취소됨");
      expect(onNotice).not.toHaveBeenCalledWith(expect.stringContaining("실패"));
      expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ syncState: "ready" }));
      expect(controller.isSyncing()).toBe(false);
    });

    it("상태 표시 커맨드도 취소하면 결과 없이 끝난다 (B6)", async () => {
      statusUntilCancelled();
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);

      const status = controller.getStatus();
      await vi.waitFor(() => expect(mock.status).toHaveBeenCalled());
      controller.cancel();

      await expect(status).resolves.toBeNull();
      expect(onNotice).toHaveBeenCalledWith("Im-Nobsidian: 상태 확인 취소됨");
    });

    it("원격까지 본 확인은 다음 Pull 이 옮기거나 이름을 바꿀 노트 · 받지 않을 새 페이지를 알린다", async () => {
      mock.status.mockResolvedValue({
        lastSyncAt: null,
        localChanges: [],
        folderMoves: [],
        remoteChanges: [],
        conflicts: [],
        conflictRecords: [],
        pendingOperations: 0,
        remoteMoves: [
          { from: "A/c.md", to: "B/c.md" },
          { from: "A/old.md", to: "A/new.md", renamed: true },
        ],
        remoteMoveSkipped: [{ path: "A/d.md", reason: "x" }],
        remoteExcluded: ["Private/a.md", "Private/b.md", "Private/c.md", "Private/d.md"],
      });
      const { hooks, onNotice } = createHooks();
      await makeController(mock, hooks).refreshStatus(true);

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 다음 Pull 이 볼트에 반영합니다 — Notion 에서 옮긴 노트 1 · Notion 에서 제목을 바꾼 노트 1 · 옮기지 못할 노트 1\n" +
          "Notion 의 새 페이지 4개는 동기화 범위(경로 패턴 · .im-nobsidian-ignore) 밖이라 받지 않습니다: Private/a.md, Private/b.md, Private/c.md …",
        8000,
      );
    });

    it("원격까지 본 확인에 옮길 것이 없으면 따로 알리지 않는다", async () => {
      mock.status.mockResolvedValue({
        lastSyncAt: null,
        localChanges: [],
        folderMoves: [],
        remoteChanges: [],
        conflicts: [],
        conflictRecords: [],
        pendingOperations: 0,
        remoteMoves: [],
        remoteExcluded: [],
      });
      const { hooks, onNotice } = createHooks();
      await makeController(mock, hooks).refreshStatus(true);

      expect(onNotice).not.toHaveBeenCalled();
    });

    it("fullCheck=true 면 원격까지 조회하고 remoteChanges 를 방출한다", async () => {
      mock.status.mockResolvedValue({
        lastSyncAt: "2026-05-29T00:00:00Z",
        localChanges: [{ path: "a.md" }],
        folderMoves: [{ from: "A", to: "B" }],
        remoteChanges: [{ path: "b.md" }],
        conflicts: [],
        conflictRecords: [],
        pendingOperations: 0,
      });
      const { hooks, onState } = createHooks();
      await makeController(mock, hooks).refreshStatus(true);

      expect(mock.status).toHaveBeenCalledTimes(1);
      expect(mock.statusLocal).not.toHaveBeenCalled();
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          lastSyncAt: "2026-05-29T00:00:00Z",
          folderMoves: [{ from: "A", to: "B" }],
          remoteChanges: [{ path: "b.md" }],
          syncState: "ready",
        }),
      );
    });

    it("새로고침은 마지막 전체 확인 시각을 싣는다 — 로컬만 볼 때도", async () => {
      mock.statusLocal.mockResolvedValue(
        localStatus([], { lastFullScanAt: "2026-09-28T01:05:00.000Z" }),
      );
      const { hooks, onState } = createHooks();
      await makeController(mock, hooks).refreshStatus(false);

      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ lastFullScanAt: "2026-09-28T01:05:00.000Z" }),
      );
    });

    it("fullCheck=false 면 로컬만 조회한다 — 옮긴 폴더도 싣는다", async () => {
      mock.statusLocal.mockResolvedValue({
        lastSyncAt: null,
        localChanges: [{ path: "B/x.md", type: "moved", movedFrom: "A/x.md" }],
        folderMoves: [{ from: "A", to: "B" }],
        conflicts: [],
        conflictRecords: [],
      });
      const { hooks, onState } = createHooks();
      await makeController(mock, hooks).refreshStatus(false);

      expect(mock.statusLocal).toHaveBeenCalledTimes(1);
      expect(mock.status).not.toHaveBeenCalled();
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ folderMoves: [{ from: "A", to: "B" }] }),
      );
      // 로컬 새로고침 패치엔 remoteChanges 키가 없다
      const lastPatch = onState.mock.calls.at(-1)![0] as Record<string, unknown>;
      expect("remoteChanges" in lastPatch).toBe(false);
    });

    it("conflictRecords 가 있으면 conflict 상태를 방출한다", async () => {
      mock.statusLocal.mockResolvedValue({
        lastSyncAt: null,
        localChanges: [],
        folderMoves: [],
        conflicts: [{ path: "c.md" }],
        conflictRecords: [{ id: "1" }],
      });
      const { hooks, onState } = createHooks();
      await makeController(mock, hooks).refreshStatus(false);

      expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ syncState: "conflict" }));
    });

    it("원격 조회가 실패하면 「동기화 중」 에 남지 않고 이유와 함께 오류로 둔다", async () => {
      mock.status.mockRejectedValueOnce(new Error("Notion 502 bad gateway"));
      const { hooks, onState, onNotice } = createHooks();
      await makeController(mock, hooks).refreshStatus(true);

      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ syncState: "error", errorMessage: "Notion 502 bad gateway" }),
      );
      expect(onNotice).toHaveBeenCalledWith(expect.stringContaining("Notion 502 bad gateway"));
    });

    it("조회 실패는 무시한다(best-effort)", async () => {
      mock.statusLocal.mockRejectedValue(new Error("db locked"));
      const { hooks } = createHooks();
      await expect(makeController(mock, hooks).refreshStatus(false)).resolves.toBeUndefined();
    });
  });

  describe("로컬 새로고침과 패널 단계", () => {
    it("목록을 읽지 못하면 까닭을 패널에 보인다 — 다음에 읽으면 걷는다 (D3)", async () => {
      mock.statusLocal.mockRejectedValueOnce(new Error("state db closed"));
      const { hooks, onState, onStatusBar } = createHooks();
      const controller = makeController(mock, hooks);

      await controller.refreshStatus(false);
      expect(onStatusBar).toHaveBeenLastCalledWith("error");
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          syncState: "error",
          errorMessage: "변경 목록을 읽지 못했습니다: state db closed",
        }),
      );

      await controller.refreshStatus(false);
      expect(onStatusBar).toHaveBeenLastCalledWith("ready");
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ syncState: "ready", errorMessage: null }),
      );
    });

    it("작업의 실패 이유는 목록을 다시 읽어도 남는다 — 목록 읽기 실패만 걷는다 (D3)", async () => {
      mock.push.mockRejectedValue(new Error("Notion 502"));
      const { hooks, onState } = createHooks();
      const controller = makeController(mock, hooks);

      await controller.push();
      await controller.refreshStatus(false);

      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ syncState: "error", errorMessage: "Notion 502" }),
      );
    });

    it("방금 끝난 작업 뒤에 목록을 읽지 못하면 알리고, 작업이 정한 단계는 그대로다 (D3)", async () => {
      mock.statusLocal.mockRejectedValue(new Error("vault read failed"));
      const { hooks, onNotice, onStatusBar } = createHooks();

      await makeController(mock, hooks).push();

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 변경 목록을 읽지 못했습니다: vault read failed",
        8000,
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("ready");
    });

    it.each([
      ["both", { push: null, pull: null }],
      ["push", { push: null, pull: expect.stringContaining("Pull 하지 않습니다") }],
      ["pull", { push: expect.stringContaining("Push 하지 않습니다"), pull: null }],
    ] as const)(
      "동기화 방향(%s)이 막는 동작을 목록과 함께 싣는다 (D2)",
      async (direction, blocked) => {
        const { hooks, onState } = createHooks();
        const controller = new SyncController(
          mock as unknown as SyncOrchestrator,
          hooks,
          direction,
        );

        await controller.refreshStatus(false);

        expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ blocked }));
      },
    );

    it("충돌로 표시된 노트를 싣는다 — 원격을 읽지 않아도 상태 DB 가 안다", async () => {
      mock.statusLocal.mockResolvedValue(localStatus(["배추.md"]));
      const { hooks, onState } = createHooks();
      await makeController(mock, hooks).refreshStatus(false);

      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          syncState: "conflict",
          conflictRecords: [conflictRecord("배추.md")],
        }),
      );
    });

    it("원격 확인도 충돌 목록은 상태 DB 의 충돌 기록이다", async () => {
      mock.status.mockResolvedValue(
        localStatus(["배추.md"], { conflicts: [conflictAt("배추.md")] }),
      );
      const { hooks, onState } = createHooks();
      await makeController(mock, hooks).refreshStatus(true);

      const patch = onState.mock.calls.at(-1)![0] as Record<string, unknown>;
      expect(patch).toMatchObject({
        syncState: "conflict",
        conflictRecords: [conflictRecord("배추.md")],
      });
      expect("conflicts" in patch).toBe(false);
    });

    it("상태바도 패널과 같은 단계다 — 다시 불러온 뒤 충돌이 남았으면 「Ready」 가 아니다", async () => {
      mock.statusLocal.mockResolvedValue(localStatus(["배추.md"]));
      mock.status.mockResolvedValue(localStatus([]));
      const { hooks, onStatusBar } = createHooks();
      const controller = makeController(mock, hooks);

      await controller.refreshStatus(false);
      expect(onStatusBar).toHaveBeenLastCalledWith("conflict");

      await controller.refreshStatus(true);
      expect(onStatusBar).toHaveBeenLastCalledWith("ready");
    });

    it("도는 작업 중에는 목록만 바꾼다 — 볼트 이벤트가 불러도 진행 · 단계를 덮지 않는다", async () => {
      let finish!: () => void;
      mock.pull.mockImplementation(
        ({ onProgress }: { onProgress: (c: number, t: number, i: { path: string }) => void }) =>
          new Promise((resolve) => {
            onProgress(1, 3, { path: "감자.md" });
            finish = () =>
              resolve({
                created: 0,
                updated: 3,
                deleted: 0,
                conflicts: [],
                writtenPaths: [],
                failed: [],
                duration: 0,
              });
          }),
      );
      mock.statusLocal.mockResolvedValue(
        localStatus([], { localChanges: [{ path: "사과.md", type: "modified" }] }),
      );
      const { hooks, onState, onStatusBar } = createHooks();
      const controller = makeController(mock, hooks);

      const pulling = controller.pull();
      // pull 이 쓴 노트의 볼트 이벤트 · 도는 중에 연 패널이 부르는 새로고침
      await controller.refreshStatus(false);

      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          localChanges: [{ path: "사과.md", type: "modified" }],
          syncState: "syncing",
          operationType: "pull",
          progress: { current: 1, total: 3, currentPath: "감자.md" },
        }),
      );
      expect(onStatusBar.mock.calls).toEqual([["syncing"]]);

      finish();
      await pulling;
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ syncState: "ready", operationType: null, progress: null }),
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("ready");
    });

    it("올리기만 한 뒤에도 충돌이 남았으면 패널 · 상태바가 충돌이다", async () => {
      mock.statusLocal.mockResolvedValue(localStatus(["배추.md"]));
      const { hooks, onState, onStatusBar } = createHooks();
      await makeController(mock, hooks).push();

      expect(onStatusBar).toHaveBeenLastCalledWith("conflict");
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          syncState: "conflict",
          conflictRecords: [conflictRecord("배추.md")],
        }),
      );
    });

    it("되돌린 뒤에는 단계를 새로 정한다 — 지난 실패는 풀린다", async () => {
      mock.push.mockRejectedValueOnce(new Error("Notion 502 bad gateway"));
      const { hooks, onState, onStatusBar } = createHooks();
      const controller = makeController(mock, hooks);

      await controller.push();
      await controller.discard("노트.md");

      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ syncState: "ready", errorMessage: null }),
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("ready");
    });

    it("지난 작업의 실패 이유를 지우지 않는다 — 다음 작업이 끝나야 풀린다", async () => {
      mock.push.mockRejectedValueOnce(new Error("Notion 502 bad gateway"));
      const { hooks, onState, onStatusBar } = createHooks();
      const controller = makeController(mock, hooks);

      await controller.push();
      await controller.refreshStatus(false);

      expect(mock.statusLocal).toHaveBeenCalledTimes(1);
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ syncState: "error", errorMessage: "Notion 502 bad gateway" }),
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("error");

      await controller.push();
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ syncState: "ready", errorMessage: null }),
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("ready");
    });
  });

  describe("충돌 해결 (N-06)", () => {
    it("충돌로 표시된 노트만 읽고 pull 을 돌리지 않는다 — 고른 것을 오케스트레이터로 풀어 Notion 에 올린다", async () => {
      const a = conflictAt("a.md");
      const b = conflictAt("b.md");
      mock.listConflicts.mockResolvedValue([a, b]);
      const choose = vi.fn(async (conflict: Conflict) =>
        conflict === a ? ("local" as const) : ("merge" as const),
      );
      const { hooks, onStatusBar } = createHooks();

      await makeController(mock, hooks).resolveConflicts(choose);

      expect(mock.pull).not.toHaveBeenCalled();
      expect(mock.sync).not.toHaveBeenCalled();
      expect(choose).toHaveBeenCalledTimes(2);
      expect(mock.resolveConflict.mock.calls).toEqual([
        [a, "local"],
        [b, "merge"],
      ]);
      expect(onStatusBar).toHaveBeenLastCalledWith("ready");
    });

    it("「남은 충돌도 같은 것으로」 — 그 선택을 쓸 수 있는 충돌은 묻지 않고, 쓸 수 없는 충돌만 묻는다", async () => {
      const a = conflictAt("a.md");
      const deleted = conflictAt("지움.md", "deleted");
      const c = conflictAt("c.md");
      mock.listConflicts.mockResolvedValue([a, deleted, c]);
      const choose = vi.fn(async (conflict: Conflict, _signal: AbortSignal, remaining: number) =>
        conflict === a
          ? { choice: "merge" as const, forRest: true }
          : remaining >= 0
            ? ("remote" as const)
            : null,
      );
      const { hooks } = createHooks();

      await makeController(mock, hooks).resolveConflicts(choose);

      // Notion 에서 지운 노트는 병합할 수 없다 — 그것만 물었다
      expect(choose.mock.calls.map(([conflict, , remaining]) => [conflict, remaining])).toEqual([
        [a, 2],
        [deleted, 1],
      ]);
      expect(mock.resolveConflict.mock.calls).toEqual([
        [a, "merge"],
        [deleted, "remote"],
        [c, "merge"],
      ]);
    });

    it("남은 것에 쓰지 않으면 하나씩 묻고, 고르지 않고 닫은 충돌은 남긴다", async () => {
      const a = conflictAt("a.md");
      const b = conflictAt("b.md");
      mock.listConflicts.mockResolvedValue([a, b]);
      const choose = vi.fn(async (conflict: Conflict) =>
        conflict === a ? { choice: "local" as const, forRest: false } : null,
      );
      const { hooks } = createHooks();

      await makeController(mock, hooks).resolveConflicts(choose);

      expect(choose).toHaveBeenCalledTimes(2);
      expect(mock.resolveConflict.mock.calls).toEqual([[a, "local"]]);
    });

    it("양쪽이 이미 같은 충돌은 묻지 않고 표시만 푼다", async () => {
      const same = conflictAt("same.md");
      const real = conflictAt("real.md");
      mock.listConflicts.mockResolvedValue([same, real]);
      mock.clearStaleConflicts.mockReturnValue(["same.md"]);
      const choose = vi.fn(async () => "remote" as const);
      const { hooks, onNotice } = createHooks();

      await makeController(mock, hooks).resolveConflicts(choose);

      expect(choose).toHaveBeenCalledTimes(1);
      expect(choose).toHaveBeenCalledWith(real, expect.any(AbortSignal), 0);
      expect(onNotice).toHaveBeenLastCalledWith(
        "Im-Nobsidian: 충돌 해결 — 해결 1건 · 남음 0건 · 양쪽이 이미 같아 표시만 푼 1건",
      );
    });

    it("고르지 않고 창을 닫으면 그 충돌은 남기고 다음 충돌을 묻는다", async () => {
      const a = conflictAt("a.md");
      const b = conflictAt("b.md");
      mock.listConflicts.mockResolvedValue([a, b]);
      const choose = vi.fn(async (conflict: Conflict) => (conflict === a ? null : "local"));
      mock.statusLocal.mockResolvedValue(localStatus(["a.md"]));
      const { hooks, onNotice, onStatusBar, onState } = createHooks();

      await makeController(mock, hooks).resolveConflicts(choose);

      expect(mock.resolveConflict.mock.calls).toEqual([[b, "local"]]);
      expect(onNotice).toHaveBeenLastCalledWith("Im-Nobsidian: 충돌 해결 — 해결 1건 · 남음 1건");
      expect(onStatusBar).toHaveBeenLastCalledWith("conflict");
      // 창을 닫은 뒤에도 남은 충돌이 패널에 있다 — 예전에는 로컬 새로고침이 목록을 비웠다
      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          syncState: "conflict",
          conflictRecords: [conflictRecord("a.md")],
        }),
      );
    });

    it("Notion 에 올리지 못한 충돌은 이유를 알리고 남긴다 — 다음 충돌은 계속 묻는다", async () => {
      const a = conflictAt("a.md");
      const b = conflictAt("b.md");
      mock.listConflicts.mockResolvedValue([a, b]);
      mock.resolveConflict.mockRejectedValueOnce(new Error("bad gateway"));
      mock.statusLocal.mockResolvedValue(localStatus(["a.md"]));
      const { hooks, onNotice, onStatusBar } = createHooks();

      await makeController(mock, hooks).resolveConflicts(async () => "local");

      expect(mock.resolveConflict).toHaveBeenCalledTimes(2);
      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 충돌을 해결하지 못함 (a.md) — bad gateway. 충돌로 남겨 두었습니다.",
        8000,
      );
      expect(onNotice).toHaveBeenLastCalledWith(
        "Im-Nobsidian: 충돌 해결 — 해결 1건 · 남음 0건 · 실패 1건",
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("conflict");
    });

    it("Notion 에서 지운 노트는 고른 일을 그 말로 알린다 (D)", async () => {
      mock.listConflicts.mockResolvedValue([conflictAt("gone.md", "deleted")]);
      const { hooks, onNotice } = createHooks();

      await makeController(mock, hooks).resolveConflicts(async () => "remote");

      expect(onNotice).toHaveBeenCalledWith("Im-Nobsidian: gone.md → 삭제 따르기");
    });

    it("Notion 에서 지운 노트를 다시 만들지 못하면 오류가 말하는 대로 알린다 — 충돌로 남긴다고 하지 않는다 (D)", async () => {
      mock.listConflicts.mockResolvedValue([conflictAt("gone.md", "deleted")]);
      mock.resolveConflict.mockRejectedValueOnce(
        new Error(
          "Notion 에 다시 만들지 못함 — 파일은 그대로이고 다음 push 가 다시 만든다 (gone.md): bad gateway",
        ),
      );
      const { hooks, onNotice } = createHooks();

      await makeController(mock, hooks).resolveConflicts(async () => "local");

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: Notion 에 다시 만들지 못함 — 파일은 그대로이고 다음 push 가 다시 만든다 (gone.md): bad gateway",
        8000,
      );
      expect(onNotice).not.toHaveBeenCalledWith(
        expect.stringContaining("충돌로 남겨 두었습니다"),
        expect.anything(),
      );
    });

    it("자동 병합이 겹치는 줄을 남기면 그 파일에서 고치라고 알리고 남긴다", async () => {
      mock.listConflicts.mockResolvedValue([conflictAt("a.md")]);
      mock.resolveConflict.mockResolvedValue({
        path: "a.md",
        choice: "merge",
        success: false,
        mergeHadConflicts: true,
      });
      mock.statusLocal.mockResolvedValue(localStatus(["a.md"]));
      const { hooks, onNotice, onStatusBar } = createHooks();

      await makeController(mock, hooks).resolveConflicts(async () => "merge");

      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 자동 병합이 겹치는 줄을 남겼습니다 — a.md 에서 충돌 표시(<<<<<<<)를 고친 뒤 다시 해결하세요.",
        8000,
      );
      expect(onStatusBar).toHaveBeenLastCalledWith("conflict");
    });

    it("모두 풀면 패널도 충돌에서 준비됨으로 돌아간다", async () => {
      mock.statusLocal.mockResolvedValueOnce(localStatus(["a.md"]));
      mock.listConflicts.mockResolvedValue([conflictAt("a.md")]);
      const { hooks, onState } = createHooks();
      const controller = makeController(mock, hooks);
      await controller.refreshStatus(false);
      expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ syncState: "conflict" }));

      await controller.resolveConflicts(async () => "local");

      expect(onState).toHaveBeenLastCalledWith(
        expect.objectContaining({ syncState: "ready", conflictRecords: [] }),
      );
    });

    it("푼 뒤 로컬 새로고침이 실패하면 남은 충돌 수로 상태바를 둔다", async () => {
      mock.listConflicts.mockResolvedValue([conflictAt("a.md")]);
      mock.statusLocal.mockRejectedValue(new Error("vault read failed"));
      const { hooks, onStatusBar } = createHooks();

      await makeController(mock, hooks).resolveConflicts(async () => null);

      expect(onStatusBar).toHaveBeenLastCalledWith("conflict");
    });

    it("해결한 충돌은 고른 것을 화면 말로 알린다 — 내부 코드값을 보이지 않는다", async () => {
      mock.listConflicts.mockResolvedValue([conflictAt("a.md")]);
      const { hooks, onNotice } = createHooks();

      await makeController(mock, hooks).resolveConflicts(async () => "duplicate");

      expect(onNotice).toHaveBeenCalledWith("Im-Nobsidian: a.md → 복제");
    });

    it("충돌 목록을 읽지 못하면 이유를 알리고 아무것도 풀지 않는다", async () => {
      mock.listConflicts.mockRejectedValue(new Error("충돌 노트의 원격을 읽지 못함 (a.md): 502"));
      const choose = vi.fn();
      const { hooks, onNotice } = createHooks();

      await makeController(mock, hooks).resolveConflicts(choose);

      expect(choose).not.toHaveBeenCalled();
      expect(onNotice).toHaveBeenCalledWith(
        "Im-Nobsidian: 충돌 목록을 읽지 못함 — 충돌 노트의 원격을 읽지 못함 (a.md): 502",
        8000,
      );
    });

    it("충돌이 없으면 그렇다고 알린다", async () => {
      const { hooks, onNotice, onStatusBar } = createHooks();

      await makeController(mock, hooks).resolveConflicts(vi.fn());

      expect(onNotice).toHaveBeenCalledWith("Im-Nobsidian: 충돌이 없습니다.");
      expect(onStatusBar).toHaveBeenLastCalledWith("ready");
    });

    it("동기화 중에는 풀지 않는다", async () => {
      let finish: (() => void) | null = null;
      mock.sync.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({
                pull: { created: 0, updated: 0, deleted: 0, failed: [] },
                push: { created: 0, updated: 0, deleted: 0, failed: [] },
                conflicts: [],
                duration: 0,
              });
          }),
      );
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);

      const syncing = controller.vaultSync();
      await controller.resolveConflicts(vi.fn());
      finish!();
      await syncing;

      expect(mock.listConflicts).not.toHaveBeenCalled();
      expect(onNotice).toHaveBeenCalledWith(
        `Im-Nobsidian: ${new SyncBusyError("sync", "resolve").message}`,
      );
    });

    it("푸는 동안에는 자동 동기화가 끼어들지 않는다 — 병합 결과를 쓴 파일이 부른 동기화는 푼 뒤에 돈다", async () => {
      mock.listConflicts.mockResolvedValue([conflictAt("a.md")]);
      const { hooks } = createHooks();
      const controller = makeController(mock, hooks);

      await controller.resolveConflicts(async () => {
        await controller.vaultSync();
        expect(mock.sync).not.toHaveBeenCalled();
        return "merge";
      });

      expect(mock.resolveConflict).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(mock.sync).toHaveBeenCalledTimes(1));
      expect(mock.resolveConflict.mock.invocationCallOrder[0]!).toBeLessThan(
        mock.sync.mock.invocationCallOrder[0]!,
      );
    });
  });

  describe("작업은 한 번에 하나 (S-09)", () => {
    /** 다음 호출을 멈춘다 — 작업이 «도는 중» 인 때를 만든다. */
    function hold(fn: ReturnType<typeof vi.fn>, value: unknown): () => void {
      let release!: () => void;
      fn.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve(value))));
      return () => release();
    }

    const PULL_RESULT = {
      created: 0,
      updated: 0,
      deleted: 0,
      conflicts: [],
      writtenPaths: [],
      failed: [],
      duration: 0,
    };
    const SYNC_RESULT = {
      pull: { created: 0, updated: 0, deleted: 0, failed: [] },
      push: { created: 0, updated: 0, deleted: 0, failed: [] },
      conflicts: [],
      duration: 0,
    };

    it("Pull 이 도는 동안 Push · Sync · 충돌 해결 · 원격 확인을 부르지 않고 무엇이 돌아 거절했는지 알린다", async () => {
      const release = hold(mock.pull, PULL_RESULT);
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);

      const pulling = controller.pull();
      await controller.push();
      await controller.sync();
      await controller.resolveConflicts(vi.fn());
      await controller.refreshStatus(true);

      expect(mock.push).not.toHaveBeenCalled();
      expect(mock.sync).not.toHaveBeenCalled();
      expect(mock.listConflicts).not.toHaveBeenCalled();
      expect(mock.status).not.toHaveBeenCalled();
      for (const requested of ["push", "sync", "resolve", "status"] as const) {
        expect(onNotice).toHaveBeenCalledWith(
          `Im-Nobsidian: ${new SyncBusyError("pull", requested).message}`,
        );
      }
      // 원격 확인을 거절해도 로컬 상태는 새로고친다
      expect(mock.statusLocal).toHaveBeenCalled();

      release();
      await pulling;
      await controller.push();
      expect(mock.push).toHaveBeenCalledTimes(1);
    });

    it("줄 비교는 보기만 하므로 Pull 이 도는 동안에도 두 글을 내준다 — 거절하지 않는다", async () => {
      const release = hold(mock.pull, PULL_RESULT);
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);
      const local = {
        path: "a.md",
        type: "modified",
        currentHash: "h2",
        previousHash: "h1",
      } as const;
      const remote = { pageId: "p1", type: "modified", path: "b.md", lastEdited: "t2" } as const;
      const localDiff = { path: "a.md", type: "modified", before: "옛\n", after: "새\n" };
      const remoteDiff = { path: "b.md", type: "modified", before: "옛\n", after: "Notion\n" };
      mock.localChangeDiff.mockResolvedValue(localDiff);
      mock.remoteChangeDiff.mockResolvedValue(remoteDiff);

      const pulling = controller.pull();
      onNotice.mockClear();
      await expect(controller.localChangeDiff(local)).resolves.toBe(localDiff);
      await expect(controller.remoteChangeDiff(remote)).resolves.toBe(remoteDiff);

      expect(mock.localChangeDiff).toHaveBeenCalledWith(local);
      expect(mock.remoteChangeDiff).toHaveBeenCalledWith(remote);
      expect(onNotice).not.toHaveBeenCalled();
      release();
      await pulling;
    });

    it("줄 비교를 못 하면 이유를 담은 거절을 그대로 돌려준다 — 창이 그 이유를 보인다", async () => {
      const { hooks, onState } = createHooks();
      mock.localChangeDiff.mockRejectedValue(
        new Error("지난 동기화 사본이 없어 비교할 수 없습니다 — a.md"),
      );

      await expect(
        makeController(mock, hooks).localChangeDiff({
          path: "a.md",
          type: "modified",
          currentHash: "h2",
          previousHash: "h1",
        }),
      ).rejects.toThrow("지난 동기화 사본이 없어 비교할 수 없습니다 — a.md");
      // 보기만 하는 것이라 사이드바를 「오류」 로 바꾸지 않는다
      expect(onState).not.toHaveBeenCalled();
    });

    it("자동 주기 sync 는 도는 작업이 있으면 알리지 않고 건너뛴다", async () => {
      const release = hold(mock.sync, SYNC_RESULT);
      const { hooks, onNotice } = createHooks();
      const controller = makeController(mock, hooks);

      const running = controller.vaultSync();
      onNotice.mockClear();
      await controller.autoSync();

      expect(mock.sync).toHaveBeenCalledTimes(1);
      expect(onNotice).not.toHaveBeenCalled();

      release();
      await running;
      await controller.autoSync();
      expect(mock.sync).toHaveBeenCalledTimes(2);
    });

    it("수동 Pull 중에 온 볼트 이벤트 sync 는 끝난 뒤 한 번 돈다 — 겹치지 않는다", async () => {
      const release = hold(mock.pull, PULL_RESULT);
      const { hooks } = createHooks();
      const controller = makeController(mock, hooks);

      const pulling = controller.pull();
      await controller.vaultSync();
      await controller.vaultSync();
      expect(mock.sync).not.toHaveBeenCalled();

      release();
      await pulling;
      await vi.waitFor(() => expect(mock.sync).toHaveBeenCalledTimes(1));
      expect(mock.pull.mock.invocationCallOrder[0]!).toBeLessThan(
        mock.sync.mock.invocationCallOrder[0]!,
      );
    });

    it("상태 표시 커맨드는 도는 작업이 있으면 무엇이 도는지 싣고 거절한다", async () => {
      const release = hold(mock.sync, SYNC_RESULT);
      const { hooks } = createHooks();
      const controller = makeController(mock, hooks);

      const running = controller.vaultSync();
      await expect(controller.getStatus()).rejects.toMatchObject({
        running: "sync",
        requested: "status",
      });
      expect(mock.status).not.toHaveBeenCalled();

      release();
      await running;
      await expect(controller.getStatus()).resolves.toMatchObject({ remoteChanges: [] });
      // 상태 확인도 줄에 선다 — 도는 동안 온 볼트 이벤트 sync 는 끝난 뒤에 돈다
      expect(controller.isSyncing()).toBe(false);
    });

    it("shutdown 은 도는 작업을 취소하고 끝나기를 기다린다 — 그 뒤로는 미룬 sync 도 새 작업도 돌리지 않는다", async () => {
      const release = hold(mock.pull, PULL_RESULT);
      const { hooks } = createHooks();
      const controller = makeController(mock, hooks);

      const pulling = controller.pull();
      const signal = mock.pull.mock.calls[0]![0].signal as AbortSignal;
      await controller.vaultSync(); // 미룬다

      let stopped = false;
      const stopping = controller.shutdown().then(() => (stopped = true));
      await Promise.resolve();
      expect(signal.aborted).toBe(true);
      expect(stopped).toBe(false);

      release();
      await Promise.all([pulling, stopping]);
      expect(stopped).toBe(true);

      await controller.push();
      await controller.vaultSync();
      await controller.autoSync();
      await expect(controller.getStatus()).rejects.toThrow("다시 불러오는 중");
      expect(mock.sync).not.toHaveBeenCalled();
      expect(mock.push).not.toHaveBeenCalled();
      expect(controller.isSyncing()).toBe(false);
    });

    it("shutdown 은 묻던 충돌 창을 닫게 하고 남은 충돌은 묻지 않는다", async () => {
      const a = conflictAt("a.md");
      const b = conflictAt("b.md");
      mock.listConflicts.mockResolvedValue([a, b]);
      const { hooks } = createHooks();
      const controller = makeController(mock, hooks);
      let asked!: () => void;
      const askedFirst = new Promise<void>((resolve) => (asked = resolve));
      // 창은 신호가 취소되면 닫힌다 — 고르지 않고 닫은 것과 같다(null)
      const choose = vi.fn(
        (_conflict: Conflict, signal: AbortSignal) =>
          new Promise<ResolutionChoice | null>((resolve) => {
            signal.addEventListener("abort", () => resolve(null));
            asked();
          }),
      );

      const resolving = controller.resolveConflicts(choose);
      await askedFirst;
      await controller.shutdown();
      await resolving;

      expect(choose).toHaveBeenCalledTimes(1);
      expect(mock.resolveConflict).not.toHaveBeenCalled();
    });
  });

  describe("볼트 이름 변경 · 삭제 (S-11)", () => {
    it("노트 · 폴더의 이름 변경을 옛 경로와 함께 적고 동기화를 알린다", () => {
      const controller = makeController(mock, createHooks().hooks);

      expect(controller.onVaultRename("a/old.md", "b/new.md", false)).toBe(true);
      expect(controller.onVaultRename("Projects", "Work", true)).toBe(true);

      expect(mock.recordLocalRename).toHaveBeenNthCalledWith(1, "a/old.md", "b/new.md", "file");
      expect(mock.recordLocalRename).toHaveBeenNthCalledWith(2, "Projects", "Work", "folder");
    });

    it("노트를 노트가 아닌 파일로 바꾸면 지운 것과 같다 — 첨부는 동기화하지 않는다", () => {
      const controller = makeController(mock, createHooks().hooks);

      expect(controller.onVaultRename("a/note.md", "a/note.txt", false)).toBe(true);
      expect(controller.onVaultRename("img/a.png", "img/b.png", false)).toBe(false);

      expect(mock.recordLocalDelete).toHaveBeenCalledWith("a/note.md");
      expect(mock.recordLocalRename).not.toHaveBeenCalled();
    });

    it("기록하지 못해도 던지지 않고 이유를 남긴다 — 동기화는 내용으로 짝을 찾는다", () => {
      const warn = vi.fn();
      const previous = getLogger();
      setLogger({ warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() });
      mock.recordLocalRename.mockImplementation(() => {
        throw new Error("database is locked");
      });
      mock.recordLocalDelete.mockImplementation(() => {
        throw new Error("database is locked");
      });
      const controller = makeController(mock, createHooks().hooks);

      expect(controller.onVaultRename("a.md", "b.md", false)).toBe(true);
      expect(() => controller.recordDelete("b.md")).not.toThrow();

      setLogger(previous);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[0]![0]).toContain("database is locked");
    });
  });
});

describe("미리 보기 · 빠짐없이 받았는지 (P8)", () => {
  it("미리 보기는 dry-run Sync 를 부르고 진행으로 온 할 일과 결과를 넘긴다 — 기록에 남기지 않는다", async () => {
    const mock = createMockOrchestrator();
    mock.sync.mockImplementation(
      async (options: { onProgress: (c: number, t: number, item: object) => void }) => {
        options.onProgress(1, 2, { path: "a.md", operation: "create", direction: "pull" });
        options.onProgress(2, 2, { path: "b.md", operation: "update", direction: "push" });
        return {
          pull: { created: 1, updated: 0, deleted: 0, failed: [] },
          push: { created: 0, updated: 1, deleted: 0, moved: 0, failed: [] },
          conflicts: [],
          duration: 0,
        };
      },
    );
    const { hooks } = createHooks();
    const controller = makeController(mock, hooks);
    const show = vi.fn();

    await controller.preview(show);

    expect(mock.sync).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }));
    expect(show.mock.calls[0]![0].items.map((item: { path: string }) => item.path)).toEqual([
      "a.md",
      "b.md",
    ]);
    expect(controller.syncLog()).toEqual([]);
  });

  it("미리 보지 못하면 까닭을 알리고 창을 열지 않는다", async () => {
    const mock = createMockOrchestrator();
    mock.sync.mockRejectedValue(new Error("Notion 401"));
    const { hooks, onNotice } = createHooks();
    const show = vi.fn();

    await makeController(mock, hooks).preview(show);

    expect(show).not.toHaveBeenCalled();
    expect(onNotice.mock.calls.map(([text]) => text)).toContain(
      "Im-Nobsidian: 미리 보지 못함 — Notion 401",
    );
  });

  it("빠짐없이 받았는지 확인한 결과를 넘긴다 — 확인하지 못하면 「없다」 가 아니라 실패로 알린다", async () => {
    const mock = createMockOrchestrator() as MockOrchestrator & {
      verifyCompleteness: ReturnType<typeof vi.fn>;
    };
    const report = { complete: true };
    mock.verifyCompleteness = vi
      .fn()
      .mockResolvedValueOnce(report)
      .mockRejectedValueOnce(new Error("Notion 429"));
    const { hooks, onNotice } = createHooks();
    const controller = makeController(mock, hooks);
    const show = vi.fn();

    await controller.verify(show);
    await controller.verify(show);

    expect(show.mock.calls).toEqual([[report]]);
    expect(onNotice.mock.calls.map(([text]) => text)).toContain(
      "Im-Nobsidian: 확인하지 못함 — Notion 429",
    );
  });
});
