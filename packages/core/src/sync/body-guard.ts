import type { PageMarkdownResponse } from "@notionhq/client/build/src/api-endpoints.js";
import { isAmbiguousFailure, type NotionClient, type PageMarkdown } from "../notion/client.js";
import { remoteBodyFingerprint } from "./remote-observation.js";
import { CHILD_DATABASE_TAG_RE, CHILD_PAGE_TAG_RE } from "../converter/child-tags.js";

type GuardedClient = Pick<
  NotionClient,
  "getPageMarkdown" | "swapPageMarkdown" | "replacePageMarkdown"
>;

/** 읽고 바꾸는 사이 원격이 자꾸 바뀌면 이만큼만 다시 읽는다. */
const MAX_ATTEMPTS = 3;

/** 보내려는 사이 원격 본문이 바뀌었다 — 아무것도 쓰지 않았다. */
export class RemoteBodyChangedError extends Error {
  constructor() {
    super(
      "보내는 사이 Notion 에서도 본문이 바뀐 페이지라 올리지 않음 — pull 로 먼저 받은 뒤 다시 push 하세요",
    );
    this.name = "RemoteBodyChangedError";
  }
}

/**
 * 원격 본문이 «우리가 아는 그대로일 때만» 바꾼다(ADR-070).
 *
 * 예전에는 바뀌었는지 보고 나서 본문을 통째로 바꿨다. 그 사이(파일 올리기까지 끼면 수십 초)에 Notion 에서 고친 글은
 * 소리 없이 사라졌다. 이제 읽은 글 전체를 «옛 글» 로 밝혀 보내 Notion 이 견주게 한다 — 다르면 쓰지 않는다.
 */
export class GuardedBodyWriter {
  private body: PageMarkdown | null = null;

  /**
   * @param expected 원격 본문이 지녀야 할 지문. null 이면 모른다 — 처음 읽은 본문을 기준으로 삼는다.
   */
  constructor(
    private readonly client: GuardedClient,
    private readonly pageId: string,
    private expected: string | null,
  ) {}

  /** 기준과 같은 지금 본문. 다르면 {@link RemoteBodyChangedError}. */
  async current(): Promise<PageMarkdown> {
    return this.body ?? this.read();
  }

  async write(markdown: string): Promise<PageMarkdownResponse> {
    for (let attempt = 1; ; attempt++) {
      const { raw } = await this.current();
      // 옛 글로 밝힐 온전한 원문이 없거나(잘린 본문 · 빈 본문 · v1) 거듭 어긋나면 방금 확인한 것으로 만족한다.
      if (raw === undefined || attempt > MAX_ATTEMPTS) return this.replace(markdown);
      try {
        const written = await this.client.swapPageMarkdown(this.pageId, raw, markdown);
        this.body = null;
        if (written !== null) {
          this.expected = remoteBodyFingerprint(written.markdown);
          return written;
        }
      } catch (error) {
        // 거절된 쓰기는 아무것도 바꾸지 않았다 — 읽어 둔 본문은 그대로 쓸 수 있다.
        if (!isAmbiguousFailure(error)) throw error;
        this.body = null;
        // 응답을 잃었다 — 썼을 수도 있다. 원격이 그대로면 쓰이지 않은 것이라 다시 보낸다. 바뀌었으면 우리 글인지
        // 가를 수 없어 처음 오류를 올린다 — 다음 시도가 갱신 WAL 로 가른다.
        if (attempt >= MAX_ATTEMPTS || !(await this.unchanged())) throw error;
      }
    }
  }

  private async replace(markdown: string): Promise<PageMarkdownResponse> {
    this.body = null;
    const written = await this.client.replacePageMarkdown(this.pageId, markdown);
    this.expected = remoteBodyFingerprint(written.markdown);
    return written;
  }

  private async read(): Promise<PageMarkdown> {
    const body = await this.client.getPageMarkdown(this.pageId);
    const fingerprint = remoteBodyFingerprint(body.markdown);
    this.expected ??= fingerprint;
    if (fingerprint !== this.expected) throw new RemoteBodyChangedError();
    this.body = body;
    return body;
  }

  private async unchanged(): Promise<boolean> {
    try {
      await this.read();
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * 바꾼 뒤의 본문에 보내지 않은 글이 앞뒤로 붙어 있나.
 *
 * Notion 은 «옛 글» 을 본문의 한 조각으로 찾는다 — 그 사이 맨 앞 · 맨 뒤에 더한 글은 옛 글의 바깥이라 남고, 우리
 * 본문과 함께 응답에 온다. 그 글은 아직 받지 않은 것이다. Notion 이 글을 고쳐 돌려주는 것(표기 · 태그 · 주소)과
 * 가르려고 태그 · 주소를 뺀 글자만 견준다.
 */
export function hasUnsentEnds(sent: string, written: string): boolean {
  const ours = plainLines(sent);
  const theirs = plainLines(written);
  if (theirs.join("").length <= ours.join("").length) return false;
  return theirs[0] !== ours[0] || theirs.at(-1) !== ours.at(-1);
}

function plainLines(markdown: string): string[] {
  return markdown
    .replace(CHILD_PAGE_TAG_RE, "")
    .replace(CHILD_DATABASE_TAG_RE, "")
    .replace(/<[^>\n]*>/g, "")
    .replace(/\{[^}\n]*\}/g, "")
    .replace(/\b[a-z][a-z-]*:\/\/[^\s)"'<>\]]+/gi, "")
    .replace(/^([ \t]*```).*$/gm, "$1")
    .split("\n")
    .map((line) => line.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter((line) => line !== "");
}
