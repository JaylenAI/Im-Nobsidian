import { isNotionValidationError } from "../notion/client.js";
import type { PropertyMapper } from "../notion/property-mapper.js";
import type { OverLimitSkip } from "../types/sync.js";

/**
 * 「한 개만」 으로 둔 파일 · 사람 · relation 속성.
 *
 * Notion 은 이런 속성에 둘을 보내면 요청 «전체» 를 거절한다(400 `Relation property <id> has a limit of 1, but 2
 * values were provided.` — 2026-12-22 실측). 행의 다른 속성까지 하나도 가지 않는다. 파일 · 사람의 제한은 스키마에
 * 실리지 않아 보내기 전에는 알 수 없다 — 거절된 속성만 빼고 다시 보낸다.
 */
const LIMIT_MESSAGE = /property (.+?) has a limit of (\d+)/i;

/** 값을 여럿 담고 «몇 개까지» 가 있는 속성 타입. */
const LIMITED_TYPES = ["people", "files", "relation"] as const;

export interface LimitedWrite<T> {
  /** 보낸 응답 — 빼고 나니 보낼 것이 없으면 null. */
  readonly result: T | null;
  /** 실제로 보낸 속성. */
  readonly sent: Record<string, unknown>;
  /** 한도 때문에 보내지 않은 속성 — Notion 에는 예전 값이 남아 있다. */
  readonly overLimit: OverLimitSkip["properties"];
}

/**
 * `properties` 를 보내고, 개수 한도로 거절되면 그 속성을 빼고 다시 보낸다. 거절된 요청은 아무것도 바꾸지 않는다.
 *
 * @param send 요청 하나. `properties` 가 비어도 부를지는 `sendEmpty` 로 정한다(행 만들기는 속성이 없어도 만든다).
 */
export async function sendWithinLimits<T>(
  properties: Readonly<Record<string, unknown>>,
  mapper: Pick<PropertyMapper, "nameOf">,
  send: (properties: Record<string, unknown>) => Promise<T>,
  sendEmpty = false,
): Promise<LimitedWrite<T>> {
  const sent = { ...properties };
  const overLimit: OverLimitSkip["properties"][number][] = [];
  for (;;) {
    if (!sendEmpty && Object.keys(sent).length === 0) return { result: null, sent, overLimit };
    try {
      return { result: await send(sent), sent, overLimit };
    } catch (error) {
      const refused = overLimitOf(error, sent, mapper);
      if (refused === null) throw error;
      delete sent[refused.name];
      overLimit.push(refused);
    }
  }
}

function overLimitOf(
  error: unknown,
  sent: Readonly<Record<string, unknown>>,
  mapper: Pick<PropertyMapper, "nameOf">,
): OverLimitSkip["properties"][number] | null {
  if (!isNotionValidationError(error)) return null;
  const match = LIMIT_MESSAGE.exec(error instanceof Error ? error.message : String(error));
  if (!match) return null;
  const limit = Number(match[2]);
  const name = mapper.nameOf(match[1]!);
  if (name !== null && Object.hasOwn(sent, name)) {
    return { name, limit, given: entriesOf(sent[name]) };
  }
  // 어느 속성인지 못 알아봐도 한도를 넘는 것이 하나뿐이면 그것이다.
  const over = Object.keys(sent).filter((key) => entriesOf(sent[key]) > limit);
  return over.length === 1 ? { name: over[0]!, limit, given: entriesOf(sent[over[0]!]) } : null;
}

function entriesOf(request: unknown): number {
  for (const type of LIMITED_TYPES) {
    const value = (request as Record<string, unknown> | null)?.[type];
    if (Array.isArray(value)) return value.length;
  }
  return 0;
}
