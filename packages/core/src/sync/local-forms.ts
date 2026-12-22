import { placeHeadingMarkersBelow } from "../converter/heading-markers.js";
import type { ConversionPipeline } from "../converter/pipeline.js";
import { LocalFormRestorer } from "../converter/post-processors/local-form-restorer.js";
import { sentForm } from "../converter/sent-form.js";
import type { ConversionContext, ProcessorMetadata } from "../types/convert.js";
import { compactNotionId } from "../utils/id.js";

/** Notion id — 이것이 남은 노트는 링크 패스가 링크를 더 푼다. */
const NOTION_ID_RE = /[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/;

interface PendingForm {
  readonly local: string;
  readonly context: ConversionContext;
  readonly children: ProcessorMetadata["remoteChildren"];
}

/**
 * 링크를 푼 뒤 로컬 표기를 한 번 더 되살린다(ADR-075).
 *
 * 받는 변환은 원본 노트의 표기를 보낼 꼴이 같은 자리에서 되살린다. 처음 받는 볼트에서는 그때 링크의 대상이 아직 없어
 * 원본의 `[[폴더/회의]]` 와 받은 `[[notion:<id>]]` 가 다른 꼴이고, 그 블록의 다른 표기(콜아웃 접힘 …)도 되살아나지 않았다.
 */
export class LocalForms {
  private readonly pending = new Map<string, PendingForm>();
  private readonly restorer: LocalFormRestorer;

  constructor(pipeline: ConversionPipeline) {
    this.restorer = new LocalFormRestorer((note, context, children) =>
      sentForm(pipeline, note, context, children),
    );
  }

  clear(): void {
    this.pending.clear();
  }

  /** 방금 받아 변환한 노트 — 풀 링크가 남았으면 원본 노트를 기억한다. */
  remember(
    pageId: string,
    content: string,
    context: ConversionContext,
    { localContent, remoteChildren }: ProcessorMetadata,
  ): void {
    const key = compactNotionId(pageId);
    if (localContent === undefined || !NOTION_ID_RE.test(content)) this.pending.delete(key);
    else this.pending.set(key, { local: localContent, context, children: remoteChildren });
  }

  /** 링크를 푼 노트에 원본의 표기를 되살린다. */
  restore(pageId: string, content: string): string {
    const form = this.pending.get(compactNotionId(pageId));
    if (!form) return content;
    const { content: restored } = this.restorer.process({
      content,
      context: form.context,
      metadata: { localContent: form.local, remoteChildren: form.children },
    });
    return placeHeadingMarkersBelow(restored);
  }
}
