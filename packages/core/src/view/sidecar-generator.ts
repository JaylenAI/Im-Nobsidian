import type { BasePropertySchema, DatabaseViewsConfig, ViewConfig } from "../types/view.js";
import { basesViewMappingOf, manualGroupOrder, type BasesViewType } from "./base-file-generator.js";
import { translateNotionFilter } from "./notion-filter-translator.js";
import { resolvePropertyName } from "./property-resolver.js";

/**
 * DB 사이드카(`<db>.notion.json`) — `.base` 로 표현할 수 없는 Notion DB 메타데이터를
 * 무손실 보존하는 단일 파일.
 *
 * ## 왜 필요한가 (I4·I7 "조용한 유실 금지")
 *
 * Obsidian Bases(`.base`)는 Notion DB 뷰의 일부만 표현한다:
 *   · 미지원 뷰(calendar/timeline/form/chart/map/dashboard)는 `.base` 에서 통째 누락.
 *   · 표현되는 뷰도 Notion **필터식·커버 크기/비율·컬럼 width/wrap·빈그룹 숨김** 등은
 *     Bases 문법에 대응이 없어 손실된다.
 *
 * 사이드카는 DB 스키마의 원본이기도 하다(ADR-036, v2) — 새 루트로 올린 DB 폴더를 push 가 이것으로
 * Notion DB 로 다시 만든다. 그래서 속성마다 다시 만드는 데 드는 설정(`definition`)과 인라인 여부를 적는다.
 * v1(옵션 이름만)도 읽는다(`sync/database-schema.ts`). `.base` 와 같은 폴더에 두어 사람이 발견할 수 있고
 * 도구가 다시 쓸 수 있다.
 *
 * ## 멱등성
 *
 * 매 pull 마다 재생성되므로 **결정적**이어야 한다(타임스탬프·실행시각 금지, 키 정렬).
 * 동일 DB 상태 → 동일 바이트 → drift 0 / churn 0.
 */
/** 이 도구가 쓴 사이드카의 표지 — 읽는 쪽은 이 값으로 사용자가 만든 JSON 과 가린다. */
export const SIDECAR_GENERATOR = "im-nobsidian";

/** 지금 쓰는 사이드카 형식 판. 판이 적히지 않은 옛 파일은 1 로 읽는다. */
export const SIDECAR_SCHEMA_VERSION = 2;

export interface NotionSidecar {
  readonly generator: typeof SIDECAR_GENERATOR;
  readonly schemaVersion: typeof SIDECAR_SCHEMA_VERSION;
  readonly databaseId: string;
  readonly databaseName: string;
  /** 페이지 본문 안에 놓인 인라인 DB 인가 — 다시 만들 때 같게. */
  readonly isInline: boolean;
  /** 속성 스키마 — 이름 정렬. `.base` displayName 만으로는 잃는 타입/옵션을 보존. */
  readonly properties: SidecarProperty[];
  /** 모든 뷰(표현/미표현 공통) — Notion 순서 유지. */
  readonly views: SidecarView[];
  /** 정직한 손실 리포트 — 무엇이 `.base` 에서 누락/degrade 됐는가. */
  readonly degraded: DegradeNote[];
  /** DB 자체의 꾸밈 — 있는 것만. 없으면 키가 없다(꾸밈 없는 DB 의 사이드카는 예전과 같은 바이트). */
  readonly appearance?: SidecarAppearance;
}

/**
 * DB 의 아이콘 · 커버 · 설명 · 제목 표시. `icon` · `cover` 는 페이지 frontmatter 와 같은 꼴
 * (`notion/decoration-values.ts`), `description` 은 NFM 한 줄.
 */
export interface SidecarAppearance {
  readonly icon?: string;
  readonly cover?: string;
  readonly description?: string;
  /** 보기 위에 DB 제목을 숨겼으면 false. 보이면(기본) 없다. */
  readonly showTitle?: false;
}

export interface SidecarProperty {
  readonly name: string;
  readonly id: string;
  readonly type: string;
  /** select/multi_select/status 옵션명(있으면). */
  readonly options?: string[];
  /** 다시 만드는 데 드는 타입별 설정(`view/property-definition.ts`). 타입 이름만으로 되면 없다. */
  readonly definition?: Readonly<Record<string, unknown>>;
}

export interface SidecarView {
  readonly id: string;
  readonly name: string;
  readonly notionType: string;
  /** Bases 대응 타입. `null` = `.base` 미표현(사이드카가 유일 보존처). */
  readonly basesType: BasesViewType | null;
  /** 원본 뷰 설정 중 의미 있는 항목(키 정렬). 빈 값은 생략. */
  readonly config: Record<string, unknown>;
}

