import type { IStateDB } from "../state/state-db-interface.js";
import { splitFrontmatter } from "../utils/frontmatter.js";
import { noteNameFromPath } from "../utils/markdown-path.js";
import { sanitizeFileName } from "../utils/sanitize.js";
import { explicitTitle, ownFileName } from "./note-title.js";
import type { VaultFS } from "./vault-fs.js";
import { readLocalNote } from "./vault-fs.js";

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const keyOf = (folder: string, name: string): string => `${folder}/${name}`;

/**
 * 볼트 노트의 frontmatter `title` — 파일 이름과 다른 제목으로 Notion 에 간 노트를 알아본다.
 *
 * 상태 DB 를 잃은 볼트는 Notion 페이지의 제목으로 제 노트를 찾는다. 제목이 파일 이름과 다르면(`plan.md` · `title: 올해 계획`)
 * 찾지 못해, pull 은 같은 노트를 한 벌 더 받고 push 는 같은 페이지를 또 만들었다.
 */
export class VaultTitles {
  private indexed: Promise<Map<string, string | null>> | undefined;

  constructor(
    private readonly stateDb: Pick<IStateDB, "getByPath">,
    private readonly vaultFs: VaultFS,
  ) {}

  /** 실행을 시작한다 — 볼트가 바뀌었을 수 있어 지난 목록을 버린다. */
  startRun(): void {
    this.indexed = undefined;
  }

  /**
   * 상태 기록에 없는 노트 가운데 `folder` 에서 이 제목으로 Notion 에 갔을 노트의 파일 이름(확장자 없이) — 폴더 노트는 그 폴더의
   * 이름. 없거나, 같은 제목의 노트가 둘 이상이라 가릴 수 없으면 undefined.
   */
  async fileNameFor(folder: string, title: string): Promise<string | undefined> {
    const path = (await this.untracked()).get(keyOf(folder, sanitizeFileName(title)));
    // 목록을 만든 뒤 이번 실행이 이은 노트는 남의 것이다.
    return path && !this.stateDb.getByPath(path) ? noteNameFromPath(path) : undefined;
  }

  /** 상태 기록에 없고 제목이 파일 이름과 다른 노트의 파일 이름들. */
  async fileNames(): Promise<string[]> {
    const paths = new Set([...(await this.untracked()).values()].filter((path) => path !== null));
    return [...paths].map(noteNameFromPath);
  }

  /** (놓인 폴더, 제목의 파일 이름) → 노트 경로. 겹치면 null. */
  private untracked(): Promise<Map<string, string | null>> {
    return (this.indexed ??= this.readUntracked());
  }

  private async readUntracked(): Promise<Map<string, string | null>> {
    const found = new Map<string, string | null>();
    for (const { path } of await this.vaultFs.listMarkdownFileStats()) {
      if (this.stateDb.getByPath(path)) continue;
      const content = await readLocalNote(this.vaultFs, path);
      const frontmatter = content === undefined ? null : frontmatterOf(content);
      if (!frontmatter || ownFileName(frontmatter, path) === undefined) continue;
      const folder = parentOf(path);
      const isFolderNote = folder !== "" && noteNameFromPath(path) === noteNameFromPath(folder);
      const key = keyOf(
        isFolderNote ? parentOf(folder) : folder,
        sanitizeFileName(explicitTitle(frontmatter)!),
      );
      found.set(key, found.has(key) ? null : path);
    }
    return found;
  }
}

/** 노트에 적힌 제목 — 적지 않았거나 YAML 이 깨졌으면(그런 노트는 파일 이름이 제목이다) null. */
export function writtenTitle(content: string): string | null {
  const frontmatter = frontmatterOf(content);
  return frontmatter && explicitTitle(frontmatter);
}

function frontmatterOf(content: string): Record<string, unknown> | null {
  try {
    return splitFrontmatter(content).data;
  } catch {
    return null;
  }
}
