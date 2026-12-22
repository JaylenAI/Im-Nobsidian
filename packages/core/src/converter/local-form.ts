import { opensAsFrontmatter } from "../utils/frontmatter.js";
import { codeLineMask, indentedCodeLineMask } from "../utils/md-regions.js";
import { alignLines } from "../utils/line-diff.js";
import { alignNoteLines } from "./comments.js";
import { continuesListParagraph } from "./lazy-continuation.js";
import { bookmarkLinks } from "./bookmark.js";
import { meetingNotesText } from "./meeting-notes.js";
import { keepLocalCode } from "./old-code.js";
import { keepLocalQuotes } from "./old-quotes.js";
import { CONTAINER_TAG_RULE, lintRenderedMarkdown } from "../audit/render.js";

/**
 * 받은 글에서 Notion 에 같은 모양으로 올라가는 자리를 로컬 노트의 표기로 되돌린다(F-06 · S-30).
 *
 * Notion 에 자리가 없는 표기는 받으면 정준형으로 바뀐다 — 콜아웃 접힘(`+` · `-`)과 종류 별칭(`faq`),
 * `<details>` · `<mark>`, frontmatter 의 목록 모양, 빈 줄 배치, 파일 끝 줄바꿈. 그대로 쓰면 Notion 에서 한
 * 줄만 고쳐도 pull 이 노트 전체를 다시 쓰고, 접어 둔 콜아웃이 모두 펼쳐진다.
 *
 * 되돌린 노트는 push 가 보낼 꼴(`sent`)이 받은 노트와 같아야 한다 — 그래야 Notion 에 있는 것을 잃지
 * 않는다. 노트를 블록(빈 줄로 가른 줄 묶음 — frontmatter · 코드 펜스는 통째로)으로 나눠 로컬 노트와
 * 맞추고, 다른 자리를 로컬 글로 바꿔 본 뒤 보낼 꼴이 그대로일 때만 남긴다. 그래도 안 되는 블록 묶음은
 * 블록 · 줄 단위로 좁혀 본다 — Notion 에서 고친 블록 · 줄만 받은 글이다. 바꿔 보는 횟수는
 * {@link TRIAL_LIMIT} 까지, 긴 노트는 {@link TRIAL_LINE_LIMIT} 이 정한 만큼이다 — 넘으면 남은 자리는 받은
 * 글 그대로다.
 *
 * 보낼 꼴이 같아도 Notion 이 정하는 북마크 링크({@link bookmarkLinks})나 Obsidian 이 Notion 과 다르게 읽는 줄이
 * 다르면 받은 글을 쓴다({@link misreadLines}).
 * 빈 줄은 Notion 이 버려 보낼 꼴이 같은데, Obsidian 에서는 그 빈 줄이 블록을 가른다. 옛 pull 이 그렇게 써 둔
 * 노트가 받을 때마다 로컬 글로 남아 계속 다르게 보였다.
 * Obsidian 에서 깨져 보이는 줄({@link brokenLines})이 다를 때도 받은 글을 쓴다.
 * 회의록 콜아웃의 글({@link meetingNotesText})은 보내지 않아 보낼 꼴이 늘 같다 — 다르면 Notion 의 글(받은 글)을 쓴다.
 *
 * 예전 push 가 조각낸 인용({@link keepLocalQuotes})과 바꿔 올린 인라인 코드({@link keepLocalCode})는 먼저 로컬
 * 표기로 바꿔 놓고 견준다.
 *
 * @param sent 노트를 push 가 보낼 꼴로 — 같은 꼴이면 Notion 에서 같다.
 */
