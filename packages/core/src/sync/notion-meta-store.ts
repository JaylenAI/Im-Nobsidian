import { mapLocalLinks } from "../converter/markdown-links.js";
import { createHash } from "node:crypto";
import { isCalloutAlias } from "../converter/callout-types.js";
import type { PageObjectResponse } from "@notionhq/client/build/src/api-endpoints.js";
import {
  isNotionObjectNotFound,
  isTrashedOrArchived,
  type NotionClient,
} from "../notion/client.js";
import type { IStateDB } from "../state/state-db-interface.js";
import type { PreserveMarker } from "../types/convert.js";
import { compactNotionId } from "../utils/id.js";
import { getLogger } from "../utils/logger.js";
import { mapOutsideCodeFences } from "../utils/md-regions.js";
import { sanitizeFileName } from "../utils/sanitize.js";

/**
 * 메타 DB(ADR-061) — 노트를 올린 볼트만 아는 것을 Notion 에 둔다. 두 번째 볼트가 처음 받는 노트에도 로컬 표기
 * (주석 · 콜아웃 접힘 · 별칭 · `<details>` · `<mark>` · frontmatter 목록 모양)와 보존 마커(표 정렬 …)가 되살아난다.
 *
 * 같은 볼트는 받기 직전의 노트와 상태 DB 의 보존 마커로 되살린다(`restoreLocalForm` · `CommentRestorer`). 다른 볼트는 그
 * 둘이 없어 정준형으로 받았다(2026-12-04 감사 F4). 올린 노트를 동기화 루트 아래 DB 의 행 하나에 두고, 받을 노트가 없거나
 * 마지막 동기화 뒤 고치지 않았으면 그 행을 「받기 직전의 노트」 로 쓴다. 되살리기는 보낼 꼴이 받은 글과 같은 자리만
 * 로컬 글로 두므로, 행이 Notion 보다 오래돼도 Notion 의 글을 잃지 않는다.
 *
 * 행은 로컬에만 있는 것이 든 노트만 쓴다 — 모든 노트를 쓰면 push 요청이 두 배가 된다. 행이 있던 노트에서 그것이
 * 없어지면 행의 노트를 비운다.
 */

/** 메타 DB 의 제목 — 볼트마다 이 이름으로 찾고, DB 발견은 이 DB 를 볼트로 받지 않는다. */
export const META_DB_TITLE = "_im-nobsidian";

/** 행의 속성 이름. 제목은 페이지 id(하이픈 없이)다. */
const NOTE_PROPERTY = "note";
const MARKERS_PROPERTY = "markers";
/**
 * 노트의 자리(P29) — `beside` 면 하위 페이지가 있어도 폴더 노트(`X/X.md`)가 아니라 폴더 옆 노트(`X.md` + `X/`)로 받는다.
 * v0.24 에서 더한 열이라 예전 DB 에는 없다 — 처음 쓸 때 더한다({@link LAYOUT_COLUMN_META_KEY}).
 */
const LAYOUT_PROPERTY = "layout";
/**
 * 노트의 파일 이름(ADR-078) — 제목에서 나오지 않는 것만(`title:` 을 파일 이름과 따로 적은 노트). 없으면 받는 볼트가 제목으로 짓는다.
 * v0.25 에서 더한 열이다 — {@link LAYOUT_PROPERTY} 처럼 처음 쓸 때 더한다.
 */
const FILE_PROPERTY = "file";

/** 노트의 자리 — 폴더 옆 노트. 없으면(빈 값) 받는 볼트의 규칙대로. */
export type MetaLayout = "beside";

/** rich text 조각 하나의 글자 수 상한(2,000)보다 조금 작게 — 서로게이트 짝을 가르지 않으려 한 글자를 남긴다. */
const CHUNK = 1_990;
/** rich text 하나의 조각 수 상한. 넘는 노트(약 20만 자)는 행을 쓰지 않는다. */
const MAX_CHUNKS = 100;

