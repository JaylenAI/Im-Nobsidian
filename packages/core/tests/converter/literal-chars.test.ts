/** Notion 에서 글자인 기호 — 받은 노트에서 서식 · 블록이 되지 않고, 코드 안의 글은 그대로다(2026-12-22). */
import { describe, expect, it } from "vitest";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";
import { nfmV1ToV2, nfmV2ToV1 } from "../../src/converter/nfm-v2.js";
import { createDefaultPipeline } from "../../src/converter/pipeline-factory.js";

const PAGE = "00000000000000000000000000000001";
const toV1 = (v2: string) => nfmV2ToV1(v2, PAGE).nfm;
const receive = (v2: string) => notionEnhancedToObsidian(toV1(v2));
/** 받은 글을 다시 보낸 v2 — 같은 글이면 Notion 에서 같은 블록이다. */
const again = (v2: string) => nfmV1ToV2(receive(v2));

describe("코드 · 수식 안의 `\\|` · `\\~` · `\\^`", () => {
  it.each([
    ["코드 블록", "```bash\ngrep 'a\\|b' \\~ \\^x\n```"],
    ["인라인 코드", "글 `a\\|b \\~ \\^x` 끝"],
    ["수식", "노름 $\\|x\\|$ 과 $\\~a$"],
  ])("%s 은 그대로 둔다", (_name, v2) => {
    expect(receive(v2)).toBe(v2);
  });

  it("코드 밖의 글은 맨 글자로 푼다", () => {
    expect(receive("a \\| b \\~ c \\^ d")).toBe("a | b ~ c ^ d");
  });

  it("표 칸의 `\\|` 는 칸의 글자라 둔다", () => {
    expect(receive("| 가 | 나 |\n| --- | --- |\n| 1 | a\\|b |")).toContain("a\\|b");
  });
});

describe("글자인 기호는 받은 노트에서도 글자다", () => {
  it.each([
    ["제목", "\\# 제목 아님"],
    ["글머리표", "\\- 항목 아님"],
    ["번호", "1\\. 번호 아님"],
    ["구분선", "\\---"],
    ["펜스", "\\`\\`\\` 펜스 아님"],
    ["줄바꿈 태그", "\\<br> 글"],
    ["기울임", "\\_밑줄\\_ 글"],
    ["취소선", "\\~\\~물결\\~\\~ 글"],
  ])("%s", (_name, v2) => {
    const note = receive(v2);
    expect(note).toContain("\\");
    expect(toV1(again(v2))).toBe(toV1(v2));
  });

  it.each([
    ["낱말 속 밑줄", "snake\\_case\\_name", "snake_case_name"],
    ["짝 없는 밑줄", "\\_ 하나", "_ 하나"],
    ["짝 없는 물결", "약 \\~\\~ 정도", "약 ~~ 정도"],
    ["해시태그", "\\#태그", "#태그"],
  ])("서식이 되지 않으면 맨 글자다 — %s", (_name, v2, note) => {
    expect(receive(v2)).toBe(note);
  });
});

describe("Notion 에 글자로 적힌 `==글==` · `%%글%%`", () => {
  const pipeline = createDefaultPipeline();
  const context = { path: "markdown-api", filePath: "노트.md" } as const;
  const pull = (v2: string) =>
    pipeline.convertToMarkdown(
      receive(v2),
      { ...context, direction: "pull" },
      { properties: {}, notionExportCompact: true },
    );
  const push = (note: string) =>
    nfmV1ToV2(
      obsidianToNotionEnhanced(
        pipeline.convertToNotion(note, { ...context, direction: "push" }).content,
      ),
    );

  // 받은 꼴이 글자로 보이는 것은 격리 Obsidian 1.12.4 로 확인했다(2026-12-22).
  it.each([
    ["형광", "가 ==나== 다", "가 =\\=나=\\= 다"],
    ["= 가 든 형광", "==a=b== 끝", "=\\=a=b=\\= 끝"],
    ["주석", "가 %%나%% 다", "가 %\\%나%\\% 다"],
    ["문단을 넘는 주석", "가 %%나\n\n다%% 라", "가 %\\%나\n\n다%\\% 라"],
  ])("%s — 볼트에서도 글자고, 다시 올려도 사라지지 않는다", (_name, v2, note) => {
    expect(pull(v2)).toBe(`${note}\n`);
    expect(push(pull(v2)).replace(/\\(?=[=%])/g, "")).toBe(v2);
  });

  it.each([
    ["100%% 확실"],
    ["if a == b && c == d"],
    ["==="],
    ["`%%가%%` 와 `==나==`"],
    ["$a==b==c$ 식"],
  ])("Obsidian 도 글자로 읽는 것은 그대로 — %s", (text) => {
    expect(pull(text)).toBe(`${text}\n`);
    expect(push(`${text}\n`)).toBe(text);
  });

  it("볼트의 형광 · 주석은 그대로 형광 · 주석이다", () => {
    expect(push("가 ==a=b== 다 %%메모%%\n")).toBe('가 <span color="yellow_bg">a=b</span> 다');
    expect(pull('가 <span color="yellow_bg">나</span> 다')).toBe("가 ==나== 다\n");
  });
});
