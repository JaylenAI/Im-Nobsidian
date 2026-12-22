import chalk from "chalk";
import type {
  DatabaseMove,
  FullScanReason,
  ProgressItem,
  OverLimitSkip,
  ReadOnlySkip,
  RemoteScanInfo,
  SchemaFollowed,
  PropertyRename,
  SchemaEdit,
  ViewEdit,
  PlacementChange,
} from "@im-nobsidian/core";

export const icons = {
  create: chalk.green("+"),
  update: chalk.yellow("~"),
  delete: chalk.red("-"),
  move: chalk.cyan("→"),
  success: chalk.green("✓"),
  fail: chalk.red("✕"),
  conflict: chalk.magenta("!"),
  synced: chalk.green("●"),
  modified: chalk.yellow("●"),
  newFile: chalk.cyan("●"),
  conflictDot: chalk.magenta("●"),
} as const;

export function header(text: string): string {
  return chalk.bold(text);
}

export function separator(width = 35): string {
  return chalk.dim("━".repeat(width));
}

export function operationIcon(op: ProgressItem["operation"]): string {
  return icons[op];
}

export function operationLabel(op: ProgressItem["operation"]): string {
  switch (op) {
    case "create":
      return chalk.green("created");
    case "update":
      return chalk.yellow("updated");
    case "delete":
      return chalk.red("deleted");
    case "move":
      return chalk.cyan("moved");
  }
}

/**
 * 결과 수 한 줄. `moved` 는 push 만 센다 — 옮긴 노트 · 폴더(본문을 함께 고친 것도). `dbChanges` 도 push 만 —
 * Notion DB 에 올린 것(`pushDbChangeCount`). `files` 도 push 만 — 폴더 첨부로 올린 파일(받은 파일은 pull 이 따로 적는다). 무엇인지는 아래 줄들이 하나씩 적는다.
 */
export function summary(
  created: number,
  updated: number,
  deleted: number,
  moved = 0,
  dbChanges = 0,
  files = 0,
): string {
  const parts: string[] = [];
  if (created > 0) parts.push(chalk.green(`${created} created`));
  if (updated > 0) parts.push(chalk.yellow(`${updated} updated`));
  if (moved > 0) parts.push(chalk.cyan(`${moved} moved`));
  if (deleted > 0) parts.push(chalk.red(`${deleted} deleted`));
  if (dbChanges > 0) parts.push(chalk.yellow(`${dbChanges} DB changes`));
  if (files > 0) parts.push(chalk.green(`${files} files`));
  if (parts.length === 0) parts.push(chalk.dim("no changes"));
  return parts.join("  ");
}

/**
 * 완료 헤더 — 실패가 하나라도 있으면 초록 "complete" 로 끝내지 않는다.
 *
 * pull/push/sync 가 모두 결과와 무관하게 초록 `... complete` 를 찍었다. 수십 건이 실패해도
 * 화면 맨 아래는 성공으로 읽혀, 사람은 물론 로그를 훑는 스크립트까지 넘어갔다.
 * 헤더 문구·색을 결과에서 파생시켜 세 명령이 같은 판정을 공유한다.
 */
export function completionHeader(label: string, failedCount: number): string {
  return failedCount > 0
    ? header(chalk.yellow(`${label} finished with errors`))
    : header(chalk.green(`${label} complete`));
}

/** 실패 건수 표기. dim 은 "없는 셈" 으로 읽히므로 0 이 아닐 때만 dim 을 벗는다. */
export function failedCountText(count: number): string {
  return count > 0 ? chalk.red(`${count} failed`) : chalk.dim("0 failed");
}

export function duration(ms: number): string {
  return chalk.dim(`Done in ${(ms / 1000).toFixed(1)}s`);
}

/** 로컬 시각 `YYYY-MM-DD HH:MM:SS`. 읽을 수 없는 값은 그대로 보인다 — NaN 으로 바꾸지 않는다. */
export function localDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

