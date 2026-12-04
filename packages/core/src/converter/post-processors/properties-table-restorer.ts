import type { Processor, ProcessorInput, ProcessorOutput } from "../../types/convert.js";
import { MARKER_BRAND_RE } from "../../constants/markers.js";
import { getLogger } from "../../utils/logger.js";
import { splitFrontmatter } from "../../utils/frontmatter.js";

const YAML_PROPERTIES_REGEX = new RegExp(
  "```yaml\\n# " + MARKER_BRAND_RE + ":properties\\n([\\s\\S]*?)```\\n*(?:---\\n*)?",
);

const LEGACY_TABLE_REGEX =
  /^\s*\| Property\s*\| Value\s*\|\n\s*\|\s*-{3,}\s*\|\s*-{3,}\s*\|\n((?:\|[^\n]+\|\n?)+)\n*---\n*/;

/** 본문 첫머리에 페이지의 속성 블록(push 가 페이지 본문에 싣는 frontmatter)이 있나. */
export function hasPropertiesBlock(markdown: string): boolean {
  return YAML_PROPERTIES_REGEX.test(markdown) || LEGACY_TABLE_REGEX.test(markdown);
}

export class PropertiesTableRestorer implements Processor {
  readonly name = "PropertiesTableRestorer";
  readonly order = 5;

  process(input: ProcessorInput): ProcessorOutput {
    if (input.context.direction !== "pull") {
      return { content: input.content, metadata: input.metadata };
    }

    const yamlMatch = input.content.match(YAML_PROPERTIES_REGEX);
    if (yamlMatch) {
      if (input.context.parentMode === "database") {
        return this.dropFromRow(input, YAML_PROPERTIES_REGEX);
      }
      return this.restoreFromYaml(input, yamlMatch);
    }

    const tableMatch = input.content.match(LEGACY_TABLE_REGEX);
    if (tableMatch) {
      if (input.context.parentMode === "database") {
        return this.dropFromRow(input, LEGACY_TABLE_REGEX);
      }
      return this.restoreFromTable(input, tableMatch);
    }

    return { content: input.content, metadata: input.metadata };
  }

  /**
   * DB 행 본문 첫머리의 속성 블록은 예전 push 가 행을 페이지로 밀며 잘못 끼운 것이다(S-02).
   * 행의 속성은 Notion 속성이 정본이다 — 블록 값으로 덮으면 Notion 에서 고친 속성이 옛 값으로
   * 보인다. 그래서 값은 버리고 블록만 걷어 낸다. Notion 쪽 블록은 이 행의 본문을 다음에
   * push 할 때 사라진다.
   */
  private dropFromRow(input: ProcessorInput, pattern: RegExp): ProcessorOutput {
    getLogger().warn(
      `[Im-Nobsidian] DB 행 본문 첫머리의 속성 블록을 뺌 — 예전 버전이 잘못 끼운 것이고 ` +
        `속성은 Notion 속성 값을 따른다: ${input.context.filePath}`,
    );
    return {
      content: input.content.replace(pattern, "").trimStart(),
      metadata: input.metadata,
    };
  }

  private restoreFromYaml(input: ProcessorInput, match: RegExpMatchArray): ProcessorOutput {
    const yamlContent = match[1]!;
    const fakeDocument = `---\n${yamlContent}---\n`;

    // 키-값으로 읽히지 않으면(깨진 YAML · 목록) 블록을 본문에 그대로 둔다 — 걷어 내면 사라진다.
    let parsed: Record<string, unknown>;
    try {
      const result = splitFrontmatter(fakeDocument);
      if (!result.hasFrontmatter) return { content: input.content, metadata: input.metadata };
      parsed = result.data;
    } catch {
      return { content: input.content, metadata: input.metadata };
    }

    // 아이콘 · 커버는 페이지의 것이 이긴다 — 블록의 키 뒤에 둔다(행 노트와 같은 차례).
    const { icon, cover, ...received } = (input.metadata.properties ?? {}) as Record<
      string,
      unknown
    >;
    // 제목은 페이지 제목이 정본이다 — 예전 push 가 블록에 적은 `title` 은 버린다. 받으면 Notion 에서 바꾼 제목 대신 블록의
    // 옛 제목이 노트에 남고, 다음 push 가 Notion 제목을 그 옛 제목으로 되돌렸다(2026-12-04 실측).
    const blockKeys = Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== "title"));
    const properties: Record<string, unknown> = {
      ...received,
      ...blockKeys,
      ...(cover !== undefined ? { cover } : {}),
      ...(icon !== undefined ? { icon } : {}),
    };

    const content = input.content.replace(YAML_PROPERTIES_REGEX, "").trimStart();

    return {
      content,
      metadata: { ...input.metadata, properties },
    };
  }

  private restoreFromTable(input: ProcessorInput, match: RegExpMatchArray): ProcessorOutput {
    const rows = match[1]!.trim().split("\n");
    const properties: Record<string, unknown> = {
      ...(input.metadata.properties as Record<string, unknown> | undefined),
    };

    for (const row of rows) {
      const cells = row
        .split("|")
        .map((c) => c.trim())
        .filter(Boolean);
      if (cells.length >= 2) {
        const key = cells[0]!;
        const rawValue = cells[1]!;
        properties[key] = parseLegacyValue(rawValue);
      }
    }

    const content = input.content.replace(LEGACY_TABLE_REGEX, "").trimStart();

    return {
      content,
      metadata: { ...input.metadata, properties },
    };
  }
}

function parseLegacyValue(raw: string): unknown {
  if (raw === "" || raw === "null") return null;
  if (raw === "true") return true;
  if (raw === "false") return false;

  const unquoted = stripQuotes(raw);
  const num = Number(unquoted);
  if (!isNaN(num) && unquoted.trim() !== "") return num;

  if (unquoted.includes(", ")) {
    const parts = unquoted.split(", ");
    const looksLikeArray = parts.every((p) => p.split(/\s+/).length <= 3);
    if (looksLikeArray) {
      return parts.map((v) => {
        const n = Number(v);
        return !isNaN(n) && v.trim() !== "" ? n : v;
      });
    }
  }

  if (unquoted.startsWith("{") || unquoted.startsWith("[")) {
    try {
      return JSON.parse(unquoted);
    } catch {
      return unquoted;
    }
  }

  return unquoted;
}

function stripQuotes(s: string): string {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}
