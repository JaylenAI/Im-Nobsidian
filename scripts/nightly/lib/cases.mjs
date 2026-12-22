/** 야간 회귀의 경우들 — 저마다 문제 목록을 돌려준다. 빈 목록이면 통과. */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { judgeVaults } from "../../../packages/core/dist/index.js";
import { childPages, createPage, notion, treeOf } from "./notion.mjs";
import { createVault, nobsi, notesOf, readNote, REPO, writeNotes } from "./cli.mjs";
import { SHAPES } from "./shapes.mjs";

const FIXTURES = join(REPO, "packages/core/tests/fixtures/obsidian");
const RACE_HOOK = join(REPO, "scripts/nightly/lib/race-hook.mjs");
/** 한 요청에 담을 수 있는 자식 블록 수(Notion 한도). */
const MAX_CHILDREN = 100;

const failedOf = (label, result) =>
  result.failed.length ? [`${label}: 실패 ${result.failed.length}건`] : [];
const quiet = (label, result) =>
  result.pull.churn + result.push.churn === 0
    ? []
    : [`${label}: 바뀐 것이 없는데 pull ${result.pull.churn} · push ${result.push.churn}`];

/** 첫 차이 — 앞쪽 줄과 함께. */
function firstDifference(before, after) {
  const at = before.findIndex((line, i) => line !== after[i]);
  const i = at === -1 ? before.length : at;
  return `${i + 1}째 블록 «${(before[i] ?? "없음").trim()}» → «${(after[i] ?? "없음").trim()}»`;
}

/** 블록 모양 왕복 — 블록 API 로 만든 페이지를 볼트로 받아, 그 노트로 새 페이지를 만들면 같은 블록이다. */
export async function shapes({ root, work, only }) {
  const unknown = only?.filter((name) => !(name in SHAPES)) ?? [];
  if (unknown.length) return [`모르는 모양: ${unknown.join(", ")}`];
  const chosen = Object.entries(SHAPES).filter(([name]) => !only || only.includes(name));
  const [source, copy] = [
    await createPage(root, "shapes 원본"),
    await createPage(root, "shapes 사본"),
  ];
  for (const [name, blocks] of chosen) {
    await createPage(source, name, blocks.slice(0, MAX_CHILDREN));
  }
  const received = await createVault(work, "shapes-a", source);
  const problems = failedOf("pull", nobsi(received, "pull"));
  const sender = await createVault(work, "shapes-b", copy);
  writeNotes(sender, notesOf(received));
  problems.push(...failedOf("push", nobsi(sender, "push")));
  const [originals, copies] = [await childPages(source), await childPages(copy)];
  for (const [name, id] of originals) {
    const before = await treeOf(id);
    const after = copies.has(name) ? await treeOf(copies.get(name)) : [];
    if (before.join("\n") !== after.join("\n")) {
      problems.push(`${name}: ${firstDifference(before, after)}`);
    }
  }
  problems.push(...quiet("sync", nobsi(received, "sync")));
  return problems;
}

/**
 * 시험 노트. `title` 이 파일 이름과 다르면 새 볼트의 파일 이름이 달라지므로(제목이 이름이 된다) 떼고, 지어낸 마커가 든
 * 노트는 뺀다.
 */
function corpus() {
  const notes = {};
  for (const name of readdirSync(FIXTURES)) {
    const content = readFileSync(join(FIXTURES, name), "utf8");
    if (!name.endsWith(".md") || content.includes(":unknown:")) continue;
    notes[name] = content.replace(/^title:.*\n/m, "");
  }
  return notes;
}

/** 두 볼트 — 만들고 고쳐 올려도 볼트의 글이 그대로고, 새 볼트가 받은 글이 같다. */
export async function vaults({ root, work }) {
  const page = await createPage(root, "vaults");
  const a = await createVault(work, "vault-a", page);
  writeNotes(a, corpus());
  const problems = failedOf("첫 push", nobsi(a, "push"));
  const edited = Object.fromEntries(
    Object.entries(notesOf(a)).map(([name, note]) => [name, `${note.trimEnd()}\n\n더한 끝 문단\n`]),
  );
  writeNotes(a, edited);
  problems.push(...failedOf("고친 push", nobsi(a, "push")));
  const synced = nobsi(a, "sync");
  problems.push(...failedOf("sync pull", synced.pull), ...failedOf("sync push", synced.push));
  const after = notesOf(a);
  const rewritten = Object.keys(edited).filter((name) => edited[name] !== after[name]);
  if (rewritten.length) problems.push(`sync 가 바꿔 쓴 노트: ${rewritten.join(", ")}`);
  problems.push(...quiet("다시 sync", nobsi(a, "sync")));

  const b = await createVault(work, "vault-b", page);
  problems.push(...failedOf("새 볼트 pull", nobsi(b, "pull")));
  const bytes = (vault) =>
    new Map(Object.entries(notesOf(vault)).map(([name, note]) => [name, Buffer.from(note)]));
  const judged = judgeVaults(bytes(a), bytes(b));
  if (!judged.pass) {
    const { unexplained, onlyInOriginal, onlyInFresh } = judged;
    problems.push(
      `새 볼트가 다름: ${[...unexplained, ...onlyInOriginal, ...onlyInFresh].join(", ")}`,
    );
  }
  problems.push(
    ...quiet("새 볼트 sync", nobsi(b, "sync")),
    ...quiet("원래 볼트 sync", nobsi(a, "sync")),
  );
  return problems;
}

