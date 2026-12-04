/**
 * Notion 회의록 블록(`<meeting-notes>`, P29) — 볼트에서는 읽기 전용 콜아웃, Notion 에는 여는 태그만 돌려보낸다.
 *
 * 2026-12-04 실측:
 * - 받기: `<meeting-notes view-url="…" legacy="true">` 안에 제목 줄과 `<meeting-notes-section-summary|notes|transcript>`
 *   구역이 온다. 예전에는 날 태그가 들여써지고 구역 사이에 `<br>` 이 끼어 볼트에 그대로 남았다
 * - 보내기: 회의록 내용은 API 로 쓸 수 없다. 회의록이 빠진 본문은 Notion 이 「회의록을 지운다」 며 거절해 그 노트를 고쳐 올릴
 *   수 없었다. 여는 태그(`view-url`)만 보내면 Notion 이 회의록을 내용째 그대로 둔다(빈 태그 · 스스로 닫는 태그 모두)
 *
 * 그래서 받을 때는 제목 · 구역 글을 콜아웃(`[!meeting]`)으로 보이고 머리줄 마커에 `view-url` 을 둔다. 보낼 때는 그 콜아웃을
 * 통째로 여는 태그로 바꾼다 — 볼트에서 콜아웃 안을 고쳐도 Notion 에 가지 않는다(API 한계).
 */
import { MARKER_BRAND_RE, MARKER_PAYLOAD_CHAR } from "../constants/markers.js";

/** 볼트에서 회의록 콜아웃의 아이콘 · 종류(`callout-types`). */
export const MEETING_NOTES_ICON = "\u{1F399}";

/** 구역 태그 이름 → 볼트에서 보이는 이름. */
const SECTION_LABELS: Readonly<Record<string, string>> = {
  summary: "요약",
  notes: "노트",
  transcript: "녹취록",
};

const MEETING_NOTES_RE =
  /^([\t ]*)<meeting-notes\b([^>]*?)\s*(?:\/>|>([\s\S]*?)^[\t ]*<\/meeting-notes>)[\t ]*$/gm;
/** 회의록 주소 — v2 는 `view-url`, v1 은 `readOnlyViewMeetingNoteUrl`(2026-12-04 실측). */
const VIEW_URL_RE = /\b(?:view-url|readOnlyViewMeetingNoteUrl)="([^"]*)"/;
/**
 * 구역 태그 — v2 는 `<meeting-notes-section-summary>`, v1 은 `<summary>` · `<notes>` · `<transcript>`. v2 를 v1 으로 옮기면
 * 글로 읽힌 태그의 `>` 가 `\>` 로 온다.
 */
const SECTION_TAG_RE = /<(\/?)(?:meeting-notes-section-([a-z]+)|(summary|notes|transcript))\\?>/g;

/** pull — 회의록 태그를 콜아웃으로. 제목이 없으면 「회의록」. */
export function meetingNotesToCallouts(nfm: string): string {
  return nfm.replace(MEETING_NOTES_RE, (whole, indent: string, attrs: string, inner?: string) => {
    const url = VIEW_URL_RE.exec(attrs)?.[1];
    if (url === undefined) return whole;
    const lines = sectionLines(inner ?? "");
    const titleAt = lines.findIndex((line) => line.trim() !== "");
    const title = titleAt >= 0 ? lines[titleAt]!.trim() : "회의록";
    const body = (titleAt >= 0 ? lines.slice(titleAt + 1) : lines).filter(
      (line, i, all) => line.trim() !== "" || (i > 0 && all[i - 1]!.trim() !== ""),
    );
    while (body.length > 0 && body[body.length - 1]!.trim() === "") body.pop();
    const marker = `%%${MARKER_BRAND_RE}:meeting-notes:url=${encodeURIComponent(url)}%%`;
    return [
      `${indent}<callout icon="${MEETING_NOTES_ICON}">`,
      `${indent}\t${title} ${marker}`,
      ...body.map((line) => (line.trim() === "" ? "" : `${indent}\t${line.replace(/^\t/, "")}`)),
      `${indent}</callout>`,
    ].join("\n");
  });
}

