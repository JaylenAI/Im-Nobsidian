/**
 * ADR-059 — Notion 마크다운 v2 ⇄ v1 을 API 경계에서 옮긴다.
 *
 * 코퍼스(`tests/fixtures/nfm-v2.json`)는 같은 페이지를 v1 · v2 로 받은 쌍이다(2026-12-04 실측). 받기는 Notion 이 낸 v1
 * 이 정답지다 — 우리 변환을 지난 볼트 글이 같아야 한다. 보내기는 v1 → v2 → v1 이 제자리로 와야 하고, 실제로 v2 로
 * 보낸 페이지를 v1 으로 읽은 글이 v1 으로 보낸 것과 같은지는 탐침에서 쟀다(34쌍 중 32쌍 — 나머지는 ADR-059).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { nfmV1ToV2, nfmV2ToV1 } from "../../src/converter/nfm-v2.js";
import { notionEnhancedToObsidian } from "../../src/converter/enhanced-md-converter.js";
import { bookmarkBlockIds } from "../../src/converter/bookmark.js";

const CORPUS = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "nfm-v2.json"),
    "utf8",
  ),
) as { pages: Record<string, { note: string; v1: string; v2: string }> };
const PAGE = "f1f2e3d4c5b6a7980000000000000000";
const keys = Object.keys(CORPUS.pages).sort();
const read = (key: string, version: "v1" | "v2") => CORPUS.pages[key]![version].trimEnd();
/** 북마크 자리 태그는 블록 id 대신 주소 · 캡션의 해시를 싣는다 — 모양만 견준다. */
const sameBookmarks = (nfm: string) =>
  nfm.replace(/<unknown url="[^"]*" alt="bookmark"\/>/g, "<unknown alt=bookmark/>");

/**
 * Notion 이 낸 v1 이 원본과 다른 쌍 — v2 쪽이 원본에 가깝다.
 *  - 015 · 024: 글 속의 `<details>` · `<tab>` 에 v1 이 없던 `</details>` · `</tab>` 줄을 지어낸다
 *  - 033: 주소에 `"` · `>` 가 든 링크(깨진 HTML 이 자동 링크가 됨) — v2 는 그 글자를 `%22` · `%3E` 로 낸다
 */
const NOTION_V1_DIFFERS = new Set(["015", "024", "033"]);
/** 코드 속에 ``` 줄이 있는 코드 — v2 는 더 긴 펜스를 내고 그 길이를 v1 글에 옮긴다(v1 은 늘 ```). */
const LONGER_FENCE = new Set(["021"]);

describe("v2 → v1 (받기) — 코퍼스", () => {
  it.each(keys.filter((k) => !NOTION_V1_DIFFERS.has(k)))("%s 는 볼트 글이 v1 과 같다", (key) => {
    const fromV2 = nfmV2ToV1(read(key, "v2"), PAGE).nfm;
    expect(notionEnhancedToObsidian(sameBookmarks(fromV2))).toBe(
      notionEnhancedToObsidian(sameBookmarks(read(key, "v1"))),
    );
  });

  it.each(keys.filter((k) => !NOTION_V1_DIFFERS.has(k) && !LONGER_FENCE.has(k)))(
    "%s 는 v1 글자까지 같다",
    (key) => {
      expect(sameBookmarks(nfmV2ToV1(read(key, "v2"), PAGE).nfm)).toBe(
        sameBookmarks(read(key, "v1")),
      );
    },
  );

  it("Notion v1 이 지어내는 닫는 줄이 없다", () => {
    expect(nfmV2ToV1(read("024", "v2"), PAGE).nfm).not.toMatch(/^<\/tab>$/m);
    expect(read("024", "v1")).toMatch(/^<\/tab>$/m);
  });
});

describe("v1 → v2 → v1 (보내기) — 코퍼스", () => {
  // 015 · 024 는 Notion v1 의 결함이 든 글, 021 은 Notion v1 이 코드 범위를 잃은 글이다 — 보낼 일이 없는 모양.
  it.each(keys.filter((k) => !["015", "021", "024"].includes(k)))("%s 가 제자리로 온다", (key) => {
    const v1 = read(key, "v1");
    expect(nfmV2ToV1(nfmV1ToV2(v1), PAGE).nfm).toBe(v1);
  });
});