export function restoreLocalForm(
  received: string,
  local: string,
  sentForm: (note: string) => string,
): string {
  const sent = (note: string) =>
    `${sentForm(note)}\n${misreadLines(note)}\n${bookmarkLinks(note)}\n${brokenLines(note)}\n${meetingNotesText(note)}`;
  // 받은 글은 LF 다 — CRLF 노트도 받으면 LF 로 쓰인다.
  const note = received.includes("\r") ? local : local.replace(/\r\n/g, "\n");
  const pulled = keepLocalCode(keepLocalQuotes(received, note, sentForm), note);
  if (note === pulled) return pulled;

  const target = sent(pulled);
  if (sent(note) === target) return note;
  // 구분선으로 시작하는 본문 앞의 빈 줄(`FrontmatterGenerator`)은 지우지 않는다 — 지우면 그 아래 글이 속성이 된다.
  const guarded = (text: string, form = sent(text)) => `${opensAsFrontmatter(text)}\n${form}`;

  const { slots, spots } = alignBlocks(splitBlocks(note), splitBlocks(pulled), sentForm);
  const lines = Math.max(note.split("\n").length, pulled.split("\n").length);
  const limit = Math.min(TRIAL_LIMIT, Math.floor(TRIAL_LINE_LIMIT / lines));
  const trial = new Trial(guarded, guarded(pulled, target), slots, limit - 2);
  // 모두 로컬 글로 바꾼 노트는 위에서 봤다.
  const failed = trial.bisect(spots, (group, local) => {
    for (const spot of group) trial.slots[spot.slot] = [...(local ? spot.local : spot.pulled)];
  });
  // 혼자서도 안 되는 블록 묶음에는 Notion 에서 고친 블록이 있다 — 그 블록 · 줄만 받은 글로 남긴다.
  for (const { slot, run } of failed) {
    if (run) trial.refine(run.local, run.pulled, (lines) => trial.put(slot, lines));
  }
  return render(trial.slots);
}

/**
 * Obsidian 이 Notion 과 다르게 읽는 줄들 — 빈 줄 뒤 네 칸 들여쓴 줄(Notion 은 앞 블록의 자식, Obsidian 은
 * 들여쓴 코드 — C5)과 목록에서 더 깊은 항목 바로 뒤의 얕은 글 줄(Notion 은 얕은 항목의 자식, Obsidian 은
 * 앞 항목 문단에 이어 붙임 — C3). frontmatter 는 보지 않는다.
 */
function misreadLines(note: string): string {
  const lines = note.split("\n");
  const code = indentedCodeLineMask(note);
  const fence = codeLineMask(note);
  const frontmatterEnd =
    lines[0] === DELIMITER_LINE ? lines.findIndex((l, i) => i > 0 && l === DELIMITER_LINE) : -1;
  const joins = (i: number) =>
    i > frontmatterEnd + 1 &&
    !fence[i] &&
    !fence[i - 1] &&
    continuesListParagraph(lines[i - 1]!, lines[i]!);
  return lines.filter((_, i) => code[i] || joins(i)).join("\n");
}

/**
 * Obsidian 에서 깨져 보이는 줄들 — 렌더 감사({@link lintRenderedMarkdown})가 짚은 줄. 옛 pull 이 남긴 원시
 * `<embed>…</embed>` · 탭 블록 안 빈 줄 뒤의 코드 상자는 push 가 받은 글과 같은 꼴로 보낸다. 그래서 고친 변환기로
 * 다시 그려도(`pull --rerender`) 로컬 글이 남았다(2026-10-21 실볼트 사본 · 임베드 5노트 · 탭 6노트).
 * 컨테이너 태그(③)는 사용자가 적는 HTML(`<details>`)이라 되살릴 로컬 표기로 둔다.
 */
function brokenLines(note: string): string {
  const lines = note.split("\n");
  return lintRenderedMarkdown(note)
    .filter((finding) => finding.code !== CONTAINER_TAG_RULE)
    .map((finding) => `${finding.code}${lines[finding.line - 1]}`)
    .join("\n");
}

/** 노트 하나에서 보낼 꼴을 만들어 보는 횟수 상한 — 한 번마다 노트 전체를 push 의 눈으로 본다. */
const TRIAL_LIMIT = 64;
/**
 * 보낼 꼴을 만들어 보는 노트 줄 수의 합 상한 — 긴 노트는 그만큼 덜 바꿔 본다. 한 번에 줄마다 약 4µs 라
 * (2026-10-04 실볼트 실측: 10,459줄 노트 한 번 42ms) 노트 하나가 pull 을 0.5초 넘게 붙잡지 않는다.
 */