/**
 * 구역 태그를 이름 줄로 — 빈 구역은 뺀다. v2 로 받으면 한 줄짜리 구역 태그들이 문단 하나로 읽혀 `<br>` 로 이어져 오고, 구역
 * 안의 블록은 탭 한 단계 더 들여써 온다 — 둘 다 편다.
 */
function sectionLines(inner: string): string[] {
  const split = inner
    .replace(/(<\/?meeting-notes-section-[a-z]+\\?>)[\t ]*(?:<br\s*\/?>)+/g, "$1\n")
    .replace(/(?:<br\s*\/?>)+[\t ]*(<\/?meeting-notes-section-)/g, "\n$1")
    // v1 은 제목 · 구역을 탭 한 단계 들여써 보낸다 — 회의록 안의 첫 단계를 편다.
    .replace(/^\t/gm, "");
  const out: string[] = [];
  let pending: string | null = null;
  let inSection = false;
  for (const raw of split.split("\n")) {
    for (const m of raw.matchAll(SECTION_TAG_RE)) {
      const name = m[2] ?? m[3]!;
      if (m[1] === "") {
        pending = SECTION_LABELS[name] ?? name;
        inSection = true;
      } else {
        pending = null;
        inSection = false;
      }
    }
    let line = raw.replace(SECTION_TAG_RE, "");
    if (line.trim() === "") {
      out.push("");
      continue;
    }
    if (inSection) line = line.replace(/^\t/, "");
    if (pending !== null) {
      out.push(`**${pending}**`);
      pending = null;
    }
    out.push(line);
  }
  return out;
}

const OBSIDIAN_MEETING_RE = new RegExp(
  `^([\\t ]*)>[\\t ]*\\[!meeting\\][+-]?[^\\n]*?%%${MARKER_BRAND_RE}:meeting-notes:url=(${MARKER_PAYLOAD_CHAR}+?)%%[^\\n]*(?:\\n\\1>[^\\n]*)*`,
  "gm",
);

/**
 * push — 회의록 콜아웃을 여는 태그로. 콜아웃 안의 글은 보내지 않는다(Notion 이 둔다). v0.23 까지 받은 노트에 날 태그
 * (`<meeting-notes …>` … `</meeting-notes>`)로 남은 회의록도 같은 태그로 — 그대로 보내면 Notion 이 회의록을 지운다며 거절했다.
 */
export function calloutsToMeetingNotes(content: string): string {
  const raw = content.replace(MEETING_NOTES_RE, (whole, indent: string, attrs: string) => {
    const url = VIEW_URL_RE.exec(attrs)?.[1];
    return url === undefined ? whole : meetingNotesTag(indent, url);
  });
  return raw.replace(OBSIDIAN_MEETING_RE, (_whole, indent: string, url: string) =>
    meetingNotesTag(indent, decodeURIComponent(url)),
  );
}

/**
 * 노트의 회의록 콜아웃 글 — 볼트의 꼴을 되살릴지 가를 때 견준다(`local-form`). 콜아웃 안의 글은 보내지 않아 보낼 꼴로는 다름을
 * 알 수 없다 — Notion 에서 회의록이 바뀌어도 예전 글이 남았다.
 */
export function meetingNotesText(note: string): string {
  return [...note.matchAll(OBSIDIAN_MEETING_RE)].map((m) => m[0]).join("\n");
}

/**
 * 보낼 회의록 태그(v1) — v1 API 는 `readOnlyViewMeetingNoteUrl` 여닫는 태그만 받는다(`view-url` 은 400). v2 로 보낼 때는
 * `nfm-v2` 가 `<meeting-notes view-url="…" />` 로 바꾼다(2026-12-04 실측: 두 버전 모두 여는 태그만으로 회의록이 남는다).
 */
function meetingNotesTag(indent: string, url: string): string {
  return `${indent}<meeting-notes readOnlyViewMeetingNoteUrl="${url}">\n${indent}</meeting-notes>`;
}

/**
 * 회의록 콜아웃을 자리 글자 하나로 — 콜아웃 밖이 같은지 견줄 때 쓴다(두 볼트 판정기, `audit/vault-judge`). 콜아웃 안의 글은
 * 보내지 않아(API 한계) 볼트마다 다를 수 있다.
 */
export function withoutMeetingNotes(note: string): string {
  return note.replace(OBSIDIAN_MEETING_RE, "\u0000");
}