describe("v2 → v1 규칙", () => {
  const toV1 = (v2: string) => nfmV2ToV1(v2, PAGE).nfm;

  it("서식 태그는 이웃 조각에 이어 연다", () => {
    expect(toV1("<b>굵게 </b><i><b>기울임</b></i><b> 끝</b>")).toBe("**굵게 *기울임* 끝**");
    expect(toV1('<span color="red"><u>밑줄</u></span> <s>취소</s>')).toBe(
      '<span color="red" underline="true">밑줄</span> ~~취소~~',
    );
  });

  it("escape — `_` · `&` 는 v1 에서 글자, `>` 는 v1 만 escape 한다", () => {
    expect(toV1("a\\_b \\&amp; x > y \\:smile\\: 10:30")).toBe(
      "a_b &amp; x \\> y \\:smile\\: 10:30",
    );
  });

  it("빈 블록 · 빈 인용 · 수식 · 줄바꿈", () => {
    expect(toV1("<p />\n\n>\n\n<quote>\n<p />\n\n안\n</quote>\n\n$x^2$ 와<br />둘째")).toBe(
      "<empty-block/>\n>\n>\n\t안\n$`x^2`$ 와<br>둘째",
    );
  });

  it("코드 언어는 v1 이름, 펜스 길이는 그대로", () => {
    expect(toV1("```py\nx\n```\n\n````markdown\n```js\n```\n````")).toBe(
      "```python\nx\n```\n````markdown\n```js\n```\n````",
    );
  });

  it("색 · 접는 제목 · 목록 · 할 일", () => {
    const v2 = [
      '<h2 color="blue">\n제목\n</h2>',
      '<toggle heading="h3" color="red">\n접는\n\n안\n</toggle>',
      '<ul>\n<li color="green">\n초록\n</li>\n</ul>',
      "1. 하나\n   - 자식",
      "- [x] 끝",
    ].join("\n\n");
    expect(toV1(v2)).toBe(
      [
        '## 제목 {color="blue"}',
        '### 접는 {toggle="true" color="red"}',
        "\t안",
        '- 초록 {color="green"}',
        "1. 하나",
        "\t- 자식",
        "- [x] 끝",
      ].join("\n"),
    );
  });

  it("멘션 · 날짜", () => {
    expect(
      toV1(
        '<mention url="https://app.notion.com/p/abc">글</mention> <mention url="user://u1" /> <date start="2026-12-04" start-time="10:00" />',
      ),
    ).toBe(
      '<mention-page url="https://app.notion.com/p/abc">글</mention-page> <mention-user url="user://u1"/> <mention-date start="2026-12-04" startTime="10:00"/>',
    );
  });

  it("북마크는 자리 태그로 — 주소 · 캡션을 따로 싣는다", () => {
    const { nfm, bookmarks } = nfmV2ToV1(
      '<bookmark source="https://example.com/a">\n캡션 \\*별\\*\n</bookmark>\n\n<bookmark source="https://example.com/b" />',
      PAGE,
    );
    const ids = bookmarkBlockIds(nfm);
    expect(ids).toHaveLength(2);
    expect(ids.map((id) => bookmarks.get(id))).toEqual([
      { url: "https://example.com/a", caption: "캡션 *별*" },
      { url: "https://example.com/b", caption: "" },
    ]);
    // 같은 북마크는 늘 같은 자리 — 받을 때마다 노트가 바뀌지 않는다.
    expect(nfmV2ToV1('<bookmark source="https://example.com/b" />', PAGE).nfm).toBe(
      nfm.split("\n")[1],
    );
  });
});

