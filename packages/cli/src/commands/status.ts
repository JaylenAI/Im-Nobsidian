import { Command } from "commander";
import {
  ConfigManager,
  StateDB,
  NotionClient,
  SyncOrchestrator,
  IGNORE_FILE,
  isRemoteDeletion,
  shortNotionId,
} from "@im-nobsidian/core";
import chalk from "chalk";
import {
  header,
  separator,
  icons,
  dimText,
  localDateTime,
  lastFullScanText,
  remoteDeletionHint,
  LISTED_ITEMS,
  trashedKeptLines,
} from "../utils/format.js";
import { nestedConnections, openVaultFs } from "../utils/vault.js";

export const statusCommand = new Command("status")
  .description("동기화 상태 확인 (--full: 원격 변경 포함)")
  .option("--full", "Notion 원격 변경까지 양방향 확인 (API 호출, 느림)")
  .action(async (opts: { full?: boolean }) => {
    const cwd = process.cwd();
    const configManager = new ConfigManager(cwd);
    const config = await configManager.load();
    const stateDb = StateDB.open(configManager.dbPath);

    try {
      const client = NotionClient.fromConfig(config);
      const vaultFs = await openVaultFs(cwd, config.paths);
      const orchestrator = new SyncOrchestrator(config, stateDb, client, vaultFs);

      const status = opts.full ? await orchestrator.status() : await orchestrator.statusLocal();

      console.log(`\n${header("  Sync Status")}`);
      console.log(`  ${separator(50)}`);

      const rootId = config.notion.rootPageId;
      const direction = config.sync.direction === "both" ? "bidirectional" : config.sync.direction;
      console.log(`  ${dimText("Root page:")}  ${shortNotionId(rootId)}...`);
      console.log(`  ${dimText("Direction:")}  ${direction}`);
      if (status.lastSyncAt) {
        console.log(`  ${dimText("Last sync:")}  ${localDateTime(status.lastSyncAt)}`);
      } else {
        console.log(`  ${dimText("Last sync:")}  ${chalk.yellow("never")}`);
      }
      // Notion 에서 지운 노트는 전체 대조 때 볼트에 반영된다 — 그때를 함께 보인다.
      console.log(`  ${dimText("Full scan:")}  ${lastFullScanText(status.lastFullScanAt)}`);
      // 안쪽 연결 폴더(ADR-038)는 여기서 보지 않는다 — 그 폴더에서 따로 본다.
      for (const folder of await nestedConnections(cwd)) {
        console.log(
          `  ${dimText("Connection:")} ${folder}/ ${dimText(`(separate — cd ${folder} && nobsi status)`)}`,
        );
      }

      // Tracked files summary
      const allRecords = stateDb.getAll();
      const total = allRecords.length;
      const conflictCount = status.conflictRecords.length;
      const createdChanges = status.localChanges.filter((c) => c.type === "created");
      const trashedKept = trashedKeptLines(status.remoteTrashed);
      const modifiedChanges = status.localChanges.filter((c) => c.type === "modified");
      const deletedChanges = status.localChanges.filter((c) => c.type === "deleted");
      const movedChanges = status.localChanges.filter((c) => c.type === "moved");

      // 추적 파일 내역은 서로 겹치지 않아야 한다. DB 의 status 는 push/pull 시점에만 갱신되므로
      // 방금 고친 파일도 레코드상으론 여전히 'synced' 다 — 그대로 세면 같은 파일이 synced 와
      // modified 양쪽에 잡혀 내역 합이 총계를 넘는 표가 나온다(무엇이 밀렸는지 못 읽는다).
      // 실제 변경이 걸린 경로를 먼저 덜어 내고 남은 것만 synced 로 센다.
      // 옮긴 노트의 레코드는 아직 옛 경로(movedFrom)를 적고 있다 — 두 경로를 다 덜어 낸다.
      const dirtyPaths = new Set([
        ...modifiedChanges.map((c) => c.path),
        ...deletedChanges.map((c) => c.path),
        ...movedChanges.flatMap((c) => [c.path, c.movedFrom ?? c.path]),
        ...status.conflictRecords.map((r) => r.obsidianPath),
      ]);
      const synced = allRecords.filter(
        (r) => r.status === "synced" && !dirtyPaths.has(r.obsidianPath),
      ).length;
      const remoteCreated = status.remoteChanges.filter((c) => c.type === "created");
      const remoteModified = status.remoteChanges.filter((c) => c.type === "modified");
      const remoteDeleted = status.remoteChanges.filter((c) => c.type === "deleted");
      const remoteMoved = status.remoteChanges.filter((c) => c.type === "moved");
      const { folderMoves } = status;

      console.log(`\n  ${header(`Tracked files: ${total}`)}`);
      console.log(`  ${icons.synced} ${chalk.green("synced")}     ${synced}`);
      if (modifiedChanges.length > 0) {
        console.log(`  ${icons.modified} ${chalk.yellow("modified")}   ${modifiedChanges.length}`);
      }
      if (movedChanges.length > 0) {
        console.log(`  ${icons.move} ${chalk.cyan("moved")}      ${movedChanges.length}`);
      }
      if (deletedChanges.length > 0) {
        console.log(`  ${chalk.red("-")} ${chalk.red("deleted")}    ${deletedChanges.length}`);
      }
      if (conflictCount > 0) {
        console.log(`  ${icons.conflictDot} ${chalk.magenta("conflict")}   ${conflictCount}`);
      }
      // new 는 아직 추적 레코드가 없는 파일이라 위 총계(Tracked files)에 들어가지 않는다.
      // 같은 블록에 숫자만 늘어놓으면 합이 안 맞아 보이므로 그 사실을 함께 적는다.
      if (createdChanges.length > 0) {
        console.log(
          `  ${icons.newFile} ${chalk.cyan("new")}        ${createdChanges.length} ${dimText("(untracked)")}`,
        );
      }

      // Modified files
      if (modifiedChanges.length > 0) {
        console.log(`\n  ${header("Modified files:")}`);
        for (const c of modifiedChanges.slice(0, LISTED_ITEMS)) {
          console.log(
            `    ${chalk.yellow("~")} ${c.path.padEnd(30)} ${dimText("(local changed)")}`,
          );
        }
        if (modifiedChanges.length > LISTED_ITEMS) {
          console.log(dimText(`    ... and ${modifiedChanges.length - LISTED_ITEMS} more`));
        }
      }

      // Moved — 폴더를 먼저 보인다. 그 안의 노트는 아래에 노트마다 따로 있다.
      if (folderMoves.length + movedChanges.length > 0) {
        console.log(`\n  ${header("Moved:")}`);
        for (const move of folderMoves) {
          console.log(`    ${icons.move} ${move.from}/ → ${move.to}/ ${dimText("(folder)")}`);
        }
        for (const c of movedChanges.slice(0, LISTED_ITEMS)) {
          console.log(`    ${icons.move} ${c.movedFrom ?? "?"} → ${c.path}`);
        }
        if (movedChanges.length > LISTED_ITEMS) {
          console.log(dimText(`    ... and ${movedChanges.length - LISTED_ITEMS} more`));
        }
      }

      // Deleted files — 수만 보이면 무엇이 Notion 에서 지워질지 모른다.
      if (deletedChanges.length > 0) {
        console.log(`\n  ${header("Deleted files:")}`);
        // deleteSync 가 꺼져 있으면 push 는 Notion 에서 지우지 않고 pull 이 되살린다 — 지우기 전에 알린다(D8).
        if (!config.sync.deleteSync) {
          console.log(
            `    ${chalk.yellow("sync.deleteSync 꺼짐 — Notion 에서 지우지 않고 다음 pull 이 되살립니다")}`,
          );
        }
        for (const c of deletedChanges.slice(0, LISTED_ITEMS)) {
          console.log(`    ${chalk.red("-")} ${c.path}`);
        }
        if (deletedChanges.length > LISTED_ITEMS) {
          console.log(dimText(`    ... and ${deletedChanges.length - LISTED_ITEMS} more`));
        }
      }

      // New files
      if (createdChanges.length > 0) {
        console.log(`\n  ${header("New files:")}`);
        for (const c of createdChanges.slice(0, LISTED_ITEMS)) {
          console.log(`    ${chalk.cyan("+")} ${c.path.padEnd(30)} ${dimText("(untracked)")}`);
        }
        if (createdChanges.length > LISTED_ITEMS) {
          console.log(dimText(`    ... and ${createdChanges.length - LISTED_ITEMS} more`));
        }
      }

      // Remote changes (Notion-side)
      if (status.remoteChanges.length > 0) {
        console.log(`\n  ${header(`Remote changes (Notion): ${status.remoteChanges.length}`)}`);
        if (remoteCreated.length > 0) {
          console.log(`    ${chalk.cyan("+")} ${chalk.cyan("new")}        ${remoteCreated.length}`);
        }
        if (remoteModified.length > 0) {
          console.log(
            `    ${chalk.yellow("~")} ${chalk.yellow("modified")}   ${remoteModified.length}`,
          );
        }
        if (remoteMoved.length > 0) {
          console.log(`    ${icons.move} ${chalk.cyan("moved")}      ${remoteMoved.length}`);
        }
        if (remoteDeleted.length > 0) {
          console.log(`    ${chalk.red("-")} ${chalk.red("deleted")}    ${remoteDeleted.length}`);
        }
        for (const c of status.remoteChanges.slice(0, LISTED_ITEMS)) {
          const icon =
            c.type === "created"
              ? chalk.cyan("+")
              : c.type === "modified"
                ? chalk.yellow("~")
                : c.type === "moved"
                  ? icons.move
                  : chalk.red("-");
          // 볼트에 있는 노트는 경로, 아직 없는 새 페이지는 Notion 제목 — 내부 id 는 둘 다 없을 때만.
          const name = c.path ?? (c.title ? `${c.title} ${dimText("(new page)")}` : undefined);
          console.log(
            `    ${icon} ${name ?? `${shortNotionId(c.pageId)}...`} ${dimText(`(${c.type})`)}`,
          );
        }
        if (status.remoteChanges.length > LISTED_ITEMS) {
          console.log(dimText(`    ... and ${status.remoteChanges.length - LISTED_ITEMS} more`));
        }
      }

      // Notion 에서 옮기거나 제목을 바꾼 것 — 다음 pull 이 볼트에서 옮길 자리(ADR-039 · ADR-040).
      const remoteMoves = status.remoteMoves ?? [];
      const remoteMoveSkipped = status.remoteMoveSkipped ?? [];
      if (remoteMoves.length + remoteMoveSkipped.length > 0) {
        console.log(`\n  ${header("Moved in Notion (next pull):")}`);
        for (const move of remoteMoves.slice(0, LISTED_ITEMS)) {
          console.log(
            `    ${icons.move} ${move.from} → ${move.to} ${dimText(move.renamed ? "(will rename)" : "(will move)")}`,
          );
        }
        if (remoteMoves.length > LISTED_ITEMS) {
          console.log(dimText(`    ... and ${remoteMoves.length - LISTED_ITEMS} more`));
        }
        for (const skip of remoteMoveSkipped) {
          console.log(
            `    ${icons.conflict} ${skip.path} ${dimText(`(won't move: ${skip.reason})`)}`,
          );
        }
      }

      // 뺀 자리에 놓일 새 페이지 — 다음 pull 이 받지 않는다. 모르고 넘어가면 Notion 에만 있는 글이 된다.
      const remoteExcluded = status.remoteExcluded ?? [];
      if (remoteExcluded.length > 0) {
        console.log(
          `\n  ${header(`New in Notion, not pulled (excluded by paths / ${IGNORE_FILE}): ${remoteExcluded.length}`)}`,
        );
        for (const path of remoteExcluded.slice(0, LISTED_ITEMS)) {
          console.log(`    ${dimText("·")} ${path}`);
        }
        if (remoteExcluded.length > LISTED_ITEMS) {
          console.log(dimText(`    ... and ${remoteExcluded.length - LISTED_ITEMS} more`));
        }
      }

      // Conflicts
      if (conflictCount > 0) {
        console.log(`\n  ${header(chalk.magenta("Conflicts:"))}`);
        // 원격을 읽은 상태(--full)만 Notion 에서 지운 노트를 가른다.
        const remoteDeleted = new Set(
          status.conflicts.filter(isRemoteDeletion).map((c) => c.syncRecord.obsidianPath),
        );
        for (const r of status.conflictRecords) {
          const reason = remoteDeleted.has(r.obsidianPath)
            ? "(deleted in Notion, local edits not pushed)"
            : "(both sides changed)";
          console.log(`    ${icons.conflict} ${r.obsidianPath.padEnd(30)} ${dimText(reason)}`);
        }
      }

      // Helpful commands
      const hasChanges =
        status.localChanges.length > 0 ||
        folderMoves.length > 0 ||
        status.remoteChanges.length > 0 ||
        remoteMoves.length > 0 ||
        conflictCount > 0;
      if (hasChanges) {
        console.log("");
        if (conflictCount > 0) {
          console.log(
            `  ${dimText("Run")} ${chalk.cyan("nobsi resolve")} ${dimText("to resolve conflicts")}`,
          );
        }
        console.log(
          `  ${dimText("Run")} ${chalk.cyan("nobsi sync")} ${dimText("to push/pull changes")}`,
        );
        // 되돌릴 수 있는 것(고친 · 지운 노트)이 있을 때만 — git status 의 `git restore` 안내와 같다.
        if (modifiedChanges.length + deletedChanges.length > 0) {
          console.log(
            `  ${dimText("Run")} ${chalk.cyan("nobsi discard <path>")} ${dimText("to discard local edits")}`,
          );
        }
      } else if (trashedKept.length === 0) {
        console.log(`\n  ${chalk.green("Everything up to date")} ✓`);
      }
      // 휴지통에 든 노트가 있으면 「최신」이라 하지 않는다 — 그 노트는 고쳐도 올라가지 않는다(감사 F3).
      if (trashedKept.length > 0) console.log("");
      for (const line of trashedKept) console.log(`  ${line}`);
      if (!opts.full) {
        console.log(
          `\n  ${dimText("Run")} ${chalk.cyan("nobsi status --full")} ${dimText("to check Notion remote changes")}`,
        );
      } else if (status.remoteScan?.deletionsDeferred) {
        // 바뀐 것만 찾았다 — 위 원격 변경에는 Notion 에서 지운 것이 아직 없다.
        console.log(`\n  ${remoteDeletionHint(status.remoteScan)}`);
      }
    } finally {
      stateDb.close();
    }
  });
