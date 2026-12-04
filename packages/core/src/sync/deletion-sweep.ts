/**
 * 원격 삭제를 찾는다 — 휴지통 검색으로 한 번에(ADR-058), 그리고 하나씩 묻는 차례로 보정한다.
 *
 * 2026-10-28 에는 search 의 `in_trash` 거르개가 400 이라 페이지마다 물을 수밖에 없었다(ADR-044). 2026-12-04 실측으로
 * 이제 200 이고, 요청 한 번에 휴지통 페이지를 최신순으로 돌려준다(지운 페이지의 하위 포함). 그래서 pull 마다 지난 검색
 * 뒤에 휴지통에 들어간 것을 받아 추적 중인 것과 겹치는 것만 페이지 조회로 확인한다.
 *
 * 검색만 믿지 않는다 — 색인이 늦을 수 있고, 휴지통을 비워 영구 삭제한 페이지는 검색에 없다. 그래서 예전의 차례(pull 마다
 * 추적 중인 것을 몇 개씩 묻기)를 보정으로 남긴다.
 */
import type { SyncRecord } from "../types/sync.js";
import { compactNotionId } from "../utils/id.js";

/** 다음 증분 pull 이 이어서 물을 자리 — 마지막으로 물은 레코드의 압축 page id. */
export const DELETION_SWEEP_CURSOR_META_KEY = "deletion_sweep_cursor";

/**
 * 증분 pull 한 번이 묻는 레코드 수. 요청 간격(350ms)으로 약 5초다 — 증분 pull 이 빠른 까닭을 지키면서,
 * 이만큼 이하인 볼트는 pull 마다 모두 묻는다.
 */
export const DELETION_SWEEP_BUDGET = 15;

/** 물을 수 있는 레코드 — Notion 페이지가 있는 것. 차례는 압축 page id 순이다. */
function sweepable(records: readonly SyncRecord[], skip: ReadonlySet<string>): SyncRecord[] {
  return records
    .filter((r) => r.notionPageId !== null && !skip.has(idOf(r)))
    .sort((a, b) => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0));
}

/**
 * 이번에 물을 레코드 — `cursor` 다음부터 `budget` 개, 끝에 닿으면 처음으로 돈다.
 *
 * @param skip 이번 pull 이 살아 있다고 이미 본 페이지(압축 id) — 묻지 않는다.
 * @returns `next` 는 다음 pull 의 커서(물을 것이 없으면 null). `complete` 면 이번에 모두 묻는다.
 */
export function sweepBatch(
  records: readonly SyncRecord[],
  cursor: string | null,
  skip: ReadonlySet<string>,
  budget = DELETION_SWEEP_BUDGET,
): { readonly batch: SyncRecord[]; readonly next: string | null; readonly complete: boolean } {
  const ordered = sweepable(records, skip);
  if (ordered.length === 0) return { batch: [], next: null, complete: true };
  if (ordered.length <= budget) {
    return { batch: ordered, next: idOf(ordered[ordered.length - 1]!), complete: true };
  }
  // 커서보다 뒤의 첫 자리 — 처음이거나 커서가 맨 끝이었으면 맨 앞부터 돈다.
  const start = Math.max(0, cursor === null ? 0 : ordered.findIndex((r) => idOf(r) > cursor));
  const batch = Array.from({ length: budget }, (_, i) => ordered[(start + i) % ordered.length]!);
  return { batch, next: idOf(batch[batch.length - 1]!), complete: false };
}

/**
 * 지워진 페이지 아래의 추적 레코드 — 부모(`notionParentId`)를 따라 모두. 그 페이지들도 휴지통에 있다.
 */
export function trackedDescendants(
  records: readonly SyncRecord[],
  goneIds: ReadonlySet<string>,
): SyncRecord[] {
  const gone = new Set(goneIds);
  const out: SyncRecord[] = [];
  if (gone.size === 0) return out;
  for (let grew = true; grew;) {
    grew = false;
    for (const record of records) {
      if (record.notionPageId == null || record.notionParentId == null) continue;
      const id = idOf(record);
      if (gone.has(id) || !gone.has(compactNotionId(record.notionParentId))) continue;
      gone.add(id);
      out.push(record);
      grew = true;
    }
  }
  return out;
}

function idOf(record: SyncRecord): string {
  return compactNotionId(record.notionPageId!);
}

/** 마지막 휴지통 검색을 시작한 시각을 두는 상태 메타 키. */
export const TRASH_SCAN_META_KEY = "trash_scan_at";

/**
 * Notion 휴지통에 있지만 `sync.deleteSync` 가 꺼져 있어 볼트에 남겨 둔 노트의 페이지 id(압축, JSON 배열) — 상태 확인 · 다음
 * pull 이 계속 알린다. 페이지를 되살렸거나 볼트에서 지우면 빠진다.
 */
export const TRASHED_KEPT_META_KEY = "trashed_kept";

/**
 * 휴지통 검색을 이 시각보다 앞에서 멈춘다 — 지난 검색 시각에서 색인 지연만큼 당긴다. 그 사이에 휴지통에 들어갔지만 색인에
 * 늦게 오른 페이지를 다음 검색이 놓치지 않는다(2026-12-04 실측: 넣은 뒤 30초 넘게 검색에 없었다).
 */
export const TRASH_SCAN_LAG_MS = 15 * 60 * 1000;

/** 휴지통 검색 한 번이 쓰는 요청 수 상한 — 처음 보는 큰 휴지통에도 비용을 묶는다. 남은 것은 차례가 묻는다. */
export const TRASH_SCAN_MAX_REQUESTS = 5;

/** 지난 휴지통 검색 시각에서 이번 검색을 멈출 시각. 처음이면 null(최근 것부터 상한까지). */
export function trashScanStopAt(lastScanAt: string | null): string | null {
  const ms = lastScanAt === null ? NaN : Date.parse(lastScanAt);
  return Number.isFinite(ms) ? new Date(ms - TRASH_SCAN_LAG_MS).toISOString() : null;
}

export function parseTrashedKept(raw: string | null): Set<string> {
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? new Set(parsed.filter((id): id is string => typeof id === "string").map(compactNotionId))
      : new Set();
  } catch {
    return new Set();
  }
}
