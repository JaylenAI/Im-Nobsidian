import {
  notionBlockLinkIds,
  resolveNotionBlockLinks,
  resolveNotionIdWikilinks,
  type LinkTextOf,
} from "../converter/notion-id-links.js";
import type { NotionClient } from "../notion/client.js";
import type { IStateDB } from "../state/state-db-interface.js";
import { normalizeNotionId } from "../utils/id.js";
import { readBlockAnchors } from "./block-anchors.js";
import type { NoteLinks } from "./note-links.js";

/**
 * 받은 글의 Notion 링크를 볼트의 위키링크로 — 페이지와 DB 행이 같은 규칙을 쓴다.
 *
 * pull 은 페이지 멘션을 먼저 `[[notion:<id>]]` 로 받는다(`notionEnhancedToObsidian`). 볼트에 있는 노트를 가리키면 여기서 바로
 * 풀어야 받은 글을 로컬 노트와 견줄 수 있다. 행은 pull 끝의 링크 패스에만 맡겨, 링크가 든 행은 그대로여도 바뀐 것으로 세고 다시
 * 썼다(2026-12-22 실측). 아직 받지 않은 노트 · 볼트 밖 페이지로 가는 링크는 그대로 둔다 — 링크 패스가 푼다.
 */
export class PulledLinks {
  constructor(
    private readonly stateDb: IStateDB,
    private readonly notionClient: NotionClient,
    private readonly noteLinks: NoteLinks,
  ) {}

  /** @param pageId 받은 글의 페이지. */
  async resolve(markdown: string, pageId: string): Promise<string> {
    const pathOf = (id: string): string | null =>
      this.stateDb.getByNotionId(normalizeNotionId(id))?.obsidianPath ?? null;
    // 새 페이지는 자리를 아직 몰라, 이름이 겹치는 노트로 가는 링크는 링크 패스에 미룬다.
    const source = pathOf(pageId);
    const linkText: LinkTextOf = (path) => this.noteLinks.linkTo(path, source);
    const linked = resolveNotionIdWikilinks(markdown, pathOf, linkText).markdown;
    // 블록 링크는 `[[노트#제목]]` 으로 — 그 블록을 읽어 앵커를 안다.
    const blockIds = notionBlockLinkIds(linked, pathOf);
    if (blockIds.length === 0) return linked;
    const anchors = await readBlockAnchors(this.notionClient, blockIds);
    return resolveNotionBlockLinks(
      linked,
      pathOf,
      (id) => anchors.get(id) ?? null,
      pageId,
      linkText,
    ).markdown;
  }
}