const TRIAL_LINE_LIMIT = 100_000;

/** 블록 — 빈 줄로 가른 줄 묶음과 그 앞의 빈 줄. */
interface Block {
  readonly gap: readonly string[];
  readonly lines: readonly string[];
  /** 맞출 때 견주는 글 — 앞의 빈 줄은 빼고. */
  readonly text: string;
}

interface Blocks {
  readonly blocks: readonly Block[];
  /** 마지막 블록 뒤의 줄 — 빈 줄과 끝 줄바꿈. */
  readonly tail: readonly string[];
}

/** 공백뿐인 줄 — 블록을 가른다. 인용 안의 빈 줄(`>`)은 콜아웃의 일부다. */
const BLANK_LINE_RE = /^[ \t]*$/;
/** frontmatter 를 여닫는 줄 — `splitFrontmatter` 와 같다. */
const DELIMITER_LINE = "---";

/** 노트를 블록으로 — frontmatter 와 코드 펜스는 안의 빈 줄에서 가르지 않는다. */
function splitBlocks(text: string): Blocks {
  const lines = text.split("\n");
  const inCode = codeLineMask(text);
  const frontmatterEnd =
    lines[0] === DELIMITER_LINE ? lines.findIndex((l, i) => i > 0 && l === DELIMITER_LINE) : -1;
  const blocks: Block[] = [];
  let gap: string[] = [];
  let current: string[] | null = null;
  const flush = () => {
    if (current === null) return;
    blocks.push({ gap, lines: current, text: current.join("\n") });
    gap = [];
    current = null;
  };
  lines.forEach((line, i) => {
    if (i > frontmatterEnd && !inCode[i] && BLANK_LINE_RE.test(line)) {
      flush();
      gap.push(line);
      return;
    }
    (current ??= []).push(line);
    if (i === frontmatterEnd) flush();
  });
  flush();
  return { blocks, tail: gap };
}

function linesOf(blocks: readonly Block[]): string[] {
  return blocks.flatMap((block) => [...block.gap, ...block.lines]);
}

function render(slots: readonly (readonly string[])[]): string {
  return slots.flat().join("\n");
}

/** 받은 글 대신 로컬 글을 넣어 볼 자리. */
interface Spot {
  readonly slot: number;
  readonly local: readonly string[];
  readonly pulled: readonly string[];
  /** 블록 묶음이 다른 자리 — 통째로 안 되면 좁혀 본다. 블록 앞 빈 줄 · 끝 자리는 없다. */
  readonly run?: { readonly local: readonly Block[]; readonly pulled: readonly Block[] };
}

/**
 * 받은 노트를 자리(slot)로 — 같은 블록, 그 앞의 빈 줄, 다른 블록 묶음, 끝. 자리는 처음에 받은 글이고,
 * 로컬 글과 다른 자리마다 넣어 볼 로컬 글(spot)을 단다.
 */