/** push 하는 사이의 Notion 편집 — 어디에도 사라지지 않는다. */
export async function race({ root, work }) {
  const problems = [];
  const EDITS = {
    가운데: ["가운데 줄", "가운데 줄 노션에서"],
    끝: ["마지막 줄", "마지막 줄\n\n끝에 노션에서"],
  };
  for (const [where, edit] of Object.entries(EDITS)) {
    const page = await createPage(root, `race ${where}`);
    const vault = await createVault(work, `race-${where}`, page);
    writeNotes(vault, { "note.md": "첫 줄\n\n가운데 줄\n\n마지막 줄\n" });
    problems.push(...failedOf(where, nobsi(vault, "push")));
    writeNotes(vault, { "note.md": "첫 줄 볼트에서\n\n가운데 줄\n\n마지막 줄\n" });
    nobsi(vault, "push", {
      nodeArgs: ["--import", RACE_HOOK],
      env: { NIGHTLY_RACE: JSON.stringify(edit) },
    });
    nobsi(vault, "sync");
    const id = (await childPages(page)).get("note");
    const { markdown } = await notion("GET", `pages/${id}/markdown?markdown_version=v2`);
    if (!markdown.includes("노션에서")) problems.push(`${where}: Notion 에서 고친 글이 사라졌다`);
    if (!notesOf(vault)["note.md"].includes("볼트에서"))
      problems.push(`${where}: 볼트의 글이 사라졌다`);
  }
  return problems;
}

/** 흰 점 하나 — 올릴 그림. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
/** 이름이 같은 노트 둘 — 문단의 첫 낱말이 그 링크가 가야 할 노트다(Obsidian 1.12.4 가 여는 노트). */
const LINK_NOTE = [
  "뿌리 [글](노트.md)",
  "뿌리 [[노트]]",
  "뿌리 [**굵은** 글](노트.md#첫%20제목)",
  "이웃 [글](./노트.md)",
  "이웃 [[폴더/노트|별칭]]",
  "바깥 [앱](obsidian://open?vault=x) 와 [파일](docs/a.pdf) 와 [자리](#없는%20제목)",
].join("\n\n");

/** 링크와 목록 속 그림 — 두 방식 모두 Obsidian 이 여는 노트로 가고, 새 볼트가 적은 그대로 받는다. */
export async function links({ root, work }) {
  const problems = [];
  for (const [way, conversion] of Object.entries({
    markdown: {},
    block: { preferMarkdownApi: false },
  })) {
    const page = await createPage(root, `links ${way}`);
    const vault = await createVault(work, `links-${way}-a`, page, { conversion });
    writeNotes(vault, {
      "노트.md": "# 첫 제목\n\n뿌리의 노트\n",
      "폴더/노트.md": "폴더의 노트\n",
      "폴더/글.md": `${LINK_NOTE}\n`,
      "폴더/목록.md": "1. ![[그림.png]]\n2. 둘 ![[그림.png]]\n3. 셋\n",
      "폴더/그림.png": PNG,
    });
    problems.push(...failedOf(`${way} push`, nobsi(vault, "push")));
    problems.push(...quiet(`${way} sync`, nobsi(vault, "sync")));

    const top = await childPages(page);
    const folder = await childPages(top.get("폴더"));
    const targets = { 뿌리: top.get("노트"), 이웃: folder.get("노트") };
    for (const line of await treeOf(folder.get("글"))) {
      const target = targets[/^paragraph \W*(뿌리|이웃)/u.exec(line)?.[1]];
      if (target && !line.includes(target.replaceAll("-", ""))) {
        problems.push(`${way}: 다른 노트로 가는 링크 «${line}»`);
      }
    }
    const list = (await treeOf(folder.get("목록"))).map((line) => line.split(' "')[0]);
    const shape = ["numbered_list_item", "  image", "numbered_list_item", "  image"];
    if (shape.some((expected, i) => list[i]?.trimEnd() !== expected)) {
      problems.push(`${way}: 목록 밖의 그림 «${list.join(" / ")}»`);
    }

    const fresh = await createVault(work, `links-${way}-b`, page, { conversion });
    problems.push(...failedOf(`${way} 새 볼트 pull`, nobsi(fresh, "pull")));
    if (readNote(fresh, "폴더/글.md") !== `${LINK_NOTE}\n`) {
      problems.push(`${way}: 새 볼트가 받은 링크가 다르다`);
    }
    problems.push(...quiet(`${way} 새 볼트 sync`, nobsi(fresh, "sync")));
  }
  return problems;
}

/** 무작위 노트 — Notion 없이 도는 성질 시험을 많이. */
export async function random({ runs }) {
  const result = spawnSync("pnpm", ["exec", "vitest", "run", "tests/property"], {
    cwd: join(REPO, "packages/core"),
    encoding: "utf8",
    env: { ...process.env, PROPERTY_RUNS: String(runs) },
  });
  if (result.status === 0) return [];
  const lines = result.stdout.split("\n").filter((line) => /FAIL|seed:|Counterexample/.test(line));
  return lines.length ? [...new Set(lines)].map((line) => line.trim()) : ["시험이 돌지 않았다"];
}

export const CASES = { shapes, vaults, links, race, random };
