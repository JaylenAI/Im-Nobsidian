#!/usr/bin/env node
/**
 * 야간 회귀 — 실제 Notion 에서 만들고 · 고치고 · 받아 견준다. Notion 이 예고 없이 바꾼 마크다운 모양은 모킹한 시험에
 * 걸리지 않는다(2026-12-22: 색 있는 할 일이 든 노트의 push 가 400 이 됐는데 시험은 모두 초록이었다).
 *
 * 쓰는 곳은 스스로 만든 `__nightly_<시각>__` 페이지 하나뿐이고 끝나면 휴지통에 둔다. 볼트는 임시 폴더다.
 *
 * 사용: node scripts/nightly/run.mjs [경우…] [--keep] [--runs=10000] [--shapes=이름,…] [--report=파일]
 *       경우를 적지 않으면 모두. `--shapes` 는 모양 묶음을 골라 돈다. 하나라도 문제가 있으면 종료코드 1.
 * 환경: `.env` 의 NOTION_TOKEN · NOTION_ROOT_PAGE_ID(또는 NIGHTLY_PARENT_PAGE_ID — 그 아래에 페이지를 만든다)
 * 선행: pnpm build
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CASES } from "./lib/cases.mjs";
import { REPO } from "./lib/cli.mjs";
import { createPage, trashPage } from "./lib/notion.mjs";

const DEFAULT_RUNS = 10_000;

const args = process.argv.slice(2);
const option = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const names = args.filter((arg) => !arg.startsWith("--"));
const unknown = names.filter((name) => !(name in CASES));
if (unknown.length) {
  console.error(`모르는 경우: ${unknown.join(", ")} — ${Object.keys(CASES).join(" · ")}`);
  process.exit(2);
}

const envFile = join(REPO, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
const parent = process.env.NIGHTLY_PARENT_PAGE_ID ?? process.env.NOTION_ROOT_PAGE_ID;
if (!process.env.NOTION_TOKEN || !parent) {
  console.error("NOTION_TOKEN 과 NOTION_ROOT_PAGE_ID(또는 NIGHTLY_PARENT_PAGE_ID)가 있어야 한다.");
  process.exit(2);
}

const started = new Date();
const work = mkdtempSync(join(tmpdir(), "im-nobsidian-nightly-"));
const root = await createPage(parent, `__nightly_${started.toISOString().slice(0, 16)}__`);
const runs = Number(option("runs") ?? DEFAULT_RUNS);
const only = option("shapes")?.split(",");
const results = [];
try {
  for (const name of names.length ? names : Object.keys(CASES)) {
    const from = Date.now();
    let problems;
    try {
      problems = await CASES[name]({ root, work, runs, only });
    } catch (error) {
      problems = [`멈춤: ${error.message}`];
    }
    const seconds = Math.round((Date.now() - from) / 1_000);
    results.push({ name, seconds, problems });
    console.log(`${problems.length ? "✗" : "✓"} ${name} (${seconds}초)`);
    for (const problem of problems) console.log(`    ${problem}`);
  }
} finally {
  if (!args.includes("--keep")) {
    rmSync(work, { recursive: true, force: true });
    await trashPage(root).catch((error) =>
      console.error(`페이지를 치우지 못했다: ${error.message}`),
    );
  } else console.log(`볼트: ${work}`);
}

const pass = results.every((result) => result.problems.length === 0);
const report = option("report");
if (report) writeFileSync(report, `${JSON.stringify({ started, pass, results }, null, 2)}\n`);
console.log(pass ? "통과" : "문제 있음");
process.exit(pass ? 0 : 1);