function alignBlocks(
  local: Blocks,
  pulled: Blocks,
  sentForm: (note: string) => string,
): { slots: string[][]; spots: Spot[] } {
  const slots: string[][] = [];
  const spots: Spot[] = [];
  const offer = (
    pulledLines: readonly string[],
    localLines: readonly string[],
    run?: Spot["run"],
  ) => {
    slots.push([...pulledLines]);
    if (sameLines(pulledLines, localLines)) return;
    const slot = slots.length - 1;
    spots.push({ slot, local: localLines, pulled: pulledLines, ...(run ? { run } : {}) });
  };

  const l = local.blocks;
  const p = pulled.blocks;
  forEachRun(
    l.map((b) => b.text),
    p.map((b) => b.text),
    (i, j) => {
      offer(p[j]!.gap, l[i]!.gap);
      slots.push([...p[j]!.lines]);
    },
    (i, nextI, j, nextJ) => {
      const own = l.slice(i, nextI);
      const theirs = p.slice(j, nextJ);
      const offerRun = (local: readonly Block[], pulled: readonly Block[]) =>
        offer(linesOf(pulled), linesOf(local), { local, pulled });
      // 블록 수가 다르면 앞에서부터 짝지을 수 없다 — 보낼 꼴이 같은 블록끼리 먼저 짝짓는다.
      const keys =
        own.length !== theirs.length && own.length > 0 && theirs.length > 0
          ? blockKeys([...own, ...theirs], sentForm)
          : null;
      if (!keys) return offerRun(own, theirs);
      forEachRun(
        keys.slice(0, own.length),
        keys.slice(own.length),
        (a, b) => offerRun([own[a]!], [theirs[b]!]),
        (a, nextA, b, nextB) => offerRun(own.slice(a, nextA), theirs.slice(b, nextB)),
      );
    },
  );
  offer(pulled.tail, local.tail);
  return { slots, spots };
}

/** 견줄 블록 사이에 두는 문단 — 보낼 꼴을 블록마다 가른다. */
const BLOCK_SEPARATOR = "imnblockbreak";

/** 블록마다 보낼 꼴 — 한 번에 보내 보고 가른다. 갈리지 않으면 null. 글이 없는 블록은 서로 짝짓지 않는다. */
function blockKeys(blocks: readonly Block[], sentForm: (note: string) => string): string[] | null {
  const between = `\n\n${BLOCK_SEPARATOR}\n\n`;
  const note = between + blocks.map((block) => block.text).join(between) + between;
  const keys = sentForm(note).split(BLOCK_SEPARATOR).slice(1, -1);
  if (keys.length !== blocks.length) return null;
  return keys.map((key, i) => (/^(?:\\n|\s)*$/.test(key) ? `empty ${i}` : key));
}

/**
 * 두 목록을 맞춰 차례대로 — 같은 짝은 `same(i, j)`, 그 사이의 다른 묶음은 `changed(i, nextI, j, nextJ)`
 * (`[i, nextI)` 와 `[j, nextJ)`, 한쪽은 비어 있을 수 있다).
 */
function forEachRun(
  local: readonly string[],
  pulled: readonly string[],
  same: (i: number, j: number) => void,
  changed: (i: number, nextI: number, j: number, nextJ: number) => void,
): void {
  const match = alignLines(local, pulled);
  let i = 0;
  let j = 0;
  while (i < local.length || j < pulled.length) {
    if (i < local.length && match[i] === j) {
      same(i++, j++);
      continue;
    }
    let nextI = i;
    while (nextI < local.length && match[nextI] === -1) nextI++;
    const nextJ = nextI < local.length ? match[nextI]! : pulled.length;
    changed(i, nextI, j, nextJ);
    i = nextI;
    j = nextJ;
  }
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, k) => line === b[k]);
}

/**
 * 두 줄 묶음을 조각으로 — 고친 줄로 볼 만큼 비슷한 줄끼리 짝짓고({@link alignNoteLines}), 그 사이는 글 줄 수가 같으면
 * 글 줄끼리(그 앞의 빈 줄과 함께), 다르면 앞에서부터 한 줄씩 짝짓는다. 남는 줄은 한쪽만의 조각이다 — 콜아웃 속 문단 경계(`>`)처럼 로컬에만 있는 줄도 Notion 에서
 * 고친 이웃 줄과 따로 넣어 본다. 다만 로컬에만 남는 줄이 여럿이면 한 조각으로 묶는다 — Notion 에서 함께 지운
 * 줄(문단과 그 앞 빈 줄)을 따로 넣어 보면 보낼 꼴을 바꾸지 않는 빈 줄만 되살아나 빈 줄이 는다.
 *
 * @param separates 받은 줄 `j` 가 남겨야 하는 빈 줄인가({@link separatingBlanks}).
 */
