/**
 * 링크 글자가 가리키는 볼트 파일을 Obsidian 과 같게 고른다(ADR-075) — 노트 링크 · 첨부 임베드 · 링크 고치기가 함께 쓴다.
 *
 * 2026-12-22 Obsidian 1.12.4 의 `getFirstLinkpathDest` 로 잰 규칙. 위키링크와 마크다운 링크가 같다.
 * - `./` · `../` 로 시작하면 링크를 쓴 노트의 폴더 기준으로 그 경로 하나만 본다. `/` 로 시작하면 볼트 맨 위 기준이다
 * - 아니면 볼트 맨 위 기준으로 그 경로인 파일이 먼저다. 링크를 쓴 노트 옆에 같은 이름이 있어도 그렇다
 * - 없으면 그 경로로 끝나는 파일 — 노트의 폴더 안에 있는 것, 그다음 경로가 짧은 것
 * - 대소문자를 가리지 않는다. 대소문자만 다른 두 파일이면 글자가 같은 것을 고른다
 */

/** 폴더 — 볼트 맨 위면 `""`. */
function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

const baseNameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** 이름을 견줄 때 쓰는 꼴 — 한글은 NFC, 대소문자는 접는다. */
export function linkNameKey(path: string): string {
  return baseNameOf(path).normalize("NFC").toLowerCase();
}

const RELATIVE_LINK_RE = /^\.\.?\//;

/** `./` · `../` 를 노트 폴더 기준으로 푼 볼트 경로. 볼트 밖이면 null, 상대 꼴이 아니면 적은 그대로. */
export function resolveRelativeLink(link: string, sourcePath: string): string | null {
  if (!RELATIVE_LINK_RE.test(link)) return link;
  const out = folderOf(sourcePath).split("/").filter(Boolean);
  for (const segment of link.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") out.push(segment);
    else if (out.pop() === undefined) return null;
  }
  return out.join("/");
}

interface Candidate {
  readonly path: string;
  readonly exact: boolean;
  readonly near: boolean;
  readonly sameCase: boolean;
}

const first = (a: boolean, b: boolean): number => Number(b) - Number(a);

/** Obsidian 이 고르는 차례. 0 이면 Obsidian 도 먼저 색인한 것을 여는, 정할 수 없는 둘이다. */
function byPreference(a: Candidate, b: Candidate): number {
  return (
    first(a.exact, b.exact) ||
    first(a.near, b.near) ||
    a.path.length - b.path.length ||
    first(a.sameCase, b.sameCase)
  );
}

function candidatesOf(paths: readonly string[], link: string, sourcePath: string): Candidate[] {
  const resolved = resolveRelativeLink(link, sourcePath);
  if (resolved === null) return [];
  const only = RELATIVE_LINK_RE.test(link) || link.startsWith("/");
  const written = resolved.replace(/^\/+/, "").normalize("NFC");
  const wanted = written.toLowerCase();
  const folder = folderOf(sourcePath).normalize("NFC");
  const inside = folder === "" ? "" : `${folder}/`;

  return paths
    .flatMap((path) => {
      const own = path.normalize("NFC");
      const folded = own.toLowerCase();
      const exact = folded === wanted;
      if (!exact && (only || !folded.endsWith(`/${wanted}`))) return [];
      return [{ path, exact, near: own.startsWith(inside), sameCase: own.endsWith(written) }];
    })
    .sort((a, b) => byPreference(a, b) || (a.path < b.path ? -1 : 1));
}

/**
 * `paths` 가운데 링크가 가리킬 수 있는 것 — 앞이 Obsidian 이 여는 파일이다.
 *
 * @param link 확장자까지 적은 링크 경로 — 노트면 `.md` 를 붙여 넘긴다.
 * @param sourcePath 링크를 쓴 노트. 모르면 볼트 맨 위의 노트로 본다.
 */
export function rankLinkTargets(
  paths: readonly string[],
  link: string,
  sourcePath = "",
): readonly string[] {
  return candidatesOf(paths, link, sourcePath).map(({ path }) => path);
}

/**
 * 링크가 여는 파일 하나. 자리도 경로 길이도 같은 파일이 둘이면 null — Obsidian 은 먼저 색인한 것을 열어 다시 켤 때 바뀔 수
 * 있다.
 */
export function certainLinkTarget(
  paths: readonly string[],
  link: string,
  sourcePath = "",
): string | null {
  const [best, next] = candidatesOf(paths, link, sourcePath);
  if (!best || (next && byPreference(best, next) === 0)) return null;
  return best.path;
}

/** 노트로 가는 링크의 경로 — `.md` 를 적지 않았으면 붙인다. */
export function noteLinkPath(link: string): string {
  return /\.md$/i.test(link) ? link : `${link}.md`;
}
