/**
 * HTTP 로 받는 메모리 Notion — 플러그인이 `requestUrl` 로 보내는 요청을 받는다(P11 모바일 시험). 페이지 · 자식 목록 ·
 * Markdown 본문과, 행에 속성만 두는 DB(메타 DB `_im-nobsidian`, ADR-061)를 안다. 모르는 요청은 적어 두고 400 을 준다 —
 * 시험이 그것을 본다.
 */
import type { RequestUrlParam, RequestUrlResponse } from "./mobile-host.js";

interface FakePage {
  id: string;
  parent: string;
  title: string;
  markdown: string;
  archived: boolean;
  edited: string;
  /** DB 행이면 그 DB 의 data source — 속성을 갖는다. */
  dataSource?: string;
  properties?: Record<string, unknown>;
}

interface FakeDatabase {
  id: string;
  parent: string;
  title: string;
  dataSource: string;
  properties: Record<string, unknown>;
  edited: string;
}

const dashed = (id: string): string => {
  const hex = id.replace(/-/g, "");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

export function httpNotion(rootId: string) {
  const root = dashed(rootId);
  const pages = new Map<string, FakePage>();
  const databases = new Map<string, FakeDatabase>();
  const unknown: string[] = [];
  let clock = Date.parse("2026-10-31T00:00:00.000Z");
  let serial = 0;
  const now = () => new Date((clock += 60_000)).toISOString();
  pages.set(root, {
    id: root,
    parent: "workspace",
    title: "루트",
    markdown: "",
    archived: false,
    edited: now(),
  });

  const pageObject = (page: FakePage) => ({
    object: "page",
    id: page.id,
    created_time: page.edited,
    last_edited_time: page.edited,
    archived: page.archived,
    in_trash: page.archived,
    icon: null,
    cover: null,
    url: `https://www.notion.so/${page.id.replace(/-/g, "")}`,
    parent:
      page.parent === "workspace"
        ? { type: "workspace", workspace: true }
        : page.dataSource
          ? { type: "data_source_id", data_source_id: page.dataSource, database_id: page.parent }
          : { type: "page_id", page_id: page.parent },
    properties: {
      ...page.properties,
      title: {
        id: "title",
        type: "title",
        title: [
          {
            type: "text",
            text: { content: page.title, link: null },
            plain_text: page.title,
            annotations: {},
            href: null,
          },
        ],
      },
    },
  });
  const childBlock = (page: FakePage) => ({
    object: "block",
    id: page.id,
    type: "child_page",
    child_page: { title: page.title },
    has_children: false,
    archived: page.archived,
    in_trash: page.archived,
    created_time: page.edited,
    last_edited_time: page.edited,
    parent: { type: "page_id", page_id: page.parent },
  });
  const databaseBlock = (db: FakeDatabase) => ({
    object: "block",
    id: db.id,
    type: "child_database",
    child_database: { title: db.title },
    has_children: false,
    archived: false,
    in_trash: false,
    created_time: db.edited,
    last_edited_time: db.edited,
    parent: { type: "page_id", page_id: db.parent },
  });
  const databaseObject = (db: FakeDatabase) => ({
    object: "database",
    id: db.id,
    title: [{ type: "text", text: { content: db.title }, plain_text: db.title }],
    parent: { type: "page_id", page_id: db.parent },
    is_inline: false,
    in_trash: false,
    archived: false,
    created_time: db.edited,
    last_edited_time: db.edited,
    data_sources: [{ id: db.dataSource, name: db.title }],
  });
  const dataSourceObject = (db: FakeDatabase) => ({
    object: "data_source",
    id: db.dataSource,
    parent: { type: "database_id", database_id: db.id },
    properties: db.properties,
  });
  const databaseOf = (dataSource: string) =>
    [...databases.values()].find((db) => db.dataSource === dataSource);
  const newId = () => dashed((++serial).toString(16).padStart(32, "a"));
  const markdownObject = (page: FakePage) => ({
    object: "page_markdown",
    id: page.id,
    markdown: page.markdown,
    truncated: false,
    unknown_block_ids: [],
  });
  const ok = (json: unknown, status = 200): RequestUrlResponse => {
    const text = JSON.stringify(json);
    return {
      status,
      headers: { "content-type": "application/json" },
      text,
      json,
      arrayBuffer: new TextEncoder().encode(text).buffer as ArrayBuffer,
    };
  };
  const fail = (status: number, code: string, message: string) =>
    ok({ object: "error", status, code, message }, status);
  const find = (id: string) => pages.get(dashed(id));

  async function requestUrl(param: RequestUrlParam): Promise<RequestUrlResponse> {
    const url = new URL(param.url);
    const method = (param.method ?? "GET").toUpperCase();
    const path = url.pathname.replace(/^\/v1\//, "");
    const body =
      typeof param.body === "string" && param.body !== ""
        ? (JSON.parse(param.body) as Record<string, any>)
        : {};
    let match: RegExpMatchArray | null;
    if (method === "POST" && path === "databases") {
      const id = newId();
      const db: FakeDatabase = {
        id,
        parent: dashed(body.parent.page_id),
        title: body.title.map((t: any) => t.text.content).join(""),
        dataSource: newId(),
        properties: body.initial_data_source?.properties ?? {},
        edited: now(),
      };
      databases.set(id, db);
      return ok(databaseObject(db));
    }
    if ((match = path.match(/^databases\/([0-9a-f-]+)$/)) && method === "GET") {
      const db = databases.get(dashed(match[1]!));
      return db ? ok(databaseObject(db)) : fail(404, "object_not_found", "no database");
    }
    if ((match = path.match(/^data_sources\/([0-9a-f-]+)$/))) {
      const db = databaseOf(dashed(match[1]!));
      if (!db) return fail(404, "object_not_found", "no data source");
      if (method === "PATCH") Object.assign(db.properties, body.properties ?? {});
      return ok(dataSourceObject(db));
    }
    if ((match = path.match(/^data_sources\/([0-9a-f-]+)\/query$/)) && method === "POST") {
      const dataSource = dashed(match[1]!);
      const rows = [...pages.values()].filter(
        (page) => page.dataSource === dataSource && !page.archived,
      );
      return ok({
        object: "list",
        results: rows.map(pageObject),
        has_more: false,
        next_cursor: null,
      });
    }
    if (method === "POST" && path === "pages") {
      const dataSource = body.parent.data_source_id
        ? dashed(body.parent.data_source_id)
        : undefined;
      const parent = dataSource ? databaseOf(dataSource)!.id : dashed(body.parent.page_id);
      const { title: titleProperty, ...properties } = body.properties;
      const title = titleProperty.title.map((t: any) => t.text.content).join("");
      const id = newId();
      const page: FakePage = {
        id,
        parent,
        title,
        markdown: body.markdown ?? "",
        archived: false,
        edited: now(),
        ...(dataSource ? { dataSource, properties } : {}),
      };
      pages.set(id, page);
      return ok(pageObject(page));
    }
    if ((match = path.match(/^pages\/([0-9a-f-]+)\/markdown$/))) {
      const page = find(match[1]!);
      if (!page) return fail(404, "object_not_found", "no page");
      if (method === "GET") return ok(markdownObject(page));
      if (method === "PATCH" && body.type === "replace_content") {
        page.markdown = body.replace_content.new_str;
        page.edited = now();
        return ok(markdownObject(page));
      }
      if (method === "PATCH" && body.type === "update_content") {
        const [{ old_str, new_str }] = body.update_content.content_updates;
        const around = page.markdown.split(old_str);
        if (around.length !== 2) {
          return fail(400, "validation_error", `No matches found for "${old_str}".`);
        }
        page.markdown = around.join(new_str);
        page.edited = now();
        return ok(markdownObject(page));
      }
    }
    if ((match = path.match(/^pages\/([0-9a-f-]+)$/))) {
      const page = find(match[1]!);
      if (!page) return fail(404, "object_not_found", "no page");
      if (method === "GET") return ok(pageObject(page));
      if (method === "PATCH") {
        if (typeof body.archived === "boolean") page.archived = body.archived;
        if (typeof body.in_trash === "boolean") page.archived = body.in_trash;
        const { title: titleProperty, ...properties } = body.properties ?? {};
        if (titleProperty)
          page.title = titleProperty.title.map((t: any) => t.text.content).join("");
        if (page.dataSource) Object.assign(page.properties!, properties);
        page.edited = now();
        return ok(pageObject(page));
      }
    }
    if ((match = path.match(/^blocks\/([0-9a-f-]+)\/children$/)) && method === "GET") {
      const parent = find(match[1]!);
      if (!parent) return fail(404, "object_not_found", "no block");
      const children = [...pages.values()].filter(
        (page) => page.parent === parent.id && !page.archived && !page.dataSource,
      );
      const childDatabases = [...databases.values()].filter((db) => db.parent === parent.id);
      return ok({
        object: "list",
        results: [...children.map(childBlock), ...childDatabases.map(databaseBlock)],
        has_more: false,
        next_cursor: null,
        type: "block",
        block: {},
      });
    }
    if ((match = path.match(/^blocks\/([0-9a-f-]+)$/)) && method === "GET") {
      const page = find(match[1]!);
      if (!page) return fail(404, "object_not_found", "no block");
      return ok(childBlock(page));
    }
    if (path === "users/me") return ok({ object: "user", id: "bot", type: "bot", bot: {} });
    // 휴지통 검색(ADR-058) — 휴지통에 넣은 페이지만 돌려준다. 그 밖의 search 는 아직 이 가짜가 흉내 내지 않는다.
    if (method === "POST" && path === "search" && body.filter?.in_trash === true) {
      const results = [...pages.values()].filter((page) => page.archived).map(pageObject);
      return ok({ object: "list", results, has_more: false, next_cursor: null });
    }
    // DB 발견의 data source search — 이 가짜에는 DB 가 없다.
    if (method === "POST" && path === "search" && body.filter?.value === "data_source") {
      return ok({ object: "list", results: [], has_more: false, next_cursor: null });
    }
    unknown.push(`${method} ${path}`);
    return fail(400, "invalid_request", `fake Notion: ${method} ${path}`);
  }

  return {
    requestUrl,
    pages,
    databases,
    unknown,
    root,
    children: (parent = root) =>
      [...pages.values()].filter(
        (page) => page.parent === parent && !page.archived && !page.dataSource,
      ),
    /** Notion 에서 손으로 고친 것처럼. */
    edit(id: string, markdown: string) {
      const page = find(id)!;
      page.markdown = markdown;
      page.edited = now();
    },
  };
}