function pieces(
  local: readonly string[],
  pulled: readonly string[],
  separates: (j: number) => boolean,
): Array<readonly [own: readonly string[], theirs: readonly string[]]> {
  const { match } = alignNoteLines(local, pulled);
  const out: Array<readonly [readonly string[], readonly string[]]> = [];
  let pending: string[] = [];
  let j = 0;
  const zip = (to: number) => {
    const theirs = pulled.slice(j, to);
    const own = filledSegments(pending);
    const received = filledSegments(theirs);
    if (own.length > 0 && own.length === received.length) {
      let at = j;
      received.forEach((segment, k) => {
        const kept = segment.slice(0, -1).filter((_, b) => separates(at + b));
        const chosen = own[k]!.length > 1 ? own[k]! : [...kept, ...own[k]!];
        out.push([chosen, segment]);
        at += segment.length;
      });
      pending = pending.slice(own.flat().length);
      j = at;
      return zip(to);
    }
    const paired = Math.min(pending.length, theirs.length);
    for (let k = 0; k < paired; k++) out.push([[pending[k]!], [theirs[k]!]]);
    if (pending.length > paired) out.push([pending.slice(paired), []]);
    for (let k = paired; k < theirs.length; k++) {
      out.push([separates(j + k) ? [theirs[k]!] : [], [theirs[k]!]]);
    }
    pending = [];
    j = to;
  };
  local.forEach((line, i) => {
    const at = match[i]!;
    if (at < 0) {
      pending.push(line);
      return;
    }
    zip(at);
    out.push([[line], [pulled[at]!]]);
    j = at + 1;
  });
  zip(pulled.length);
  return out;
}

/** 글 줄마다 그 앞의 빈 줄까지 한 조각 — 마지막 글 줄 뒤의 빈 줄은 뺀다. */
function filledSegments(lines: readonly string[]): string[][] {
  const segments: string[][] = [];
  let segment: string[] = [];
  for (const line of lines) {
    segment.push(line);
    if (BLANK_LINE_RE.test(line)) continue;
    segments.push(segment);
    segment = [];
  }
  return segments;
}

/**
 * 받은 글에만 있는 빈 줄 가운데 지우면 안 되는 것 — 앞뒤 글이 로컬 노트에서 붙어 있던 두 줄이 아니면 남긴다.
 *
 * Notion 은 빈 줄을 버려 지워도 보낼 꼴이 같다. 예전에는 그래서 늘 지웠다 — Notion 에서 문단을 고치고 그 아래 새 문단을
 * 쓰면 볼트에서 둘이 한 문단으로 붙고, 새 구분선은 앞 문단을 제목으로 만들었다(P30).
 */
function separatingBlanks(local: readonly string[], pulled: readonly string[]): boolean[] {
  const { match } = alignNoteLines(local, pulled);
  /** 받은 줄마다 짝인 로컬 줄. */
  const from = new Map(match.flatMap((j, i) => (j >= 0 ? [[j, i] as const] : [])));
  const filled = pulled.flatMap((line, j) => (BLANK_LINE_RE.test(line) ? [] : [j]));
  let next = 0;
  return pulled.map((line, j) => {
    if (!BLANK_LINE_RE.test(line)) return false;
    while (next < filled.length && filled[next]! < j) next++;
    const before = from.get(filled[next - 1] ?? -1);
    const after = from.get(filled[next] ?? -1);
    return before === undefined || after !== before + 1;
  });
}

/** 이웃한 블록 줄 조각(번호가 2 씩 는다)을 처음과 끝으로 묶는다. */
function adjacentPairs(parts: readonly number[]): Array<[from: number, to: number]> {
  const runs: Array<[number, number]> = [];
  for (const k of [...parts].sort((a, b) => a - b)) {
    const last = runs[runs.length - 1];
    if (last && last[1] + 2 === k) last[1] = k;
    else runs.push([k, k]);
  }
  return runs;
}

/** 넣어 볼 줄 — 맞으면 남기고 true, 아니면 되돌리고 false. */
type Put = (lines: readonly string[]) => boolean;

