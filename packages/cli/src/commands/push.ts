import { Command } from "commander";
import { ConfigManager, StateDB, NotionClient, SyncOrchestrator } from "@im-nobsidian/core";
import {
  header,
  operationIcon,
  operationLabel,
  progress,
  summary,
  duration,
  overLimitSkipLines,
  readOnlySkipLines,
  unsentDeletionLines,
  renamedPropertyLines,
  schemaEditLines,
  viewEditLines,
  placementChangeLines,
  databaseMoveLines,
  failedItem,
  dimText,
  completionHeader,
  failedCountText,
} from "../utils/format.js";
import { enableJsonMode, printJson, pushDbChangeCount, pushJson } from "../utils/json-output.js";
import { openVaultFs, vaultArgPath } from "../utils/vault.js";
import { askUserBaseFilterFixes } from "../utils/base-filter-prompt.js";

export const pushCommand = new Command("push")
  .description("로컬 변경사항을 Notion에 반영")
  .option("--dry-run", "실제 반영 없이 변경사항만 표시")
  .option("-p, --path <paths...>", "특정 경로만 push")
  .option("--json", "결과를 JSON 한 줄로 출력 (자동화용 — 로그는 stderr)")
  .option("-y, --yes", "직접 만든 .base 의 폴더 필터를 묻지 않고 고침 (비대화형/CI)")
  .action(async (options) => {
    const json = options.json === true;
    if (json) enableJsonMode();
    const cwd = process.cwd();
    const configManager = new ConfigManager(cwd);
    const config = await configManager.load();
    const stateDb = StateDB.open(configManager.dbPath);

    try {
      const client = NotionClient.fromConfig(config);
      const vaultFs = await openVaultFs(cwd, config.paths);
      const orchestrator = new SyncOrchestrator(config, stateDb, client, vaultFs);

      if (!json) {
        console.log(`\n${header("  Pushing to Notion...")}`);
        if (options.dryRun) console.log(dimText("  (dry-run mode)"));
        console.log("");
      }

      const result = await orchestrator.push({
        dryRun: options.dryRun,
        paths: options.path?.map((path: string) => vaultArgPath(path)),
        onProgress: json
          ? undefined
          : (current, total, item) => {
              // 보낼 것이 없던 노트 — 읽기 전용 속성만 고친 행. 결과의 경고가 알린다.
              if (item.unchanged) return;
              const icon = operationIcon(item.operation);
              const label = operationLabel(item.operation);
              const prog = progress(current, total);
              console.log(`  ${icon} ${item.path} ${prog} ${label}`);
            },
      });

      if (json) {
        printJson(pushJson(result));
        if (result.failed.length > 0) process.exitCode = 1;
        return;
      }

      const failedCount = result.failed.length;
      console.log(`\n  ${completionHeader("Push", failedCount)}`);
      console.log(
        `  ${summary(result.created, result.updated, result.deleted, result.moved, pushDbChangeCount(result), result.uploadedFiles)}  ${failedCountText(failedCount)}`,
      );
      if (result.createdDatabases) {
        console.log(`  ${options.dryRun ? "만들 DB" : "만든 DB"} ${result.createdDatabases}`);
      }
      console.log(`  ${duration(result.duration)}`);
      for (const line of renamedPropertyLines(result.renamedProperties, options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of schemaEditLines(result.schemaEdits, options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of viewEditLines(result.viewEdits, options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of placementChangeLines(result.placementChanges, options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of databaseMoveLines(result.databaseMoves, options.dryRun)) {
        console.log(`  ${line}`);
      }
      for (const line of readOnlySkipLines(result.readOnlySkipped, options.dryRun))
        console.log(`  ${line}`);
      for (const line of overLimitSkipLines(result.overLimitSkipped)) console.log(`  ${line}`);
      for (const line of unsentDeletionLines(result.unsentDeletions, options.dryRun)) {
        console.log(`  ${line}`);
      }

      if (failedCount > 0) {
        console.log("");
        for (const f of result.failed) {
          failedItem(f.path, f.error);
        }
        // 종료 코드까지 실패로 남긴다 — push 가 반쯤 실패한 걸 자동화가 성공으로 보면 안 된다.
        process.exitCode = 1;
      }
      await askUserBaseFilterFixes(orchestrator, options);
    } finally {
      stateDb.close();
    }
  });
