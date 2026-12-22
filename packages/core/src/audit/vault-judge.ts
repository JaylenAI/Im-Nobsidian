/**
 * 두 볼트 판정(P29) — 원래 볼트와, 같은 Notion 을 처음 받은 새 볼트가 같은가.
 *
 * 「Notion API 의 한계를 빼면 새 볼트도 원래 볼트와 같다」 를 기계로 판정한다. 파일마다 바이트로 견주고, 다른 파일은
 * {@link VAULT_API_LIMITS} 의 규칙 하나가 설명해야 한다. 설명하지 못한 차이 · 한쪽에만 있는 파일이 하나라도 있으면 실패.
 *
 * 파일 읽기는 부르는 쪽이 한다(`scripts/judge-vaults.mjs`) — 여기는 견주기만 한다(모바일 번들에도 Node 를 끌어들이지 않는다).
 */
import { mapOutsideCode } from "../utils/md-regions.js";
import { LookbehindRegExp, notAfter } from "../utils/lookbehind.js";
import { withoutMeetingNotes } from "../converter/meeting-notes.js";

/** API 한계 하나 — 원래 볼트의 글(`original`)과 새 볼트의 글(`fresh`)의 차이를 이 한계가 설명하는가. */
export interface VaultApiLimit {
  readonly id: string;
  /** 왜 맞출 수 없나 — 판정 결과에 그대로 낸다. */
  readonly reason: string;
  readonly explains: (original: string, fresh: string, path: string) => boolean;
}

/**
 * API 한계로 생기는 차이. 설명은 좁게 한다 — 그 한계가 바꾸는 부분만 다르고 나머지는 같아야 한다. 새 한계를 찾으면
 * 실측 근거와 함께 여기에 더한다.
 */
export const VAULT_API_LIMITS: readonly VaultApiLimit[] = [
  {
    id: "meeting-notes-body",
    reason:
      "회의록 내용은 API 로 쓸 수 없다 — 볼트에서 고친 회의록 콜아웃 글은 Notion 에 가지 않는다",
    explains: (original, fresh) => withoutMeetingNotes(original) === withoutMeetingNotes(fresh),
  },
  {
    id: "base-property-order",
    reason: "DB 속성 차례는 API 가 주지 않는다 — `.base` 의 줄 차례만 다를 수 있다",
    explains: (original, fresh, path) => path.endsWith(".base") && sameLines(original, fresh),
  },
  {
    id: "emphasis-mark",
    reason:
      "강조의 표기는 Notion 에 남지 않는다 — `_글_` 은 `*글*` 로, `__글__` 은 `**글**` 로 돌아온다",
    explains: (original, fresh) => starEmphasis(original) === fresh,
  },
];

/** 밑줄로 적은 강조를 별표로 — 코드 밖만. Notion 이 돌려주는 표기다(2026-12-22 실측). */
function starEmphasis(note: string): string {
  return mapOutsideCode(note, (text) =>
    text.replace(UNDERSCORE_EMPHASIS_RE, (_m, bar: string, body: string) => {
      const stars = "*".repeat(bar.length);
      return `${stars}${body}${stars}`;
    }),
  );
}

/** 낱말 속 밑줄(`a_b_c`) · escape 한 밑줄은 강조가 아니다. */
const UNDERSCORE_EMPHASIS_RE = new LookbehindRegExp(
  /(_{1,3})(?=[^\s_])([^_\n]*[^\s_\\])\1(?![\p{L}\p{N}_])/gu,
  undefined,
  notAfter(/[\p{L}\p{N}_\\]/u),
);

function sameLines(a: string, b: string): boolean {
  const sorted = (s: string) => s.split("\n").sort().join("\n");
  return sorted(a) === sorted(b);
}

export interface VaultJudgement {
  readonly same: number;
  /** 한계 id → 그 한계가 설명한 파일. */
  readonly explained: Readonly<Record<string, readonly string[]>>;
  readonly unexplained: readonly string[];
  readonly onlyInOriginal: readonly string[];
  readonly onlyInFresh: readonly string[];
  readonly pass: boolean;
}

/**
 * 두 볼트의 파일(볼트 안 경로 → 내용)을 견준다.
 * @param limits 기본은 {@link VAULT_API_LIMITS}.
 */
export function judgeVaults(
  original: ReadonlyMap<string, Uint8Array>,
  fresh: ReadonlyMap<string, Uint8Array>,
  limits: readonly VaultApiLimit[] = VAULT_API_LIMITS,
): VaultJudgement {
  const decoder = new TextDecoder();
  let same = 0;
  const explained: Record<string, string[]> = {};
  const unexplained: string[] = [];
  const onlyInOriginal: string[] = [];
  for (const [path, a] of original) {
    const b = fresh.get(path);
    if (b === undefined) {
      onlyInOriginal.push(path);
      continue;
    }
    if (equalBytes(a, b)) {
      same++;
      continue;
    }
    const textA = decoder.decode(a);
    const textB = decoder.decode(b);
    const limit = limits.find((l) => l.explains(textA, textB, path));
    if (limit) (explained[limit.id] ??= []).push(path);
    else unexplained.push(path);
  }
  const onlyInFresh = [...fresh.keys()].filter((path) => !original.has(path));
  return {
    same,
    explained,
    unexplained,
    onlyInOriginal,
    onlyInFresh,
    pass: unexplained.length + onlyInOriginal.length + onlyInFresh.length === 0,
  };
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