/** 자리를 바꿔 보고 보낼 꼴이 그대로인지 보는 일 — 횟수를 센다. */
class Trial {
  constructor(
    private readonly sent: (note: string) => string,
    private readonly target: string,
    readonly slots: string[][],
    private budget: number,
  ) {}

  /** 지금 자리들로 쓴 노트가 받은 노트와 같은 꼴인가. 횟수를 다 썼으면 아니다. */
  private fits(): boolean {
    if (this.budget <= 0) return false;
    this.budget--;
    return this.sent(render(this.slots)) === this.target;
  }

  /** 자리 하나를 `lines` 로 바꿔 본다 — 맞으면 남기고, 아니면 되돌린다. */
  put(slot: number, lines: readonly string[]): boolean {
    const saved = this.slots[slot]!;
    this.slots[slot] = [...lines];
    if (this.fits()) return true;
    this.slots[slot] = saved;
    return false;
  }

  /**
   * 여러 자리를 한 번에 로컬 글로 바꿔 보고, 안 되면 반씩 나눠 다시 본다 — Notion 에서 고친 자리는 보통
   * 한두 곳이라, 자리가 많아도 몇 번 만에 가려진다. 혼자서도 안 되는 자리를 돌려준다.
   *
   * @param swap 자리들을 로컬 글(true) · 받은 글(false)로.
   * @param check 지금 모양이 맞는가 — 기본은 노트 전체를 본다.
   * @param tried 모두 바꾼 모양은 이미 봤다.
   */
  bisect<T>(
    items: readonly T[],
    swap: (group: readonly T[], local: boolean) => void,
    check: () => boolean = () => this.fits(),
    tried = true,
  ): T[] {
    const failed: T[] = [];
    const visit = (group: readonly T[], seen: boolean) => {
      if (group.length === 0) return;
      if (!seen) {
        swap(group, true);
        if (check()) return;
        swap(group, false);
      }
      if (group.length === 1 || this.budget <= 0) {
        failed.push(...group);
        return;
      }
      const half = group.length >> 1;
      visit(group.slice(0, half), false);
      visit(group.slice(half), false);
    };
    visit(items, tried);
    return failed;
  }

  /**
   * 통째로는 안 되는 블록 묶음을 좁혀 본다 — Notion 에서 고친 블록 · 줄만 받은 글로 남긴다. 블록 수가 같으면
   * 블록끼리 짝지어 보고, 다르면 앞에서부터 · 뒤에서부터 맞는 블록 묶음을 떼어 본다. 그래도 안 되는 자리는
   * 줄 단위로. 남긴 줄을 돌려준다.
   *
   * @param put 이 묶음 자리에 넣어 볼 줄 — 바깥에서 뗀 앞뒤 블록은 put 이 붙인다.
   * @param whole 묶음을 통째로 넣어 볼까 — 처음 부를 때는 이미 해 봤다.
   */
  refine(local: readonly Block[], pulled: readonly Block[], put: Put, whole = false): string[] {
    if (whole && put(linesOf(local))) return linesOf(local);
    const n = local.length;
    const m = pulled.length;
    if (n === 0 || m === 0 || this.budget <= 0) return linesOf(pulled);
    if (n === m) return this.refinePairs(local, pulled, put);
    return this.refineEnds(local, pulled, put);
  }