describe("v1 → v2 규칙", () => {
  it("v1 에서 글자인 것은 v2 에서도 글자 — 모르는 태그 · 맨 `$` · 글자 참조", () => {
    expect(nfmV1ToV2('<tab title="t">글</tab> $$ 하나 &amp; <span color="red">빨강</span>')).toBe(
      '\\<tab title="t">글\\</tab> \\$\\$ 하나 \\&amp; <span color="red">빨강</span>',
    );
    // 이미 escape 한 글자는 그대로.
    expect(nfmV1ToV2("\\<b\\> \\$")).toBe("\\<b\\> \\$");
  });

  // 2026-12-04 실측 — 같은 글을 v1 으로, 옮긴 글을 v2 로 만들어 블록을 견줬다(33줄 중 32줄 같음, 다른 하나는 아래).
  it("맨 `$` — v1 이 수식으로 읽는 것만 수식, 나머지는 글자", () => {
    const cases: Array<[string, string]> = [
      ["a $x^2$ b", "a $x^2$ b"],
      ["$x y$ z · 한$x$글 · ($x$)", "$x y$ z · 한$x$글 · ($x$)"],
      ["$$x$$ 안", "$x$ 안"],
      // v1 에서 글자 — 빈칸에 붙은 `$`, 영문 · 숫자 · `_` 에 붙은 `$`, 닫지 못한 `$`
      ["a $ b $ c", "a \\$ b \\$ c"],
      ["a$x$ b · $x$y · $x$5 · $x$_", "a\\$x\\$ b · \\$x\\$y · \\$x\\$5 · \\$x\\$_"],
      ["cost $5, then $x$ ok", "cost \\$5, then $x$ ok"],
      ["$x+1$5 then $y$", "\\$x+1\\$5 then $y$"],
      // v1 은 빈 수식을 만들지만 글자로 둔다 — 볼트 글의 뜻에 가깝다.
      ["text $$ text", "text \\$\\$ text"],
    ];
    for (const [v1, v2] of cases) expect(nfmV1ToV2(v1)).toBe(v2);
  });

  it("인용 · 목록 글이 블록 표지로 시작하면 escape — v2 는 그 안을 블록으로 읽는다", () => {
    expect(nfmV1ToV2("> - 항목\n- 1. 둘")).toBe("> \\- 항목\n\n- 1\\. 둘");
  });

  it("밑줄 · 수식 · 멘션 · 날짜", () => {
    expect(
      nfmV1ToV2(
        '<span underline="true" color="red">밑</span> $`x^2`$ <mention-user url="user://u1"/> <mention-date start="2026-12-04" startTime="10:00"/>',
      ),
    ).toBe(
      '<span color="red"><u>밑</u></span> $x^2$ <mention url="user://u1" /> <date start="2026-12-04" start-time="10:00" />',
    );
  });

  it("문단 · 목록 안의 그림은 다음 블록으로 — v2 는 400 으로 거절한다", () => {
    expect(nfmV1ToV2("앞 ![](https://x.y/a.png) 뒤")).toBe("앞 뒤\n\n![](https://x.y/a.png)");
    expect(nfmV1ToV2("![캡션](https://x.y/a.png)")).toBe("![캡션](https://x.y/a.png)");
  });

  it("블록 속성 · 자식 · 컨테이너", () => {
    const v1 = [
      '문단 {color="gray_bg"}',
      "\t자식",
      '## 접는 {toggle="true"}',
      "\t안",
      '<details color="red">',
      "<summary>토글</summary>",
      "\t속",
      "</details>",
      '<callout icon="💡">',
      "\t첫 줄",
      "</callout>",
      "<empty-block/>",
      "<table_of_contents/>",
      '<video src="https://x.y/v.mp4"></video>',
    ].join("\n");
    expect(nfmV1ToV2(v1)).toBe(
      [
        '<p color="gray_bg">',
        "문단",
        "",
        "자식",
        "</p>",
        "",
        '<toggle heading="h2">',
        "접는",
        "",
        "안",
        "</toggle>",
        "",
        '<toggle color="red">',
        "토글",
        "",
        "속",
        "</toggle>",
        "",
        '<callout icon="💡">',
        "첫 줄",
        "</callout>",
        "",
        "<p />",
        "",
        "<table-of-contents />",
        "",
        '<video source="https://x.y/v.mp4" />',
      ].join("\n"),
    );
  });

  it("북마크 — 주소를 알면 `<bookmark source>`, 볼트 링크로 다시 만든 것도", () => {
    const tag = `<unknown url="https://app.notion.com/p/${PAGE}#aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="bookmark"/>`;
    const known = { url: "https://example.com", caption: "캡_션" };
    expect(
      nfmV1ToV2(tag, { bookmarkOf: (id) => (id === "a".repeat(32) ? known : undefined) }),
    ).toBe('<bookmark source="https://example.com">캡\\_션</bookmark>');
    // 주소를 모르면 그대로 — Notion 이 거절하면 볼트의 링크로 다시 보낸다(`unknown-tag-fallback.ts`).
    expect(nfmV1ToV2(tag)).toBe(tag);
    expect(nfmV1ToV2('<bookmark url="https://example.com">캡션</bookmark>')).toBe(
      '<bookmark source="https://example.com">캡션</bookmark>',
    );
  });

  it("코드 몸통에 ``` 줄이 있으면 더 긴 펜스", () => {
    expect(nfmV1ToV2("````markdown\n```js\nx\n```\n````")).toBe(
      "````markdown\n```js\nx\n```\n````",
    );
  });
});
