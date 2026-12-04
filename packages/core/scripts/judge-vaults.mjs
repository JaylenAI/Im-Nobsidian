#!/usr/bin/env node
/**
 * 두 볼트 판정기(P29) — 원래 볼트와, 같은 Notion 을 처음 받은 새 볼트가 같은지 파일마다 바이트로 견준다.
 *
 * 판정 규칙(API 한계 목록)은 `src/audit/vault-judge.ts` 에 있다. 설명하지 못한 차이 · 한쪽에만 있는 파일이 하나라도
 * 있으면 종료코드 1.
 *
 * 견주지 않는 것: 이 도구 · Obsidian 의 설정과 상태(`.im-nobsidian` · `.obsidian` · `.trash` · `.git`) — 볼트마다 다른 것이
 * 맞다.
 *
 * 사용: node packages/core/scripts/judge-vaults.mjs <원래 볼트> <새 볼트> [--json] [--paths]
 *       --paths 면 다른 파일의 경로를 낸다 — 실데이터 볼트에는 쓰지 않는다(이름이 나간다). 기본은 개수만.
 *
 * 선행조건: `pnpm --filter @im-nobsidian/core build` (dist 에서 import).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { judgeVaults, VAULT_API_LIMITS, INTERNAL_DIR } from "../dist/index.js";

const SKIP_DIRS = new Set([INTERNAL_DIR, ".obsidian", ".trash", ".git"]);

function readVault(root, dir = root, out = new Map()) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!SKIP_DIRS.has(name)) readVault(root, full, out);
      continue;
    }
    out.set(relative(root, full).split(sep).join("/"), readFileSync(full));
  }
  return out;
}

const args = process.argv.slice(2);
const [original, fresh] = args.filter((x) => !x.startsWith("--"));
if (!original || !fresh) {
  console.error("사용: judge-vaults.mjs <원래 볼트> <새 볼트> [--json] [--paths]");
  process.exit(2);
}
const r = judgeVaults(readVault(original), readVault(fresh));
const showPaths = args.includes("--paths");
const list = (paths) => (showPaths ? paths : paths.length);
if (args.includes("--json")) {
  console.log(
    JSON.stringify({
      same: r.same,
      explained: Object.fromEntries(Object.entries(r.explained).map(([k, v]) => [k, list(v)])),
      unexplained: list(r.unexplained),
      onlyInOriginal: list(r.onlyInOriginal),
      onlyInFresh: list(r.onlyInFresh),
      verdict: r.pass ? "PASS" : "FAIL",
    }),
  );
} else {
  console.log(`같음 ${r.same}`);
  for (const limit of VAULT_API_LIMITS) {
    const hit = r.explained[limit.id];
    if (hit) console.log(`API 한계 ${limit.id} ${hit.length} — ${limit.reason}`);
  }
  console.log(
    `설명 못 한 차이 ${r.unexplained.length} · 원래에만 ${r.onlyInOriginal.length} · 새것에만 ${r.onlyInFresh.length}`,
  );
  if (showPaths) {
    for (const p of [...r.unexplained, ...r.onlyInOriginal, ...r.onlyInFresh])
      console.log(`  ${p}`);
  }
  console.log(r.pass ? "PASS" : "FAIL");
}
process.exit(r.pass ? 0 : 1);