  /**
   * 블록 수가 같은 묶음 — 블록끼리 짝지어, 블록 앞 빈 줄과 블록 줄을 따로 한꺼번에 · 반씩 넣어 본다. 빈 줄
   * 배치는 그 블록을 Notion 에서 고쳤어도 되살린다. 안 되는 블록 줄은 줄 단위로.
   */
  private refinePairs(local: readonly Block[], pulled: readonly Block[], put: Put): string[] {
    // 블록 k 의 앞 빈 줄은 2k, 줄은 2k+1 번째 조각이다.
    const parts = (blocks: readonly Block[]) => blocks.flatMap((b) => [b.gap, b.lines]);
    const own = parts(local);
    const theirs = parts(pulled);
    const chosen = theirs.map((lines) => [...lines]);
    const differs = own.flatMap((lines, k) => (sameLines(lines, theirs[k]!) ? [] : [k]));
    const failed = this.bisect(
      differs,
      (group, useLocal) => {
        for (const k of group) chosen[k] = [...(useLocal ? own : theirs)[k]!];
      },
      () => put(chosen.flat()),
    );
    // 잇단 블록이 함께 안 되면 짝이 어긋났을 수 있다 — Notion 에서 더한 블록과 볼트의 블록이 짝지어지면 고치지 않은
    // 블록까지 받은 글로 남는다. 묶어서 줄끼리 다시 맞춘다.
    for (const [from, to] of adjacentPairs(failed.filter((k) => k % 2 === 1))) {
      if (this.budget <= 0) break;
      const received = chosen.slice(from, to + 1);
      this.refineLines(own.slice(from, to + 1).flat(), received.flat(), (lines) => {
        const saved = chosen.slice(from, to + 1);
        chosen.splice(from, saved.length, [...lines], ...saved.slice(1).map(() => []));
        if (put(chosen.flat())) return true;
        chosen.splice(from, saved.length, ...saved);
        return false;
      });
    }
    return chosen.flat();
  }

  /**
   * 블록 수가 다른 묶음 — 앞에서부터 · 뒤에서부터 맞는 블록 묶음을 찾아 떼고 남은 묶음을 다시 좁힌다.
   * `<details>` 는 빈 줄로 블록이 갈려 받은 토글 콜아웃 하나와 블록 수가 다르다.
   */
  private refineEnds(local: readonly Block[], pulled: readonly Block[], put: Put): string[] {
    const n = local.length;
    const m = pulled.length;
    for (let i = 1; i <= n && this.budget > 0; i++) {
      for (let j = 1; j <= m && this.budget > 0; j++) {
        if (i === n && j === m) continue;
        const head = linesOf(local.slice(0, i));
        if (!put([...head, ...linesOf(pulled.slice(j))])) continue;
        const rest = this.refine(
          local.slice(i),
          pulled.slice(j),
          (lines) => put([...head, ...lines]),
          true,
        );
        return [...head, ...rest];
      }
    }
    for (let i = 1; i <= n && this.budget > 0; i++) {
      for (let j = 1; j <= m && this.budget > 0; j++) {
        if (i === n && j === m) continue;
        const tail = linesOf(local.slice(n - i));
        if (!put([...linesOf(pulled.slice(0, m - j)), ...tail])) continue;
        const rest = this.refine(
          local.slice(0, n - i),
          pulled.slice(0, m - j),
          (lines) => put([...lines, ...tail]),
          true,
        );
        return [...rest, ...tail];
      }
    }
    return this.refineLines(linesOf(local), linesOf(pulled), put);
  }

  /**
   * 줄 단위로 — 조각({@link pieces})으로 갈라 로컬 줄을 넣어 본다. 콜아웃 머리줄의 접힘과
   * Notion 에서 고친 본문 줄이 이어져 있어도 머리줄은 되살린다. 묶음 전체는 부르는 쪽이 봤다.
   */
  private refineLines(local: readonly string[], pulled: readonly string[], put: Put): string[] {
    const chosen: string[][] = [];
    const spots: Array<{
      readonly index: number;
      readonly local: readonly string[];
      readonly pulled: readonly string[];
    }> = [];
    const separates = separatingBlanks(local, pulled);
    for (const [own, theirs] of pieces(local, pulled, (j) => separates[j]!)) {
      chosen.push([...theirs]);
      if (!sameLines(own, theirs)) {
        spots.push({ index: chosen.length - 1, local: own, pulled: theirs });
      }
    }
    this.bisect(
      spots,
      (group, useLocal) => {
        for (const spot of group) {
          chosen[spot.index] = [...(useLocal ? spot.local : spot.pulled)];
        }
      },
      () => put(chosen.flat()),
    );
    return chosen.flat();
  }
}