/** 전체 대조한 이유. 코어의 이유 코드가 늘면 여기가 컴파일되지 않는다 — 빠진 말을 조용히 두지 않는다. */
const FULL_SCAN_REASON: Record<FullScanReason, string> = {
  first: "first pull",
  forced: "--force",
  "database-mode": "database mode",
  "every-pull": "every pull",
  due: "scheduled",
};

/**
 * 이번에 원격을 얼마나 훑었나 (ADR-027). 바뀐 것만 찾았으면 Notion 에서 지운 것은 아직 볼트에 반영되지
 * 않았을 수 있다 — 그 사실과 언제 반영되는지를 함께 적는다. 적지 않으면 «Notion 에서 지웠는데 볼트에
 * 남았다» 를 결함으로 읽는다. 원격 삭제를 반영하지 않는 설정(`sync.deleteSync` 꺼짐)이면 적지 않는다.
 */
export function remoteScanLines(scan: RemoteScanInfo): string[] {
  if (scan.kind === "full") {
    return [dimText(scan.reason ? `Full scan (${FULL_SCAN_REASON[scan.reason]})` : "Full scan")];
  }
  const skipped = scan.skippedDatabases ?? 0;
  const skippedText =
    skipped > 0
      ? ` · ${skipped} unchanged ${skipped === 1 ? "database" : "databases"} skipped`
      : "";
  const lines = [dimText(`Changes-only scan${skippedText}`)];
  if (scan.deletionsDeferred) lines.push(remoteDeletionHint(scan));
  return lines;
}

/** 미룬 원격 삭제가 언제 반영되나 — {@link RemoteScanInfo.deletionsDeferred} 일 때 쓴다. */
export function remoteDeletionHint(scan: RemoteScanInfo): string {
  const when = scan.nextFullAt
    ? `the next full scan (${localDateTime(scan.nextFullAt)})`
    : "the next pull (full scan due)";
  return `${dimText(`Deletions in Notion apply at ${when} — or run`)} ${chalk.cyan("nobsi pull --force")}`;
}

/** 마지막 전체 대조 시각 — 한 번도 없으면 never. */
export function lastFullScanText(lastFullScanAt: string | null): string {
  return lastFullScanAt ? localDateTime(lastFullScanAt) : chalk.yellow("never");
}

export function progress(current: number, total: number): string {
  return chalk.dim(`[${current}/${total}]`);
}

export function dimText(text: string): string {
  return chalk.dim(text);
}

/**
 * 실패 한 줄. 볼트 최상위의 실패(DB 자동 발견 등)는 빈 경로로 오므로 `/` 로 보인다. `direction` 은
 * sync 가 받기(▼) · 올리기(▲)를 가를 때 쓴다.
 */
export function failedItem(path: string, error: string, direction?: string): void {
  const where = `${direction ? `${direction} ` : ""}${path || "/"}`;
  console.log(`  ${icons.fail} ${where}: ${chalk.red(error)}`);
}

/** 화면에 늘어놓는 항목(경로 · id) 수 — 넘으면 나머지는 수로 줄인다. */
export const LISTED_ITEMS = 10;

/** 경로 목록 — {@link LISTED_ITEMS} 개까지, 나머지는 수로. */
function pathLines(paths: readonly string[]): string[] {
  const shown = paths.slice(0, LISTED_ITEMS).map((path) => `  ${path}`);
  return paths.length > LISTED_ITEMS
    ? [...shown, dimText(`  … 외 ${paths.length - LISTED_ITEMS}개`)]
    : shown;
}

/**
 * 볼트에서 지웠지만 Notion 에서 지우지 않은 노트(`sync.deleteSync` 꺼짐) — 다음 pull 이 되살린다(D8). 예전에는 말없이
 * 대기로 적기만 해, 지운 파일이 다음 pull 에 돌아왔다.
 */
