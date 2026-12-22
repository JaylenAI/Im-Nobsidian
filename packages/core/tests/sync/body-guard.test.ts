/**
 * 본문을 «읽은 그대로일 때만» 바꾼다(ADR-070) — 바뀌었는지 본 뒤 본문을 쓰기까지 사이에 Notion 에서 고친 글을 잃지
 * 않는다. 원격은 실측한 `update_content` 의 규칙(옛 글을 한 조각으로 찾는다)을 흉내 낸다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { hasUnsentEnds, GuardedBodyWriter } from "../../src/sync/body-guard.js";
import { remoteBodyFingerprint } from "../../src/sync/remote-observation.js";
import { SyncOrchestrator } from "../../src/sync/orchestrator.js";
import { StateDB } from "../../src/state/state-db.js";
import { DEFAULT_CONFIG } from "../../src/types/config.js";
import { createConfig } from "../helpers/mock-orchestrator.js";
import { MemoryVault, memoryNotion } from "../helpers/memory-sync.js";

const lost = () => Object.assign(new Error("Gateway Timeout"), { status: 504 });

describe("GuardedBodyWriter", () => {
  const remote = (initial: string) => {
    const state = { body: initial };
    const response = () => ({ markdown: state.body, truncated: false, unknown_block_ids: [] });
    const client = {
      getPageMarkdown: vi.fn(async () => ({ ...response(), raw: state.body || undefined })),
      swapPageMarkdown: vi.fn(async (_id: string, raw: string, markdown: string) => {
        const around = state.body.split(raw);
        if (around.length !== 2) return null;
        state.body = around.join(markdown);
        return response();
      }),
      replacePageMarkdown: vi.fn(async (_id: string, markdown: string) => {
        state.body = markdown;
        return response();
      }),
    };
    const writer = (expected: string | null = remoteBodyFingerprint(initial)) =>
      new GuardedBodyWriter(client as never, "page", expected);
    return { state, client, writer };
  };

  it("그대로면 옛 글을 밝혀 바꾸고, 통째 교체는 쓰지 않는다", async () => {
    const { state, client, writer } = remote("옛 글");
    await writer().write("새 글");
    expect(state.body).toBe("새 글");
    expect(client.replacePageMarkdown).not.toHaveBeenCalled();
  });

  it("읽기 전에 바뀌었으면 쓰지 않는다", async () => {
    const { state, client, writer } = remote("옛 글");
    const guarded = writer();
    state.body = "남이 고친 글";
    await expect(guarded.write("새 글")).rejects.toThrow("pull 로 먼저");
    expect(state.body).toBe("남이 고친 글");
    expect(client.swapPageMarkdown).not.toHaveBeenCalled();
  });

  it("읽은 뒤 쓰기 전에 바뀌어도 쓰지 않는다 — 지문을 모르던 페이지도", async () => {
    for (const expected of [undefined, null]) {
      const { state, client, writer } = remote("옛 글");
      const swap = client.swapPageMarkdown.getMockImplementation()!;
      client.swapPageMarkdown.mockImplementationOnce(async (...args) => {
        state.body = "남이 고친 글";
        return swap(...args);
      });
      await expect(writer(expected).write("새 글")).rejects.toThrow("pull 로 먼저");
      expect(state.body).toBe("남이 고친 글");
      expect(client.replacePageMarkdown).not.toHaveBeenCalled();
    }
  });

  it("응답을 잃었는데 원격이 그대로면 다시 보내고, 바뀌었으면 그 오류를 올린다", async () => {
    const unsent = remote("옛 글");
    unsent.client.swapPageMarkdown.mockRejectedValueOnce(lost());
    await unsent.writer().write("새 글");
    expect(unsent.state.body).toBe("새 글");

    const applied = remote("옛 글");
    applied.client.swapPageMarkdown.mockImplementationOnce(async () => {
      applied.state.body = "새 글";
      throw lost();
    });
    await expect(applied.writer().write("새 글")).rejects.toThrow("Gateway Timeout");
    expect(applied.client.swapPageMarkdown).toHaveBeenCalledTimes(1);
  });

  it("옛 글로 밝힐 원문이 없거나 Notion 이 끝내 찾지 못하면, 확인한 뒤 통째로 바꾼다", async () => {
    const empty = remote("");
    await empty.writer().write("새 글");
    expect(empty.state.body).toBe("새 글");
    expect(empty.client.swapPageMarkdown).not.toHaveBeenCalled();

    const unmatched = remote("옛 글");
    unmatched.client.swapPageMarkdown.mockResolvedValue(null);
    await unmatched.writer().write("새 글");
    expect(unmatched.state.body).toBe("새 글");
    expect(unmatched.client.swapPageMarkdown).toHaveBeenCalledTimes(3);
  });
});

describe("hasUnsentEnds — 보내지 않은 글이 앞뒤에 남았나", () => {
  it("앞이나 뒤에 더해진 글을 알아본다", () => {
    expect(hasUnsentEnds("가\n나", "가\n나\n남의 글")).toBe(true);
    expect(hasUnsentEnds("가\n나", "남의 글\n가\n나")).toBe(true);
    expect(hasUnsentEnds("가\n나", "가\n나 이어 씀")).toBe(true);
    expect(hasUnsentEnds("", "남의 글")).toBe(true);
  });

  it("Notion 이 고쳐 돌려준 표기는 더해진 글이 아니다", () => {
    const pairs: Array<[string, string]> = [
      ["# 제목\n- 가", '# 제목 {color="blue"}\n- 가\n<empty-block/>'],
      ["```js\nx\n```", "```javascript\nx\n```"],
      ["![](file-upload://a)", "![](https://files.example.com/secure/abc123?sig=zz)"],
      ["글", '글\n<page url="https://www.notion.so/abc">자식</page>'],
      ["[a](https://a.com)", "[a](https://a.com/)"],
    ];
    for (const [sent, written] of pairs) expect(hasUnsentEnds(sent, written)).toBe(false);
  });
});

describe("push 도중의 Notion 편집", () => {
  let tempDir: string;
  let db: StateDB;
  let vault: MemoryVault;
  let notion: ReturnType<typeof memoryNotion>;
  let orchestrator: SyncOrchestrator;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "im-nobsidian-guard-"));
    db = StateDB.open(join(tempDir, "state.db"));
    vault = new MemoryVault();
    notion = memoryNotion();
    orchestrator = new SyncOrchestrator(
      createConfig({
        advanced: { ...DEFAULT_CONFIG.advanced, retryWaitMs: 0, maxRetries: 0 },
      }),
      db,
      notion.client as never,
      vault.fs(),
    );
    vault.write("노트.md", "첫 줄\n\n가운데\n\n끝 줄\n");
    await orchestrator.sync();
  });

  afterEach(async () => {
    db.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  const page = () => notion.pages.get(db.getByPath("노트.md")!.notionPageId!)!;
  /** 바뀌었는지 본 뒤 본문을 쓰기 직전에 사람이 고친다. */
  const editJustBeforeWrite = (edit: (body: string) => string) => {
    const swap = notion.client.swapPageMarkdown.getMockImplementation()!;
    notion.client.swapPageMarkdown.mockImplementationOnce(async (...args: unknown[]) => {
      notion.edit(page().id, (remote) => {
        remote.body = edit(remote.body);
      });
      return swap(...args);
    });
  };

  it("가운데를 고친 글을 덮어쓰지 않고, 다음 sync 가 양쪽 글을 둔 채 충돌로 알린다", async () => {
    vault.write("노트.md", "첫 줄 볼트\n\n가운데\n\n끝 줄\n");
    editJustBeforeWrite((body) => body.replace("가운데", "가운데 노션"));

    const pushed = await orchestrator.push();
    expect(pushed.failed).toHaveLength(1);
    expect(page().body).toContain("가운데 노션");

    await orchestrator.sync();
    expect(db.getByPath("노트.md")!.status).toBe("conflict");
    expect(vault.read("노트.md")).toContain("첫 줄 볼트");
    expect(page().body).toContain("가운데 노션");
  });

  it("맨 뒤에 더한 글은 Notion 에 남고, 다음 pull 이 볼트로 받는다", async () => {
    vault.write("노트.md", "첫 줄 볼트\n\n가운데\n\n끝 줄\n");
    editJustBeforeWrite((body) => `${body}\n더한 줄`);

    expect(await orchestrator.push()).toMatchObject({ updated: 1, failed: [] });
    expect(page().body).toContain("첫 줄 볼트");
    expect(page().body).toContain("더한 줄");

    await orchestrator.pull();
    expect(vault.read("노트.md")).toContain("첫 줄 볼트");
    expect(vault.read("노트.md")).toContain("더한 줄");
    expect(await orchestrator.sync()).toMatchObject({ push: { updated: 0, failed: [] } });
  });
});
