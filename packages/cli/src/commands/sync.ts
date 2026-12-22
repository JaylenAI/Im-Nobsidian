import { Command } from "commander";
import { ConfigManager, StateDB, NotionClient, SyncOrchestrator } from "@im-nobsidian/core";
import chalk from "chalk";
import {
  header,
  separator,
  operationIcon,
  operationLabel,
  summary,
  duration,
  overLimitSkipLines,
  readOnlySkipLines,
  restoredLines,
  trashedKeptLines,
  mergedLines,
  relinkedLines,
  undiscoveredDatabaseLines,
  plannedConflictLines,
  schemaFollowedLines,
  unsentDeletionLines,
  renamedPropertyLines,
  schemaEditLines,
  viewEditLines,
  placementChangeLines,
  databaseMoveLines,
  heldSidecarLines,
  heldBaseLines,
  icons,
  dimText,
  completionHeader,
  failedItem,
  remoteScanLines,
} from "../utils/format.js";
import {
  enableJsonMode,
  printJson,
  pullJson,
  pushDbChangeCount,
  pushJson,
} from "../utils/json-output.js";
import { openVaultFs, outsideVault } from "../utils/vault.js";
import { askUserBaseFilterFixes } from "../utils/base-filter-prompt.js";

export const syncCommand = new Command("sync")
  .description("양방향 동기화 (Pull → Push)")
  .option("--dry-run", "실제 반영 없이 변경사항만 표시")
  .option("--json", "결과를 JSON 한 줄로 출력 (자동화용 — 로그는 stderr)")
  .option("-y, --yes", "직접 만든 .base 의 폴더 필터를 묻지 않고 고침 (비대화형/CI)")
  .action(async (options) => {
    const json = options.json === true;
    if (json) enableJsonMode();
    // 진행 로그는 사람용이다 — JSON 모드에서는 stdout 계약(JSON 한 줄)을 지키려고 끈다.
    const log = json ? () => {} : (line: string) => console.log(line);
    const cwd = process.cwd();
    const configManager = new ConfigManager(cwd);
    const config = await configManager.load();
    const stateDb = StateDB.open(configManager.dbPath);

    try {
      const client = NotionClient.fromConfig(config);
      const vaultFs = await openVaultFs(cwd, config.paths);
      const orchestrator = new SyncOrchestrator(
        config,
        stateDb,
        client,
        vaultFs,
        undefined,
        await outsideVault(cwd, config.paths),
      );

      log(`\n${header("  Bidirectional Sync")}`);
      log(`  ${separator()}`);
      if (options.dryRun) log(dimText("  (dry-run mode)"));

      // 받기 · 올리기를 한 번에 돈다 — 플러그인 · watch 와 같은 sync 다. push 는 pull 이 방금 쓴 노트를
      // 다시 올리지 않는다(F-j). 예전에는 pull · push 를 따로 불러 두 «sync» 가 따로 자랐다.
      log(`\n  ${header(chalk.blue("▼ Pull"))} ${dimText("(Notion → Obsidian)")}`);
      let pushShown = false;
      const showPush = (): void => {
        if (pushShown) return;
        pushShown = true;
        log(`\n  ${header(chalk.magenta("▲ Push"))} ${dimText("(Obsidian → Notion)")}`);
      };

      const result = await orchestrator.sync({
        dryRun: options.dryRun,
        onProgress: (_current, _total, item) => {
          if (item.direction === "push") showPush();
          if (item.unchanged) return;
          const icon = operationIcon(item.operation);
          const label = operationLabel(item.operation);
          log(`    ${icon} ${item.path} ${label}`);
        },
      });
      showPush();
      const { pull: pullResult, push: pushResult } = result;

      if (json) {
        const pull = pullJson(pullResult);
        const push = pushJson(pushResult);
        printJson({
          pull,
          push,
          churn: pull.churn + push.churn,
          conflicts: pull.conflicts,
          durationMs: result.duration,
        });
        if (pullResult.failed.length + pushResult.failed.length > 0) process.exitCode = 1;
        return;
      }

      // Summary
      // 예전엔 양쪽 failed 를 아예 찍지 않아, 전 건 실패한 sync 도 화면 끝은 초록 "complete"
      // 였다 — 실패를 헤더와 목록 양쪽에 드러낸다.
      const pullFailed = pullResult.failed.length;
      const pushFailed = pushResult.failed.length;
      console.log(`\n  ${completionHeader("Sync", pullFailed + pushFailed)}`);
      console.log(
        `  ${chalk.blue("Pull:")} ${summary(pullResult.created, pullResult.updated, pullResult.deleted, pullResult.moved?.length)}` +
          // 사라졌던 파일이 되살아난 경우에만 덧붙인다 — 평상시 요약을 어지럽히지 않는다.
          (pullResult.restored > 0 ? `  ${chalk.yellow(`${pullResult.restored} restored`)}` : "") +
          (pullFailed > 0 ? `  ${chalk.red(`${pullFailed} failed`)}` : ""),
      );
      if (pullResult.imageCount > 0) {
        console.log(`    ${icons.success} ${pullResult.imageCount} images downloaded`);
      }
      if (pullResult.linkCount > 0) {
        console.log(`    ${icons.success} ${pullResult.linkCount} links resolved`);
      }
      console.log(
        `  ${chalk.magenta("Push:")} ${summary(pushResult.created, pushResult.updated, pushResult.deleted, pushResult.moved, pushDbChangeCount(pushResult), pushResult.uploadedFiles)}` +
          (pushFailed > 0 ? `  ${chalk.red(`${pushFailed} failed`)}` : ""),
      );
      console.log(`  ${duration(result.duration)}`);
      for (const line of readOnlySkipLines(pushResult.readOnlySkipped, options.dryRun))
        console.log(`  ${line}`);
      for (const line of overLimitSkipLines(pushResult.overLimitSkipped)) console.log(`  ${line}`);
      for (const line of schemaFollowedLines(pullResult.schemaFollowed)) console.log(`  ${line}`);
      for (const line of trashedKeptLines(pullResult.remoteTrashed)) console.log(`  ${line}`);
      for (const line of restoredLines(pullResult.restoredPaths, options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of relinkedLines(pullResult.relinkedPaths, pullResult.relinkPending)) {
        console.log(`  ${line}`);
      }
      for (const line of undiscoveredDatabaseLines(pullResult.undiscoveredDatabases)) {
        console.log(`  ${line}`);
      }
      for (const line of mergedLines(pullResult.mergedPaths, "pushed", options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of unsentDeletionLines(pushResult.unsentDeletions, options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of renamedPropertyLines(pushResult.renamedProperties, options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of schemaEditLines(pushResult.schemaEdits, options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of viewEditLines(pushResult.viewEdits, options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of placementChangeLines(pushResult.placementChanges, options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of databaseMoveLines(pushResult.databaseMoves, options.dryRun)) {
        console.log(`  ${line}`);
      }
      // sync 의 push 가 올렸으면 붙잡아 둔 사이드카는 이제 다음 pull 이 새로 쓴다 — 올리지 못한 것만 알린다.
      for (const line of heldSidecarLines(
        (pullResult.heldSidecars ?? []).filter(
          (path) => !(pushResult.schemaEdits ?? []).some((edit) => edit.path === path),
        ),
      )) {
        console.log(`  ${line}`);
      }
      for (const line of heldBaseLines(
        (pullResult.heldBases ?? []).filter(
          (path) => !(pushResult.viewEdits ?? []).some((edit) => edit.path === path),
        ),
      )) {
        console.log(`  ${line}`);
      }
      if (pullResult.remoteScan) {
        for (const line of remoteScanLines(pullResult.remoteScan)) console.log(`  ${line}`);
      }

      if (options.dryRun) {
        const planned = plannedConflictLines(
          result.conflicts.map((conflict) => conflict.syncRecord.obsidianPath),
        );
        if (planned.length > 0) console.log("");
        for (const line of planned) console.log(`  ${line}`);
      } else if (result.conflicts.length > 0) {
        console.log(
          `\n  ${icons.conflict} ${chalk.magenta(`${result.conflicts.length} conflicts`)} — run ${chalk.cyan("nobsi resolve")}`,
        );
      }

      if (pullFailed + pushFailed > 0) {
        console.log("");
        for (const f of pullResult.failed) failedItem(f.path, f.error, "▼");
        for (const f of pushResult.failed) failedItem(f.path, f.error, "▲");
        process.exitCode = 1;
      }
      await askUserBaseFilterFixes(orchestrator, options);
    } finally {
      stateDb.close();
    }
  });