export function unsentDeletionLines(
  paths: readonly string[] | undefined,
  dryRun = false,
): string[] {
  if (!paths || paths.length === 0) return [];
  return [
    chalk.yellow(
      `⚠ 볼트에서 지운 노트 ${paths.length}개는 Notion 에서 ${dryRun ? "지우지 않습니다" : "지우지 않았습니다"} ` +
        "(sync.deleteSync 꺼짐) — 다음 pull 이 Notion 에서 되살립니다. 지우려면 Notion 에서도 지우거나 deleteSync 를 켜세요:",
    ),
    ...pathLines(paths),
  ];
}

/** pull 이 Notion 에서 되살린(dry-run 은 되살릴) 노트 — 볼트에서 지웠지만 Notion 에 그대로 있던 것(D8). */
export function restoredLines(paths: readonly string[] | undefined, dryRun = false): string[] {
  if (!paths || paths.length === 0) return [];
  return [
    chalk.yellow(
      `⚠ 볼트에서 지운 노트 ${paths.length}개를 Notion 에서 ${dryRun ? "되살립니다" : "되살렸습니다"} ` +
        "— sync.deleteSync 가 꺼져 있어 볼트의 삭제는 Notion 에 보내지 않습니다:",
    ),
    ...pathLines(paths),
  ];
}

/**
 * Notion 휴지통에 있지만 볼트에 남긴 노트(ADR-058) — `sync.deleteSync` 가 꺼져 있어 지우지 않았다. 예전에는 아무 말이 없다가
 * 그 노트를 고쳐 push 할 때서야 실패했다.
 */
export function trashedKeptLines(paths: readonly string[] | undefined): string[] {
  if (!paths || paths.length === 0) return [];
  return [
    chalk.yellow(
      `⚠ Notion 휴지통에 있는 노트 ${paths.length}개를 볼트에 남겨 두었습니다 — sync.deleteSync 가 꺼져 있습니다. ` +
        "Notion 에서 되살리거나 볼트에서 지우세요:",
    ),
    ...pathLines(paths),
  ];
}

/**
 * 상태 기록에 없던 같은 자리의 노트를 Notion 페이지와 다시 이은 것(P7) — 상태 DB 를 잃었거나 처음 잇는 볼트. 새로 받은 것으로
 * 세지 않는다. dry-run(`pending`)은 다시 이을 노트다 — 글을 받아 견주지 않아 글이 다른 노트는 실제 pull 에서 충돌로 남는다.
 */
export function relinkedLines(
  paths: readonly string[] | undefined,
  pending: boolean | undefined,
): string[] {
  if (!paths || paths.length === 0) return [];
  return [
    chalk.cyan(
      pending
        ? `↻ 상태 기록에 없던 노트 ${paths.length}개를 같은 자리의 Notion 페이지와 다시 잇습니다 — 새로 받지 않습니다` +
            "(글이 다르면 충돌로 남깁니다):"
        : `↻ 상태 기록에 없던 노트 ${paths.length}개를 같은 자리의 Notion 페이지와 다시 이었습니다 — 새로 받지 않았습니다:`,
    ),
    ...pathLines(paths),
  ];
}

/**
 * dry-run 이 세지 못한 것 — 본문을 읽지 않은 새 페이지 안의 DB 행. 세지 못한 것을 없다고 읽지 않게 알린다.
 */
export function undiscoveredDatabaseLines(undiscovered: boolean | undefined): string[] {
  if (!undiscovered) return [];
  return [
    dimText(
      "Notion 에 새로 생긴 페이지 가운데 본문을 읽지 못한 것이 있어 그 안의 DB 행은 미리 세지 않았습니다 — 받으면서 찾습니다",
    ),
  ];
}

/**
 * merge 전략이 받은 원격에 로컬 편집을 합친 노트 · 행. pull 만 했으면 합친 글은 아직 볼트에만 있다 — push 가 올린다.
 * sync 는 같은 실행의 push 가 올린다.
 */
