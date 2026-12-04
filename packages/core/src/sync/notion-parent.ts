import type { PageObjectResponse } from "@notionhq/client/build/src/api-endpoints.js";
import type { NotionClient } from "../notion/client.js";

/**
 * 페이지를 품은 페이지 · DB 의 id. 부모가 블록(콜아웃 · 컬럼 등)이면 그 블록을 품은 페이지까지
 * 거슬러 오른다. 오르지 못하면 null.
 */
export async function extractParentId(
  notionClient: NotionClient,
  page: Pick<PageObjectResponse, "parent">,
): Promise<string | null> {
  const parent = page.parent as {
    type: string;
    page_id?: string;
    database_id?: string;
    block_id?: string;
  };
  if (parent.type === "page_id") return parent.page_id ?? null;
  if (parent.type === "database_id") return parent.database_id ?? null;
  if (parent.type === "block_id" && parent.block_id) {
    return resolveBlockToPageId(notionClient, parent.block_id);
  }
  return null;
}

/** 블록을 품은 페이지 — 클라이언트의 블록 → 페이지 표를 함께 쓴다({@link NotionClient.resolveBlockOwnerPage}). */
function resolveBlockToPageId(notionClient: NotionClient, blockId: string): Promise<string | null> {
  return notionClient.resolveBlockOwnerPage(blockId);
}
