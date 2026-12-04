/**
 * Notion 회의록 블록(P29) — 볼트에서는 읽기 전용 콜아웃, 보낼 때는 여는 태그만. 2026-12-04 실측: 회의록이 빠진 본문은 Notion 이
 * 거절했고(노트를 고쳐 올릴 수 없었다), 여는 태그만 보내면 회의록이 내용째 남았다.
 */
import { describe, it, expect } from "vitest";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";
import { nfmV1ToV2 } from "../../src/converter/nfm-v2.js";
import { meetingNotesToCallouts } from "../../src/converter/meeting-notes.js";

const URL =
  "https://app.notion.com/p/0123456789abcdef0123456789abcdef#fedcba9876543210fedcba9876543210";
const MARKER = `%%im-nobsidian:meeting-notes:url=${encodeURIComponent(URL)}%%`;

describe("회의록(P29)", () => {
  it("받기 — 제목 · 구역 글을 콜아웃으로, 빈 구역은 뺀다", () => {
    const nfm = [
      `<meeting-notes view-url="${URL}" legacy="true">`,
      "주간 회의",
      "<meeting-notes-section-summary>",
      "\t- 결정 하나",
      "</meeting-notes-section-summary>",
      "<meeting-notes-section-notes></meeting-notes-section-notes>",
      "</meeting-notes>",
      "끝",
    ].join("\n");
    expect(notionEnhancedToObsidian(nfm)).toBe(
      `> [!meeting] 주간 회의 ${MARKER}\n> **요약**\n> - 결정 하나\n끝`,
    );
  });

  it("받기 — v2 가 `<br>` 로 이은 빈 구역 태그는 남지 않는다", () => {
    const nfm = `<meeting-notes view-url="${URL}" legacy="true">\n\t회의 메모\n\n\t<meeting-notes-section-summary></meeting-notes-section-summary><br><meeting-notes-section-notes></meeting-notes-section-notes>\n</meeting-notes>`;
    expect(meetingNotesToCallouts(nfm)).toBe(
      `<callout icon="\u{1F399}">\n\t회의 메모 ${MARKER}\n</callout>`,
    );
  });

  it("보내기 — 콜아웃은 여는 태그 하나, 안의 글은 보내지 않는다(v1 · v2)", () => {
    const note = `앞\n\n> [!meeting] 주간 회의 ${MARKER}\n> **요약**\n> - 볼트에서 고친 글\n\n뒤`;
    const sent = obsidianToNotionEnhanced(note);
    expect(sent).toBe(
      `앞\n\n<meeting-notes readOnlyViewMeetingNoteUrl="${URL}">\n</meeting-notes>\n\n뒤`,
    );
    expect(nfmV1ToV2(sent)).toContain(`<meeting-notes view-url="${URL}" />`);
  });

  it("보내기 — 예전 pull 이 날 태그로 남긴 회의록도 여는 태그 하나로", () => {
    const old = `앞\n\n<meeting-notes view-url="${URL}" legacy="true">\n\n  회의\n\n  <meeting-notes-section-summary></meeting-notes-section-summary><br><meeting-notes-section-notes></meeting-notes-section-notes>\n\n</meeting-notes>\n\n뒤`;
    expect(obsidianToNotionEnhanced(old)).toBe(
      `앞\n\n<meeting-notes readOnlyViewMeetingNoteUrl="${URL}">\n</meeting-notes>\n\n뒤`,
    );
  });

  it("왕복 — 받은 노트를 다시 받으면 같다", () => {
    const nfm = `<meeting-notes view-url="${URL}" legacy="true">\n회의\n</meeting-notes>`;
    const once = notionEnhancedToObsidian(nfm);
    expect(obsidianToNotionEnhanced(once)).toBe(
      `<meeting-notes readOnlyViewMeetingNoteUrl="${URL}">\n</meeting-notes>`,
    );
  });
});

describe("회의록 — v1 형식(P29)", () => {
  it("받기 — `readOnlyViewMeetingNoteUrl` · 탭 들여쓴 `<summary>` 구역", () => {
    const nfm = `<meeting-notes readOnlyViewMeetingNoteUrl="${URL}">\n\t회의 메모\n\t<summary>\n\t\t요약 글\n\t</summary>\n\t<notes>\n\t</notes>\n</meeting-notes>`;
    expect(meetingNotesToCallouts(nfm)).toBe(
      `<callout icon="\u{1F399}">\n\t회의 메모 ${MARKER}\n\t**요약**\n\t요약 글\n</callout>`,
    );
  });
});

describe("회의록 — v2 를 v1 으로 옮긴 꼴(P29)", () => {
  it("escape 된 구역 태그(`\\>`)도 지운다", () => {
    const nfm = `<meeting-notes view-url="${URL}" legacy="true">\n\t회의 메모\n\t<meeting-notes-section-summary\\></meeting-notes-section-summary\\><br><meeting-notes-section-notes\\></meeting-notes-section-notes\\>\n</meeting-notes>`;
    expect(meetingNotesToCallouts(nfm)).toBe(
      `<callout icon="\u{1F399}">\n\t회의 메모 ${MARKER}\n</callout>`,
    );
  });
});

describe("회의록 — 볼트 꼴 되살리기(P29)", () => {
  it("Notion 에서 바뀐 회의록 글은 로컬 글로 되돌리지 않는다", async () => {
    const { restoreLocalForm } = await import("../../src/converter/local-form.js");
    const { sentForm } = await import("../../src/converter/sent-form.js");
    const { createDefaultPipeline } = await import("../../src/converter/pipeline-factory.js");
    const pipeline = createDefaultPipeline();
    const sent = (note: string) =>
      sentForm(pipeline, note, { direction: "pull", path: "markdown-api", filePath: "a.md" });
    const local = `> [!meeting] 회의 ${MARKER}\n> 옛 요약\n`;
    const pulled = `> [!meeting] 회의 ${MARKER}\n> 새 요약\n`;
    expect(restoreLocalForm(pulled, local, sent)).toBe(pulled);
  });
});