/** 행을 마지막으로 읽은 시각(`sync_metadata`) — 다음 pull 은 그 뒤 고친 행만 읽는다. */
const READ_AT_META_KEY = "meta_store_read_at";
/** 이 볼트가 아는 행 — 페이지 id → 행 id · 쓴 글의 해시. */
const ROWS_META_KEY = "meta_store_rows";
/** 이 볼트가 찾은 메타 DB. */
const DB_META_KEY = "meta_store_db";
/** 나중에 더한 열이 메타 DB 에 있는가 — "yes" 면 있다, "no" 면 더하지 못했다(읽기 · 쓰기에서 뺀다). */
const LAYOUT_COLUMN_META_KEY = "meta_store_layout_column";
const FILE_COLUMN_META_KEY = "meta_store_file_column";
/** 나중에 더한 열과 그 열이 있는지 적는 자리. */
const ADDED_COLUMNS = [
  [LAYOUT_PROPERTY, LAYOUT_COLUMN_META_KEY],
  [FILE_PROPERTY, FILE_COLUMN_META_KEY],
] as const;
type AddedColumn = (typeof ADDED_COLUMNS)[number][0];
/** 행 읽기를 겹쳐 읽는 폭 — Notion 의 수정 시각은 분 단위로 내려온다. */
const READ_OVERLAP_MS = 15 * 60_000;

/**
 * 로컬 표기를 되살릴 노트 — 로컬 노트가 없거나 마지막 동기화 뒤 고치지 않았으면 메타 노트(ADR-061). 로컬에서 고친 노트는
 * 로컬 노트로 — 고친 것을 덮지 않는다.
 */
export async function formSourceOf(
  store: NotionMetaStore | undefined,
  pageId: string,
  local: string | undefined,
  syncedHash: string | null,
  computeHash: (text: string) => string,
): Promise<MetaNote | undefined> {
  if (!store) return undefined;
  if (local !== undefined && (syncedHash === null || computeHash(local) !== syncedHash)) {
    return undefined;
  }
  // 볼트에 없는 노트 — 이 볼트가 지난번에 이미 읽은 행이어도 다시 읽는다(그때 노트를 받지 않았다).
  return store.noteFor(pageId, { reread: local === undefined });
}

/** 받기에 쓸 것 — 노트를 올린 볼트의 노트와 보존 마커. */
export interface MetaNote {
  readonly note: string;
  readonly markers: PreserveMarker[];
}

/** 새로 받는 노트를 놓을 자리 — 없는 것은 받는 볼트의 규칙대로. */
export interface MetaPlace {
  readonly layout?: MetaLayout;
  /** 파일 이름(확장자 없이). */
  readonly file?: string;
}

/** 행 하나 — 노트가 너무 크면 글은 비고 자리만 있다. */
type MetaRow = MetaNote & MetaPlace;

interface RowRef {
  readonly rowId: string;
  readonly hash: string;
}

type MetaClient = Pick<
  NotionClient,
  | "findChildDatabase"
  | "createDatabase"
  | "createPage"
  | "updatePageProperties"
  | "queryAllDatabasePages"
  | "updateDataSourceProperties"
  | "getPage"
>;

/**
 * 받으면 달라지는 로컬 표기가 노트에 있는가 — 코드 밖에서 본다. 이것이 없고 보존 마커도 없으면 다른 볼트가 받은 노트가
 * 같은 꼴이라 행을 쓰지 않는다.
 */
