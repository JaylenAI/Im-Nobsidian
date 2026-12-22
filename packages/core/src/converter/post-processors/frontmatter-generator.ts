import type { Processor, ProcessorInput, ProcessorOutput } from "../../types/convert.js";
import { mergeRowFrontmatter } from "../frontmatter-merge.js";
import { restoreLinkMarkersInValue } from "../link-restore.js";
import {
  joinFrontmatter,
  opensAsFrontmatter,
  splitFrontmatter,
  stringifyFrontmatter,
} from "../../utils/frontmatter.js";

export class FrontmatterGenerator implements Processor {
  readonly name = "FrontmatterGenerator";
  readonly order = 90;

  process(input: ProcessorInput): ProcessorOutput {
    const content = this.withProperties(input);
    // 속성이 없는데 본문이 구분선으로 시작하면 그 아래 글이 속성이 된다 — 빈 줄 하나로 떼어 놓는다(P30). push 는
    // 본문 앞의 빈 줄을 보내지 않는다.
    const bare = content.trimEnd() === input.content.trimEnd();
    const guarded = bare && input.context.direction === "pull" && opensAsFrontmatter(content);
    return { content: guarded ? `\n${content}` : content, metadata: input.metadata };
  }

  private withProperties(input: ProcessorInput): string {
    const properties = input.metadata.properties as Record<string, unknown> | undefined;
    if (!properties || Object.keys(properties).length === 0) return input.content;

    // Pull 시 속성 값에 박힌 위키링크/임베드 보존 마커를 [[...]] 로 복원한다.
    const pull = input.context.direction === "pull";
    const normalized = normalizeProperties(properties, pull);

    // 받은 속성을 로컬 frontmatter 에 키마다 합친다 — 키 차례 · 값이 같은 키의 적은 모양(`[a, b]` · 따옴표 · 주석)을
    // 지킨다(F-08). 행은 로컬에만 있는 키도 둔다. 페이지는 frontmatter 전부가 본문의 속성 블록으로 오가므로 로컬의
    // 키도 모두 Notion 이 정한다 — 블록에서 지운 키는 지운다. 예전에는 페이지의 키 하나만 달라도 모든 키를 받은
    // 모양으로 다시 적었다(합친 노트의 `tags: [a]` 가 줄마다 쓴 목록이 됐다).
    const { localContent, notionKeys } = input.metadata;
    const owned =
      notionKeys ?? (localContent === undefined ? undefined : frontmatterKeys(localContent));
    const merged =
      pull && localContent !== undefined && owned
        ? mergeRowFrontmatter(localContent, normalized, new Set(owned))
        : null;
    return merged
      ? joinFrontmatter(merged, input.content)
      : stringifyFrontmatter(input.content, normalized);
  }
}

function normalizeProperties(
  props: Record<string, unknown>,
  restoreMarkers: boolean,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(props)) {
    const restored = restoreMarkers ? restoreLinkMarkersInValue(value) : value;
    const normalized = normalizeValue(restored);
    if (normalized !== undefined) {
      result[key] = normalized;
    }
  }

  return result;
}

function normalizeValue(value: unknown): unknown {
  // 빈 속성은 적지 않는다 — 빈 목록과 같다. Notion 의 빈 글 · 선택 · 날짜 · 숫자는 null 로 오고, 적으면
  // 행마다 `메모: null` 이 남는다(B4). push 는 빈 값과 없는 키를 같게 본다(`diffRowProperties`).
  if (value === null) return undefined;

  if (value instanceof Date) {
    return normalizeDate(value.toISOString());
  }

  if (typeof value === "string") {
    return normalizeDate(value);
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;
    return value;
  }

  if (typeof value === "object" && value !== null && "start" in value) {
    const dateObj = value as { start: string; end?: string | null };
    const normalized = {
      start: normalizeDate(dateObj.start),
      ...(dateObj.end ? { end: normalizeDate(dateObj.end) } : {}),
    };
    return normalized;
  }

  return value;
}

const MIDNIGHT_RE = /T00:00:00(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})/;

function normalizeDate(dateStr: string): string {
  if (typeof dateStr !== "string") return dateStr;
  if (MIDNIGHT_RE.test(dateStr)) {
    return dateStr.split("T")[0] ?? dateStr;
  }
  return dateStr;
}

/** 노트 frontmatter 의 키 — 읽지 못하면 없다(받은 대로 쓴다). */
function frontmatterKeys(note: string): string[] | undefined {
  try {
    const split = splitFrontmatter(note);
    return split.hasFrontmatter ? Object.keys(split.data) : undefined;
  } catch {
    return undefined;
  }
}