export interface DegradeNote {
  readonly view: string;
  /**
   * `view-unrepresentable` = 뷰가 `.base` 에서 통째로 누락.
   * `view-degraded` = 뷰는 남지만 다른 타입으로 격하(달력→표 등).
   * `setting-dropped` = 뷰는 그대로지만 설정 하나가 빠짐.
   */
  readonly kind: "view-unrepresentable" | "view-degraded" | "setting-dropped";
  readonly detail: string;
}

/** `.base` 가 표현하지 못해 사이드카로만 보존되는 뷰 설정 키 → 사람용 사유. */
const DROPPED_SETTING_REASONS: Record<string, string> = {
  coverSize: "갤러리 커버 크기는 Bases 미지원",
  coverAspect: "갤러리 커버 비율은 Bases 미지원",
  viewRange: "캘린더 표시 범위(week/month)는 Bases 미지원",
  columnWidths: "컬럼 너비(width)는 Bases 미지원",
  columnWraps: "컬럼 줄바꿈(wrap)은 Bases 미지원",
  hideEmptyGroups: "빈 그룹 숨김은 Bases 미지원",
  manualGroupOrder: "수동 그룹 순서는 Bases 미지원 — 오름차순으로 격하",
};

export class SidecarGenerator {
  /**
   * 사이드카 객체를 빌드한다(순수 — I/O 없음). 직렬화는 {@link serialize} 가 담당.
   */
  build(options: {
    databaseId: string;
    databaseName: string;
    schema: Record<string, BasePropertySchema>;
    viewsConfig: DatabaseViewsConfig;
    isInline?: boolean;
    appearance?: SidecarAppearance;
  }): NotionSidecar {
    const degraded: DegradeNote[] = [];

    const properties = this.buildProperties(options.schema);
    const views = options.viewsConfig.views.map((v) => this.buildView(v, options.schema, degraded));

    // 정직성·안정성: 리포트를 (뷰명, kind, detail) 로 정렬해 결정적 순서 보장.
    degraded.sort(
      (a, b) =>
        a.view.localeCompare(b.view) ||
        a.kind.localeCompare(b.kind) ||
        a.detail.localeCompare(b.detail),
    );

    return {
      generator: SIDECAR_GENERATOR,
      schemaVersion: SIDECAR_SCHEMA_VERSION,
      databaseId: options.databaseId,
      databaseName: options.databaseName,
      isInline: options.isInline === true,
      properties,
      views,
      degraded,
      ...(options.appearance && Object.keys(options.appearance).length > 0
        ? { appearance: options.appearance }
        : {}),
    };
  }

  /**
   * 사이드카를 결정적 JSON 문자열로 직렬화한다(키 재귀 정렬 + 말미 개행).
   * 동일 입력 → 동일 바이트 → 멱등(drift/churn 0).
   */
  serialize(sidecar: NotionSidecar): string {
    return stableStringify(sidecar) + "\n";
  }