export function hasLocalOnlyForm(note: string): boolean {
  // frontmatter 의 한 줄 목록(`tags: [a, b]`) — 받으면 줄마다 쓴다.
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(note)?.[1];
  if (frontmatter !== undefined && /^[^\s:#][^:\n]*:[\t ]*\[/m.test(frontmatter)) return true;
  let found = false;
  mapOutsideCodeFences(note, (segment) => {
    if (!found && localOnlyIn(segment)) found = true;
    return segment;
  });
  return found;
}

/** frontmatter 가 있는 노트. */
function hasFrontmatter(note: string): boolean {
  return /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.test(note);
}

/** 코드 밖 글에 받으면 바뀌는 표기 — 주석, 콜아웃 접힘 · 별칭, `<details>` · `<mark>`. */
function localOnlyIn(text: string): boolean {
  if (/%%|<!--|<details[\s>]|<mark[\s>]/.test(text)) return true;
  // 마크다운 링크 · 그림(ADR-076) — 받으면 위키링크 · 위키 임베드가 된다.
  let localLink = false;
  mapLocalLinks(text, () => {
    localLink = true;
    return null;
  });
  if (localLink) return true;
  for (const m of text.matchAll(/^[\t ]*(?:>[\t ]*)+\[!([^\]\n]+)\]([+-]?)/gm)) {
    if (m[2] || isCalloutAlias(m[1]!.trim())) return true;
  }
  return false;
}

export class NotionMetaStore {
  private db: { databaseId: string; dataSourceId: string } | null | undefined;
  private loaded: Promise<Map<string, MetaRow>> | null = null;
  /** 이번 실행이 읽은 뒤의 행 목록 — 이번에 읽지 않은(지난번 뒤 그대로인) 행도 있다. */
  private known: ReadonlyMap<string, RowRef> = new Map();

  constructor(
    private readonly client: MetaClient,
    private readonly stateDb: IStateDB,
    /** 동기화 루트 — 없으면(DB 모드) 메타 DB 를 쓰지 않는다. */
    private readonly rootPageId: string | undefined,
    private readonly enabled: boolean,
    /**
     * 노트가 없는 볼트가 받으면 다른 글이 되는가 — 보내고 받는 변환을 거쳐 본다(`freshPullForm`). 없으면 눈에 띄는
     * 로컬 표기({@link hasLocalOnlyForm})로만 가른다.
     */
    private readonly lossy: (note: string, path: string) => boolean = () => false,
  ) {}

  /** 실행마다 한 번 행을 다시 읽게 한다. */
  startRun(): void {
    this.loaded = null;
    this.known = new Map();
  }

  /** 페이지의 메타 노트 — 없거나 읽지 못하면 undefined. 읽지 못한 이유는 로그에 남기고 받기는 이어 간다. */
  async noteFor(
    pageId: string,
    options: { readonly reread?: boolean } = {},
  ): Promise<MetaNote | undefined> {
    const row = await this.rowFor(pageId, options.reread === true);
    return row && row.note !== "" ? row : undefined;
  }

  /** 새로 받을 페이지의 노트를 놓을 자리 — 노트를 올린 볼트가 둔 대로. */
  async placeOf(pageId: string): Promise<MetaPlace> {
    const { layout, file } = (await this.rowFor(pageId, true)) ?? {};
    return {
      ...(layout ? { layout } : {}),
      // Notion 에서 온 글이다 — 이름으로만 쓴다(`../` 같은 경로가 되지 않게).
      ...(file ? { file: sanitizeFileName(file) } : {}),
    };
  }

  /**
   * @param reread 지난번에 읽고 이번에는 읽지 않은 행도 읽는다. 행은 지난번 뒤 고친 것만 읽으므로, 그때 받지 않은 페이지(받기
   *   실패 · 미리 보기만 함 · 늦게 보인 페이지)를 나중에 받으면 표기와 자리를 잃었다.
   */
  private async rowFor(pageId: string, reread: boolean): Promise<MetaRow | undefined> {
    if (!this.active) return undefined;
    this.loaded ??= this.readRows().catch((error: unknown) => {
      getLogger().warn(
        `[Im-Nobsidian] 메타 DB 를 읽지 못함 — 로컬 표기 없이 받습니다: ${messageOf(error)}`,
      );
      return new Map<string, MetaRow>();
    });
    const key = compactNotionId(pageId);
    const rows = await this.loaded;
    const row = rows.get(key);
    const known = this.known.get(key);
    if (row || !reread || !known || known.hash === EMPTY_HASH) return row;
    try {
      const page = await this.client.getPage(known.rowId);
      const again = isTrashedOrArchived(page) ? null : readRow(page);
      if (!again) return undefined;
      rows.set(key, again.row);
      return again.row;
    } catch (error) {
      getLogger().warn(`[Im-Nobsidian] 메타 DB 의 행을 읽지 못함(${key}): ${messageOf(error)}`);
      return undefined;
    }
  }

  /**
   * 올린 노트를 행에 쓴다. 로컬에만 있는 것이 없고 행도 없으면 쓰지 않는다. 실패는 push 를 멈추지 않는다 — 로그를 남기고
   * 실패한 노트를 돌려준다.
   */
  async record(
    notes: ReadonlyArray<{
      pageId: string;
      path: string;
      note: string;
      markers: readonly PreserveMarker[];
      /** DB 행 — 속성은 Notion 의 열이라 변환으로 셈하지 않고 눈에 띄는 로컬 표기로만 가른다. */
      row?: boolean;
      /** 노트의 자리 — 폴더 옆 노트면 `beside`, 제목에서 나오지 않는 파일 이름. */
      place?: MetaPlace;
    }>,
  ): Promise<string[]> {
    if (!this.active) return [];
    const rows = this.rows();
    const failed: string[] = [];
    let changed = false;
    for (const { pageId, path, note, markers, row, place = {} } of notes) {
      const key = compactNotionId(pageId);
      const known = rows.get(key);
      const allMarkers = markers.length > 0 ? JSON.stringify(markers) : "";
      const full = hashOf(note, allMarkers, place);
      // 행이 이미 이 노트다 — 변환을 셈하지 않는다.
      if (known?.hash === full) continue;
      // DB 행은 열이 스키마 차례 · 빈 값까지 다 적힌 꼴로 받는다 — 이 볼트에서 고쳐 올린 행은 frontmatter 의 차례 · 지운 키가
      // 받는 꼴과 다를 수 있어 적는다(P29). 속성은 Notion 의 열이라 변환으로 셈하지 않는다.
      const wanted =
        markers.length > 0 ||
        placed(place) ||
        hasLocalOnlyForm(note) ||
        (row === true ? hasFrontmatter(note) : this.lossy(note, path));
      if (!wanted && (!known || known.hash === EMPTY_HASH)) continue;
      let note_ = richText(wanted ? note : "");
      let markers_ = richText(wanted ? allMarkers : "");
      let hash = wanted ? full : EMPTY_HASH;
      if (!note_ || !markers_) {
        getLogger().warn(`[Im-Nobsidian] 노트가 커서 메타 DB 에 두지 않음(${key})`);
        if (!placed(place)) continue;
        // 자리만 둔다 — 새 볼트가 같은 이름으로 받는다.
        note_ = markers_ = [];
        hash = hashOf("", "", place);
      }
      if (known?.hash === hash) continue;
      try {
        const db = await this.database(true);
        const properties: Record<string, unknown> = {
          [NOTE_PROPERTY]: { rich_text: note_ },
          [MARKERS_PROPERTY]: { rich_text: markers_ },
        };
        for (const column of await this.addedColumns(db!)) {
          properties[column] = { rich_text: richText(place[column] ?? "") };
        }
        if (known) {
          await this.client.updatePageProperties(known.rowId, properties);
          rows.set(key, { rowId: known.rowId, hash });
        } else {
          const row = await this.client.createPage({
            parentId: db!.databaseId,
            parentType: "database",
            dataSourceId: db!.dataSourceId,
            title: key,
            properties: { title: { title: [{ text: { content: key } }] }, ...properties },
          });
          rows.set(key, { rowId: row.id, hash });
        }
        changed = true;
      } catch (error) {
        getLogger().warn(`[Im-Nobsidian] 메타 DB 에 쓰지 못함(${key}): ${messageOf(error)}`);
        failed.push(pageId);
        // Notion 에서 메타 DB · 행을 지웠다 — 잊고 다음 push 가 새로 만든다.
        if (isNotionObjectNotFound(error)) {
          this.forget();
          return failed;
        }
      }
    }
    if (changed) this.saveRows(rows);
    return failed;
  }

  private get active(): boolean {
    return this.enabled && this.rootPageId !== undefined && this.rootPageId !== "";
  }

  /** 지난번 읽은 뒤 고친 행 — 처음이면 모두. 이 볼트가 아는 행 목록도 채운다. */
  private async readRows(): Promise<Map<string, MetaRow>> {
    const notes = new Map<string, MetaRow>();
    const db = await this.database(false);
    if (!db) return notes;
    const startedAt = new Date().toISOString();
    const since = this.stateDb.getMeta(READ_AT_META_KEY);
    const filter = since
      ? {
          timestamp: "last_edited_time",
          last_edited_time: {
            on_or_after: new Date(Date.parse(since) - READ_OVERLAP_MS).toISOString(),
          },
        }
      : undefined;
    const pages = await this.client.queryAllDatabasePages(db.databaseId, filter, undefined, [
      NOTE_PROPERTY,
      MARKERS_PROPERTY,
      ...(await this.addedColumns(db)),
    ]);
    const rows = this.rows();
    // 같은 페이지의 행이 둘이면(두 볼트가 동시에 만듦) 나중에 고친 것.
    const ordered = [...pages].sort((a, b) => a.last_edited_time.localeCompare(b.last_edited_time));
    for (const page of ordered) {
      const read = readRow(page);
      if (!read) continue;
      rows.set(read.key, { rowId: page.id, hash: read.hash });
      if (read.hash === EMPTY_HASH) notes.delete(read.key);
      else notes.set(read.key, read.row);
    }
    this.known = rows;
    this.saveRows(rows);
    this.stateDb.setMeta(READ_AT_META_KEY, startedAt);
    return notes;
  }

  /** 메타 DB — 적어 둔 것, 없으면 루트 아래에서 찾고, `create` 면 만든다. 찾지 못하면 null. */
  private async database(
    create: boolean,
  ): Promise<{ databaseId: string; dataSourceId: string } | null> {
    if (this.db) return this.db;
    const saved = this.stateDb.getMeta(DB_META_KEY);
    if (saved) {
      this.db = JSON.parse(saved) as { databaseId: string; dataSourceId: string };
      return this.db;
    }
    if (this.db === undefined) this.db = await this.find();
    const created = !this.db && create;
    if (!this.db && create) {
      this.db = await this.client.createDatabase({
        parentPageId: this.rootPageId!,
        title: META_DB_TITLE,
        isInline: false,
        properties: {
          page: { title: {} },
          [NOTE_PROPERTY]: { rich_text: {} },
          [MARKERS_PROPERTY]: { rich_text: {} },
          ...Object.fromEntries(ADDED_COLUMNS.map(([column]) => [column, { rich_text: {} }])),
        },
        appearance: {
          description: [
            {
              type: "text",
              text: {
                content:
                  "Im-Nobsidian 이 쓰는 표 — 다른 볼트가 노트를 같은 꼴로 받게 한다. 지우면 그 꼴만 잃는다.",
              },
            },
          ],
        },
      });
    }
    if (this.db) this.stateDb.setMeta(DB_META_KEY, JSON.stringify(this.db));
    if (this.db && created) for (const [, key] of ADDED_COLUMNS) this.stateDb.setMeta(key, "yes");
    return this.db;
  }

  /**
   * 나중에 더한 열 가운데 쓸 수 있는 것 — 예전 DB 에는 없어 처음 한 번 더한다. 더하지 못하면(권한 등) 그 열 없이 쓰고 읽는다:
   * 받는 볼트가 제 규칙대로 놓을 뿐 글은 같다.
   */
  private async addedColumns(db: { dataSourceId: string }): Promise<AddedColumn[]> {
    const usable: AddedColumn[] = [];
    for (const [column, key] of ADDED_COLUMNS) {
      let known = this.stateDb.getMeta(key);
      if (known !== "yes" && known !== "no") {
        try {
          await this.client.updateDataSourceProperties(db.dataSourceId, {
            [column]: { rich_text: {} },
          });
          known = "yes";
        } catch (error) {
          getLogger().warn(
            `[Im-Nobsidian] 메타 DB 에 ${column} 열을 더하지 못함: ${messageOf(error)}`,
          );
          known = "no";
        }
        this.stateDb.setMeta(key, known);
      }
      if (known === "yes") usable.push(column);
    }
    return usable;
  }

  /** 루트 바로 아래의 메타 DB — 다른 볼트가 만든 것. */
  private async find(): Promise<{ databaseId: string; dataSourceId: string } | null> {
    return this.client.findChildDatabase(this.rootPageId!, META_DB_TITLE);
  }

  private forget(): void {
    this.db = undefined;
    this.stateDb.setMeta(DB_META_KEY, "");
    this.stateDb.setMeta(ROWS_META_KEY, "");
    this.stateDb.setMeta(READ_AT_META_KEY, "");
    for (const [, key] of ADDED_COLUMNS) this.stateDb.setMeta(key, "");
  }

  private rows(): Map<string, RowRef> {
    const saved = this.stateDb.getMeta(ROWS_META_KEY);
    return new Map(saved ? (Object.entries(JSON.parse(saved)) as Array<[string, RowRef]>) : []);
  }

  private saveRows(rows: Map<string, RowRef>): void {
    this.stateDb.setMeta(ROWS_META_KEY, JSON.stringify(Object.fromEntries(rows)));
  }
}

const EMPTY_HASH = "";

const placed = (place: MetaPlace): boolean =>
  place.layout !== undefined || place.file !== undefined;

/** 행의 지문 — 자리 · 이름이 없으면 예전 지문과 같다. */
function hashOf(note: string, markers: string, { layout, file }: MetaPlace = {}): string {
  return createHash("sha256")
    .update(`${note}${markers}${layout ? `${layout}` : ""}${file ? `file${file}` : ""}`)
    .digest("hex")
    .slice(0, 32);
}

/** 메타 DB 의 행 — 제목이 페이지 id 가 아니면(사람이 넣은 행) null. */
function readRow(page: PageObjectResponse): { key: string; hash: string; row: MetaRow } | null {
  const props = page.properties as Record<string, unknown>;
  const key = plainOf(titleOf(props)).trim();
  if (!/^[0-9a-f]{32}$/.test(key)) return null;
  const note = plainOf(props[NOTE_PROPERTY]);
  const markerText = plainOf(props[MARKERS_PROPERTY]);
  const file = plainOf(props[FILE_PROPERTY]);
  const place: MetaPlace = {
    ...(plainOf(props[LAYOUT_PROPERTY]) === "beside" ? { layout: "beside" as const } : {}),
    ...(file ? { file } : {}),
  };
  return {
    key,
    hash: note !== "" || placed(place) ? hashOf(note, markerText, place) : EMPTY_HASH,
    row: { note, markers: parseMarkers(markerText), ...place },
  };
}

/** 글을 rich text 조각으로 — 상한을 넘으면 null. */
function richText(text: string): Array<{ type: "text"; text: { content: string } }> | null {
  const chunks: string[] = [];
  for (let i = 0; i < text.length;) {
    let end = Math.min(i + CHUNK, text.length);
    // 서로게이트 짝의 앞쪽에서 끊지 않는다.
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end -= 1;
    chunks.push(text.slice(i, end));
    i = end;
  }
  if (chunks.length > MAX_CHUNKS) return null;
  return chunks.map((content) => ({ type: "text", text: { content } }));
}

function titleOf(props: Record<string, unknown>): unknown {
  return Object.values(props).find((prop) => (prop as { type?: string } | null)?.type === "title");
}

/** 속성(rich_text · title)의 글. */
function plainOf(prop: unknown): string {
  const value = prop as { rich_text?: unknown; title?: unknown } | undefined;
  const parts = (value?.rich_text ?? value?.title) as Array<{ plain_text?: string }> | undefined;
  return Array.isArray(parts) ? parts.map((part) => part.plain_text ?? "").join("") : "";
}

function parseMarkers(text: string): PreserveMarker[] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? (parsed as PreserveMarker[]) : [];
  } catch {
    return [];
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
