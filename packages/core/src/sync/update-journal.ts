import type { IStateDB } from "../state/state-db-interface.js";
import type { SyncRecord } from "../types/sync.js";
import { RemoteBodyChangedError } from "./body-guard.js";
import type { RemotePageStamp } from "./remote-observation.js";
import {
  isNotionAccessDenied,
  isNotionBadRequest,
  isNotionObjectNotFound,
  isNotionValidationError,
} from "../notion/client.js";

/**
 * 끊긴 쓰기로 볼 수 있는 원격 수정 시각의 폭 — 기록을 적은 뒤 이만큼 지나 고친 원격은 이 도구가 쓰다 만 것이 아니다(재시도 ·
 * 분 단위 자름 · 시계 차를 넉넉히 덮는다). 같은 토큰을 쓰는 다른 볼트도 같은 봇이라 편집자로는 가를 수 없다(P29 실측).
 */
const OWN_WRITE_WINDOW_MS = 5 * 60_000;

/** Notion 이 받지 않고 거절했다 — 아무것도 쓰지 않았다. */
function refusedOutright(error: unknown): boolean {
  return (
    isNotionValidationError(error) ||
    isNotionBadRequest(error) ||
    isNotionObjectNotFound(error) ||
    isNotionAccessDenied(error) ||
    error instanceof RemoteBodyChangedError
  );
}

/**
 * 갱신 WAL (P7) — 노트를 Notion 에 다시 쓰는 동안 끊겼는지 다음 실행이 알게 한다.
 *
 * 갱신은 본문 쓰기 → 코드 자리표시 채우기 · 첨부 → 속성 → 상태 DB 순이다. 본문을 쓴 뒤 응답을 잃거나 프로세스가
 * 죽으면 원격에는 이 도구가 쓴 글이 있는데 상태 DB 는 지난번 그대로다. 지난번 편집자가 사람이면 수정 시각 · 편집자로
 * 가를 수 없어(봇 규칙은 «지난번에도 이 봇» 일 때만) 다음 push 는 pull 을 먼저 하라 했고, 그 pull 은 이 도구가 쓴
 * 글을 로컬 편집과 부딪는 충돌로 올렸다(ADR-029 의 알려진 한계).
 *
 * 본문을 보내기 전에 보내는 노트의 해시를 적고, 상태 DB 에 적으면 마친다. 다음 실행은 끊긴 기록이 있고 · 노트가
 * 그때 보내던 글 그대로이며 · 원격을 마지막으로 고친 것이 이 봇이면 원격을 «이 도구가 쓰다 만 것» 으로 본다 —
 * push 는 마저 올리고, pull 은 받을 것이 없다고 본다. 그 뒤 사람이 고쳤으면 마지막 편집자가 사람이라 예전 규칙대로
 * 가른다.
 */
export class UpdateJournal {
  constructor(private readonly stateDb: IStateDB) {}

  /**
   * 보내기 전에 적는다. 같은 노트의 끊긴 기록은 마친 것으로 돌린다 — 이번에 보내는 글이 그것을 대신한다.
   * @param sentHash 보내는 노트 글의 해시(`computeHash(content)`).
   */
  begin(recordId: string, sentHash: string): void {
    this.finish(recordId);
    this.stateDb.recordPendingOperation({
      syncStateId: recordId,
      operation: "update",
      direction: "push",
      // 적은 시각은 이 프로세스의 시계로 — 원격 수정 시각과 견준다(SQLite 의 created_at 은 초 단위 UTC 글자다).
      payload: JSON.stringify({ hash: sentHash, at: new Date().toISOString() }),
    });
  }

  /**
   * 적고 보낸다 — Notion 이 거절한 쓰기(400 · 404 · 403)는 아무것도 쓰지 않았으므로 기록을 마친다. 남겨 두면 다음 실행이 그 뒤의
   * 봇 편집(같은 토큰의 다른 볼트)을 «이 도구가 쓰다 만 것» 으로 보고 덮어썼다(P29 실측: 다른 볼트가 더한 줄이 사라짐).
   * 응답을 잃은 실패(시간 초과 · 5xx · 연결)는 썼을 수도 있어 기록을 둔다.
   */
  async run<T>(recordId: string, sentHash: string, send: () => Promise<T>): Promise<T> {
    this.begin(recordId, sentHash);
    try {
      return await send();
    } catch (error) {
      if (refusedOutright(error)) this.finish(recordId);
      throw error;
    }
  }

  /** 상태 DB 에 적었다 — 끊긴 기록을 마친다. */
  finish(recordId: string): void {
    for (const op of this.stateDb.getIncompletePendingOperations()) {
      if (op.syncStateId === recordId && op.operation === "update") {
        this.stateDb.markPendingCompleted(op.id);
      }
    }
  }

  /**
   * 원격이 이 노트를 쓰다 끊긴 그대로인가.
   * @param localHash 지금 노트 글의 해시 — 그때 보내던 글과 같아야 한다. 그 뒤 고쳤으면 끊긴 쓰기로 보지 않는다.
   * @param botUserId 이 토큰의 봇 id. 모르면 가를 수 없어 아니다.
   */
  wroteRemote(
    record: SyncRecord,
    remote: RemotePageStamp,
    localHash: string,
    botUserId: string | null,
  ): boolean {
    if (botUserId === null || remote.last_edited_by?.id !== botUserId) return false;
    const op = this.stateDb.getIncompleteOpByState(record.id, "update");
    if (!op?.payload) return false;
    try {
      const sent = JSON.parse(op.payload) as { hash?: unknown; at?: unknown };
      if (sent.hash !== localHash) return false;
      // 기록을 적고 한참 뒤에 고친 원격 — 이 도구가 쓰다 만 것이 아니다. `at` 이 없는 예전 기록은 예전 규칙대로.
      const startedAt = typeof sent.at === "string" ? Date.parse(sent.at) : Number.NaN;
      const editedAt = Date.parse(remote.last_edited_time);
      return !(editedAt > startedAt + OWN_WRITE_WINDOW_MS);
    } catch {
      return false;
    }
  }
}
