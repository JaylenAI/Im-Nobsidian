/** 임시 볼트와 실제 CLI — 사용자가 쓰는 그 빌드로 돈다. */
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ConfigManager } from "../../../packages/core/dist/index.js";

export const REPO = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const CLI = join(REPO, "packages/cli/dist/index.js");
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

function run(vault, args, nodeArgs = [], env = {}) {
  return spawnSync(process.execPath, [...nodeArgs, CLI, ...args], {
    cwd: vault,
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
    env: { ...process.env, ...env },
  });
}

/** 볼트 하나 — 토큰은 프로세스 인자로 넘기지 않는다(`ps` 에 보인다). */
export async function createVault(work, name, rootPageId, { conversion } = {}) {
  const vault = join(work, name);
  mkdirSync(vault, { recursive: true });
  const manager = new ConfigManager(vault);
  const config = await manager.init({ token: process.env.NOTION_TOKEN, rootPageId });
  if (conversion) {
    await manager.save({ ...config, conversion: { ...config.conversion, ...conversion } });
  }
  return vault;
}

/** 명령 하나를 `--json` 으로 — `{ created, updated, deleted, churn, failed, conflicts }`. sync 면 `pull` · `push` 로 나뉜다. */
export function nobsi(vault, command, { nodeArgs, env } = {}) {
  const result = run(vault, [command, "--json"], nodeArgs, env);
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(
      `${command} 이 JSON 을 내지 않았다(${result.status}): ${lastLines(result.stderr)}`,
    );
  }
}

const lastLines = (output) => output.trim().split("\n").slice(-3).join(" / ");

export const notesOf = (vault) =>
  Object.fromEntries(
    readdirSync(vault)
      .filter((name) => name.endsWith(".md"))
      .map((name) => [name, readFileSync(join(vault, name), "utf8")]),
  );

export const readNote = (vault, path) => readFileSync(join(vault, path), "utf8");

export function writeNotes(vault, notes) {
  for (const [path, content] of Object.entries(notes)) {
    mkdirSync(dirname(join(vault, path)), { recursive: true });
    writeFileSync(join(vault, path), content);
  }
}