export function mergedLines(
  paths: readonly string[] | undefined,
  then: "push" | "pushed",
  dryRun = false,
): string[] {
  if (!paths || paths.length === 0) return [];
  return [
    chalk.cyan(
      `↻ 양쪽이 다른 줄을 고친 노트 ${paths.length}개를 ${dryRun ? "합칩니다" : "합쳤습니다"} — ` +
        (then === "push"
          ? "push 하면 합친 글을 Notion 에 올립니다:"
          : "합친 글을 Notion 에 올립니다:"),
    ),
    ...pathLines(paths),
  ];
}

/**
 * dry-run 이 미리 본 충돌 — 받으면 충돌로 남을 노트(양쪽이 같은 줄을 고쳤거나 전략이 manual · duplicate). 실제 pull 은
 * 충돌 수만 알리고 `nobsi resolve` 가 목록을 보인다 — dry-run 은 아직 충돌로 적지 않아 여기서 경로를 보인다.
 */
export function plannedConflictLines(paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  return [
    chalk.magenta(
      `⚠ 양쪽을 고친 노트 ${paths.length}개는 받으면 충돌로 남습니다 — 받은 뒤 nobsi resolve 로 고르세요:`,
    ),
    ...pathLines(paths),
  ];
}

/**
 * Notion 에서 이름을 바꾸거나 지운 DB 속성을 행 노트의 키에 옮긴 것(ADR-045) — 노트의 키가 말없이 바뀌지 않게. 지운 속성에
 * 올리지 않은 값이 있어 남긴 키는 경고로 — 그 값을 받을 열이 Notion 에 없다.
 */
export function schemaFollowedLines(followed: readonly SchemaFollowed[] | undefined): string[] {
  const lines: string[] = [];
  for (const db of followed ?? []) {
    const parts = [
      ...(db.renamed.length > 0
        ? [`이름 ${db.renamed.map(([from, to]) => `${from} → ${to}`).join(", ")}`]
        : []),
      ...(db.removed.length > 0 ? [`지움 ${db.removed.join(", ")}`] : []),
    ];
    lines.push(
      `${icons.success} Notion 에서 바뀐 속성을 행 노트 ${db.rows}개에 옮겼습니다 — ${db.folder}: ${parts.join(" · ")}`,
    );
  }
  const kept = (followed ?? []).flatMap((db) => db.kept);
  if (kept.length > 0) {
    lines.push(
      chalk.yellow(
        "⚠ Notion 에서 지운 속성에 올리지 않은 값이 있어 노트에 남겼습니다 — Notion 에는 그 열이 없습니다:",
      ),
      ...pathLines(kept.map(({ path, key }) => `${path} (${key})`)),
    );
  }
  return lines;
}

/**
 * 볼트에서 바꾼 DB 속성 이름을 Notion 의 열 이름으로 바꾼 것(ADR-045) — 행 값은 그대로라 행 수로 세지 않는다. 바꾼 것이
 * 보이지 않으면 Notion 에서 열 이름이 바뀐 까닭을 모른다.
 */
export function renamedPropertyLines(
  renames: readonly PropertyRename[] | undefined,
  dryRun = false,
): string[] {
  return (renames ?? []).map(
    ({ folder, from, to }) =>
      `${icons.success} 볼트에서 바꾼 속성 이름을 Notion 열에 ${dryRun ? "옮깁니다" : "옮겼습니다"} — ${folder}: ${from} → ${to}`,
  );
}