  private buildProperties(schema: Record<string, BasePropertySchema>): SidecarProperty[] {
    return Object.entries(schema)
      .map(([name, prop]): SidecarProperty => {
        const options = prop.options?.map((o) => o.name).filter((n) => n.length > 0);
        return {
          name,
          id: prop.id,
          type: prop.type,
          ...(options && options.length > 0 ? { options } : {}),
          ...(prop.definition ? { definition: prop.definition } : {}),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private buildView(
    view: ViewConfig,
    schema: Record<string, BasePropertySchema>,
    degraded: DegradeNote[],
  ): SidecarView {
    const mapping = basesViewMappingOf(view.type);
    const basesType = mapping.type;
    const viewName = view.name || view.type;

    if (basesType === null) {
      degraded.push({
        view: viewName,
        kind: "view-unrepresentable",
        detail: `'${view.type}' 뷰는 Obsidian Bases 대응이 없어 .base 에서 누락 — 사이드카로만 보존`,
      });
    } else if (mapping.degradeReason) {
      degraded.push({
        view: viewName,
        kind: "view-degraded",
        detail: `'${view.type}' 뷰: ${mapping.degradeReason}`,
      });
    }

    const config = this.extractConfig(view, schema, basesType, viewName, degraded);

    return {
      id: view.id,
      name: viewName,
      notionType: view.type,
      basesType,
      config,
    };
  }

  /**
   * 뷰 설정 중 의미 있는 항목을 추출한다. `.base` 가 표현 못하는 항목(필터·커버크기 등)은
   * config 에 보존하면서 동시에 degrade 리포트에 1줄씩 기록한다(표현되는 뷰에 한해 —
   * 미표현 뷰는 이미 view-unrepresentable 로 통째 보고됨).
   */
  private extractConfig(
    view: ViewConfig,
    schema: Record<string, BasePropertySchema>,
    basesType: BasesViewType | null,
    viewName: string,
    degraded: DegradeNote[],
  ): Record<string, unknown> {
    const config: Record<string, unknown> = {};
    const noteDrop = (key: string): void => {
      if (basesType !== null && DROPPED_SETTING_REASONS[key]) {
        degraded.push({
          view: viewName,
          kind: "setting-dropped",
          detail: DROPPED_SETTING_REASONS[key]!,
        });
      }
    };

    if (view.filter !== undefined && view.filter !== null) {
      config["filter"] = view.filter;
      this.noteFilterDegrade(view.filter, schema, basesType, viewName, degraded);
    }
    if (view.sorts && view.sorts.length > 0) config["sorts"] = view.sorts;
    if (view.groupBy) {
      config["groupBy"] = view.groupBy;
      if (view.groupBy.hideEmptyGroups) noteDrop("hideEmptyGroups");
      // 보드의 수동 차례는 칸반 groupOrder 로 옮긴다 — 옮기지 못하는 것만 알린다.
      if (
        view.groupBy.sort === "manual" &&
        !(
          view.type === "board" &&
          manualGroupOrder(view.groupBy, groupProperty(view.groupBy, schema))
        )
      ) {
        noteDrop("manualGroupOrder");
      }
    }
    if (view.cover) config["cover"] = view.cover;
    if (view.coverSize) {
      config["coverSize"] = view.coverSize;
      noteDrop("coverSize");
    }
    if (view.coverAspect) {
      config["coverAspect"] = view.coverAspect;
      noteDrop("coverAspect");
    }
    if (view.datePropertyId) config["datePropertyId"] = view.datePropertyId;
    if (view.datePropertyName) config["datePropertyName"] = view.datePropertyName;
    if (view.viewRange) {
      config["viewRange"] = view.viewRange;
      noteDrop("viewRange");
    }

    // push 가 새 DB 에 같은 보기를 만드는 원본(ADR-036). 속성 이름은 빼고 id 만 — 이름은 속성 목록이 말한다.
    if (view.configuration) config["configuration"] = withoutPropertyNames(view.configuration);
    if (view.quickFilters) config["quickFilters"] = view.quickFilters;

    if (view.properties && view.properties.length > 0) {
      config["properties"] = view.properties;
      if (view.properties.some((p) => p.width !== undefined)) noteDrop("columnWidths");
      if (view.properties.some((p) => p.wrap !== undefined)) noteDrop("columnWraps");
    }

    return config;
  }

  /**
   * 필터 손실을 **실제로 못 옮긴 것만** 보고한다.
   *
   * 예전엔 필터가 있기만 하면 "Notion 필터식은 .base 로 표현되지 않음"을 무조건 찍었다.
   * 이제 `.base` 가 뷰별 `filters:` 를 내보내므로 그 문구는 대부분의 경우 거짓이다.
   * 거짓 degrade 는 진짜 degrade 를 묻어 버리므로, `.base` 와 **같은 번역기**를 돌려
   * 남은 것만 적는다(두 산출물이 어긋날 여지를 없앤다).
   */
  private noteFilterDegrade(
    filter: unknown,
    schema: Record<string, BasePropertySchema>,
    basesType: BasesViewType | null,
    viewName: string,
    degraded: DegradeNote[],
  ): void {
    if (basesType === null) return;

    const { node, untranslated } = translateNotionFilter(filter, schema, (id) =>
      resolvePropertyName(id, schema),
    );

    for (const reason of untranslated) {
      degraded.push({
        view: viewName,
        kind: "setting-dropped",
        detail: `필터 일부 누락 — ${reason}`,
      });
    }

    // 사유조차 못 남긴 채 통째로 실패한 경우(문법 자체를 못 알아본 필터).
    if (node === null && untranslated.length === 0) {
      degraded.push({
        view: viewName,
        kind: "setting-dropped",
        detail: "필터 누락 — Notion 필터식을 해석하지 못해 .base 에 옮기지 못함",
      });
    }
  }
}

/** `property_name` · `date_property_name` 처럼 속성 이름을 적은 칸을 뺀다 — 이름을 바꿔도 보기 설정은 그대로다. */
function withoutPropertyNames(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutPropertyNames);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!key.endsWith("property_name")) out[key] = withoutPropertyNames(item);
  }
  return out;
}

/**
 * 키를 재귀 정렬한 결정적 JSON 직렬화기. 배열 순서는 보존(뷰/속성의 원본 순서가 유의미),
 * 객체 키만 사전순 정렬해 동일 입력에 동일 바이트를 보장한다.
 */
function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value), null, 2);
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/** 보기를 묶는 속성의 스키마 — 이름이 없으면 id 로 찾는다. */
function groupProperty(
  groupBy: { readonly propertyId: string; readonly propertyName?: string },
  schema: Record<string, BasePropertySchema>,
): BasePropertySchema | undefined {
  const name = groupBy.propertyName ?? resolvePropertyName(groupBy.propertyId, schema);
  return name === undefined ? undefined : schema[name];
}