/** 고친 사이드카의 속성을 Notion DB 에 올린 것(ADR-045) — 사이드카마다 한 줄. */
export function schemaEditLines(
  edits: readonly SchemaEdit[] | undefined,
  dryRun = false,
): string[] {
  return (edits ?? []).map((edit) => {
    const parts = [
      ...(edit.added.length > 0 ? [`더함 ${edit.added.join(", ")}`] : []),
      ...(edit.removed.length > 0 ? [`지움 ${edit.removed.join(", ")}`] : []),
      ...(edit.renamed.length > 0
        ? [`이름 ${edit.renamed.map(([from, to]) => `${from} → ${to}`).join(", ")}`]
        : []),
      ...(edit.retyped.length > 0
        ? [`타입 ${edit.retyped.map(([name, type]) => `${name} → ${type}`).join(", ")}`]
        : []),
      ...(edit.redefined.length > 0 ? [`설정 ${edit.redefined.join(", ")}`] : []),
      ...(edit.renamedOptions ?? []).map(
        ([name, from, to]) => `${name} 옵션 이름 ${from} → ${to}(그 값을 가진 행도 옮깁니다)`,
      ),
      ...(edit.droppedOptions ?? []).map(
        ([name, options]) =>
          `${name} 옵션 지움 ${options.join(", ")}(그 값을 가진 행은 Notion 에서 빈 값이 됩니다)`,
      ),
    ];
    return `${icons.success} 사이드카에서 고친 속성을 Notion 에 ${dryRun ? "올립니다" : "올렸습니다"} — ${edit.path}: ${parts.join(" · ")}`;
  });
}

/** 고친 `.base` 의 보기를 Notion 보기에 올린 것(ADR-046). */
export function viewEditLines(edits: readonly ViewEdit[] | undefined, dryRun = false): string[] {
  return (edits ?? []).map((edit) => {
    if (edit.action === "created") {
      return `${icons.success} .base 에서 더한 보기를 Notion 에 ${dryRun ? "만듭니다" : "만들었습니다"} — ${edit.path}: ${edit.view}`;
    }
    if (edit.action === "deleted") {
      return `${icons.success} .base 에서 지운 보기를 Notion 에서 ${dryRun ? "지웁니다" : "지웠습니다"} — ${edit.path}: ${edit.view}`;
    }
    const name = edit.from ? `${edit.from} → ${edit.view}` : edit.view;
    return `${icons.success} .base 에서 고친 보기를 Notion 에 ${dryRun ? "올립니다" : "올렸습니다"} — ${edit.path}: ${name} (${edit.changed.map((field) => VIEW_FIELD_LABELS[field]).join(" · ")})`;
  });
}

/**
 * 볼트에서 DB 폴더 안팎 · 다른 DB 폴더로 옮겨 Notion 에서 행 · 페이지가 된 노트(ADR-047). 다른 DB 에서 온 행은 Notion 이
 * 대상 DB 에 더한 열을 함께 알린다 — 지우려면 Notion 에서 지운다.
 */
export function placementChangeLines(
  changes: readonly PlacementChange[] | undefined,
  dryRun = false,
): string[] {
  return (changes ?? []).map((change) => {
    const becomes = change.becomes === "row" ? "DB 의 행으" : "페이지";
    const columns =
      change.addedColumns && change.addedColumns.length > 0
        ? ` — 대상 DB 에 ${dryRun ? "더해질" : "더해진"} 열: ${change.addedColumns.join(", ")}`
        : "";
    return `${icons.success} Notion 에서 ${becomes}${dryRun ? "로 옮깁니다" : "로 옮겼습니다"} — ${change.path}${columns}`;
  });
}

/**
 * 볼트에서 옮기거나 이름을 바꾼 DB 폴더(ADR-047) — Notion 의 DB 도 옮겼나. 볼트가 받지 않는 곳의 DB 는 볼트 쪽 자리만
 * 바뀐다고 알린다. dry-run 은 Notion 의 지금 자리를 읽지 않아 옮길 것으로만 보인다.
 */
export function databaseMoveLines(
  moves: readonly DatabaseMove[] | undefined,
  dryRun = false,
): string[] {
  return (moves ?? []).map((move) => {
    const where = `${move.from} → ${move.to}`;
    if (dryRun) return `${icons.success} DB 폴더를 옮깁니다 — ${where} (Notion 의 DB 도 함께)`;
    return move.inNotion === false
      ? `⚠ DB 폴더를 옮겼습니다 — ${where} (Notion 의 DB 는 볼트가 받지 않는 곳에 있어 그대로)`
      : `${icons.success} Notion 의 DB 도 옮겼습니다 — ${where}`;
  });
}

/** 보기에서 올린 것의 이름 — 화면에 내부 키를 내보내지 않는다. */
export const VIEW_FIELD_LABELS: Readonly<Record<ViewEdit["changed"][number], string>> = {
  name: "이름",
  columns: "열",
  sort: "정렬",
  filter: "필터",
};

/** 볼트에서 보기를 고쳐 pull 이 덮어쓰지 않은 `.base`(ADR-046) — push 해야 Notion 에 간다. */
export function heldBaseLines(paths: readonly string[] | undefined): string[] {
  if (!paths || paths.length === 0) return [];
  return [
    chalk.yellow(
      `⚠ 보기를 고친 .base ${paths.length}개는 덮어쓰지 않았습니다 — push 하면 고친 보기 이름 · 열 · 정렬 · 필터와 더하고 지운 보기를 Notion 에 올립니다:`,
    ),
    ...pathLines(paths),
  ];
}

/** 볼트에서 고쳐 pull 이 덮어쓰지 않은 사이드카(ADR-045) — push 해야 Notion 에 간다. */
export function heldSidecarLines(paths: readonly string[] | undefined): string[] {
  if (!paths || paths.length === 0) return [];
  return [
    chalk.yellow(
      `⚠ 고친 사이드카 ${paths.length}개는 덮어쓰지 않았습니다 — push 하면 고친 속성을 Notion 에 올립니다:`,
    ),
    ...pathLines(paths),
  ];
}

/**
 * 볼트에서 고쳤지만 올리지 않은 읽기 전용 속성 — 다음 pull 이 Notion 값으로 되돌린다. 실패는 아니라 종료 코드는
 * 그대로지만, 고친 값이 사라지기 전에 알아야 한다. 없으면 빈 목록.
 */
export function readOnlySkipLines(
  skips: readonly ReadOnlySkip[] | undefined,
  dryRun = false,
): string[] {
  if (!skips || skips.length === 0) return [];
  const count = skips.reduce((sum, skip) => sum + skip.properties.length, 0);
  return [
    chalk.yellow(
      `⚠ 읽기 전용 속성 ${count}개는 ${dryRun ? "올리지 않습니다" : "올리지 않았습니다"} — Notion 이 값을 정합니다(수식 · 롤업 · ID …). ` +
        "다음 pull 이 Notion 값으로 되돌립니다:",
    ),
    ...skips.map((skip) => `  ${skip.path} — ${skip.properties.join(", ")}`),
  ];
}

/** 개수 한도(「한 개만」)를 넘어 올리지 않은 속성 — 볼트의 값은 그대로 두고, 줄이면 다음 push 가 보낸다. 없으면 빈 목록. */
export function overLimitSkipLines(skips: readonly OverLimitSkip[] | undefined): string[] {
  if (!skips || skips.length === 0) return [];
  const count = skips.reduce((sum, skip) => sum + skip.properties.length, 0);
  return [
    chalk.yellow(
      `⚠ 속성 ${count}개는 Notion 이 받는 개수를 넘어 올리지 않았습니다 — Notion 의 값은 그대로입니다. 노트에서 줄이면 다음 push 가 올립니다:`,
    ),
    ...skips.map(
      (skip) =>
        `  ${skip.path} — ` +
        skip.properties
          .map(({ name, limit, given }) => `${name}(${given}개 · ${limit}개까지)`)
          .join(", "),
    ),
  ];
}
