import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base';

/**
 * The signed object: a span's OTLP JSON form together with its Resource and InstrumentationScope
 * (ADR-006 decision 2). Produced by the standard serializer, so the bytes on disk are untouched
 * standard OTLP and `verify` can rebuild exactly this object from the bundle's `spans/` file.
 */
export interface ReceiptPayload {
  resource: unknown;
  scope: unknown;
  span: unknown;
}

interface OtlpRequest {
  resourceSpans?: Array<{
    resource?: unknown;
    scopeSpans?: Array<{ scope?: unknown; spans?: unknown[] }>;
  }>;
}

const decoder = new TextDecoder();

function serialize(spans: ReadableSpan[]): OtlpRequest {
  return JSON.parse(decoder.decode(JsonTraceSerializer.serializeRequest(spans))) as OtlpRequest;
}

/** One span as `{resource, scope, span}`. */
export function toReceiptPayload(span: ReadableSpan): ReceiptPayload {
  const request = serialize([span]);
  const resourceSpan = request.resourceSpans?.[0];
  const scopeSpan = resourceSpan?.scopeSpans?.[0];
  const otlpSpan = scopeSpan?.spans?.[0];
  if (!resourceSpan || !scopeSpan || otlpSpan === undefined) {
    throw new Error('the OTLP serializer produced no span');
  }
  return { resource: resourceSpan.resource, scope: scopeSpan.scope, span: otlpSpan };
}

/** Every `{resource, scope, span}` in an `ExportTraceServiceRequest`, in file order. */
export function fromOtlpRequest(request: unknown): ReceiptPayload[] {
  const typed = request as OtlpRequest;
  const out: ReceiptPayload[] = [];
  for (const resourceSpan of typed.resourceSpans ?? []) {
    for (const scopeSpan of resourceSpan.scopeSpans ?? []) {
      for (const span of scopeSpan.spans ?? []) {
        out.push({ resource: resourceSpan.resource, scope: scopeSpan.scope, span });
      }
    }
  }
  return out;
}

/**
 * Regroup signed payloads into one standard `ExportTraceServiceRequest`. Spans are grouped by
 * their resource and scope exactly as the serializer groups them, so the file a customer's APM
 * reads and the objects the signatures cover are the same objects.
 */
export function toOtlpRequest(payloads: readonly ReceiptPayload[]): unknown {
  const groups = new Map<string, { resource: unknown; scopes: Map<string, { scope: unknown; spans: unknown[] }> }>();
  for (const payload of payloads) {
    const resourceKey = JSON.stringify(payload.resource);
    let group = groups.get(resourceKey);
    if (!group) {
      group = { resource: payload.resource, scopes: new Map() };
      groups.set(resourceKey, group);
    }
    const scopeKey = JSON.stringify(payload.scope);
    let scope = group.scopes.get(scopeKey);
    if (!scope) {
      scope = { scope: payload.scope, spans: [] };
      group.scopes.set(scopeKey, scope);
    }
    scope.spans.push(payload.span);
  }
  return {
    resourceSpans: [...groups.values()].map((group) => ({
      resource: group.resource,
      scopeSpans: [...group.scopes.values()].map((scope) => ({
        scope: scope.scope,
        spans: scope.spans,
      })),
    })),
  };
}

export function spanIdOf(payload: ReceiptPayload): string {
  const span = payload.span as { spanId?: unknown };
  if (typeof span.spanId !== 'string') throw new Error('OTLP span carries no spanId');
  return span.spanId;
}

/**
 * A span attribute, in the shapes this application writes (ADR-006 section 7).
 *
 * The same union the emitters declare — `PolicyReceiptAttribute` in
 * `@cohort-agent/boundary` and `ReceiptAttributeValue` in
 * `@cohort-agent/peer-attestation` — because {@link decodeReceipt} is the inverse
 * of the `prefixedAttributes` both of them write through.
 */
export type ReceiptAttribute = string | number | boolean | string[];

/** One signed payload, read back as the span the node emitted. */
export interface DecodedReceipt {
  spanId: string;
  name: string;
  /** Attributes with the `cohort.` prefix stripped, as the emitter spelled them. */
  attributes: Record<string, ReceiptAttribute>;
  /** The span's start time: when the step the receipt records happened. */
  at: Date;
  /** OTLP status 2. A refusal is a normal outcome and is not an error. */
  error: boolean;
}

const ATTRIBUTE_PREFIX = 'cohort.';

/**
 * Decode a signed payload into the span it was written from.
 *
 * The inverse of {@link toReceiptPayload} as far as a reader of the journal needs
 * it: the name, the span attributes with their `cohort.` prefix stripped, the span
 * id and the time. Nothing about the resource, which carries the node facts every
 * receipt of one store repeats.
 *
 * It is here rather than at the one call site because the journal is the only
 * record of a session that outlives the process (SUP-1438): a node that re-opens a
 * store on its claim reads its own spans back through this, and what it gets has
 * to be the object the emitter passed in — a second spelling of the attribute
 * names is how a replayed session ends up projecting nothing.
 */
export function decodeReceipt(payload: ReceiptPayload): DecodedReceipt {
  const span = payload.span as {
    spanId?: unknown;
    name?: unknown;
    attributes?: unknown;
    startTimeUnixNano?: unknown;
    status?: { code?: unknown };
  };
  return {
    spanId: typeof span.spanId === 'string' ? span.spanId : '',
    name: typeof span.name === 'string' ? span.name : '',
    attributes: attributesOf(span.attributes),
    at: timeOf(span.startTimeUnixNano),
    error: span.status?.code === 2,
  };
}

/** OTLP `KeyValue[]` as a map, with the `cohort.` prefix stripped. */
function attributesOf(raw: unknown): Record<string, ReceiptAttribute> {
  const out: Record<string, ReceiptAttribute> = {};
  if (!Array.isArray(raw)) return out;
  for (const entry of raw as Array<{ key?: unknown; value?: unknown }>) {
    if (typeof entry.key !== 'string') continue;
    const value = anyValue(entry.value);
    if (value === undefined) continue;
    out[entry.key.startsWith(ATTRIBUTE_PREFIX) ? entry.key.slice(ATTRIBUTE_PREFIX.length) : entry.key] = value;
  }
  return out;
}

/** The OTLP `AnyValue` shapes this application writes: string, int, bool and string arrays. */
function anyValue(raw: unknown): ReceiptAttribute | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  if (typeof value.stringValue === 'string') return value.stringValue;
  if (typeof value.boolValue === 'boolean') return value.boolValue;
  if (typeof value.intValue === 'string') return Number(value.intValue);
  if (typeof value.intValue === 'number') return value.intValue;
  if (typeof value.doubleValue === 'number') return value.doubleValue;
  const array = (value.arrayValue as { values?: unknown } | undefined)?.values;
  if (Array.isArray(array)) {
    return array.map((item) => String(anyValue(item) ?? '')).filter((item) => item.length > 0);
  }
  return undefined;
}

/**
 * Nanoseconds as a `Date`, and the epoch for a value that is not a number.
 *
 * A span with an unreadable timestamp is still a receipt — it was signed and it is
 * evidence — so it is kept and dated the one way that cannot be mistaken for a
 * real time, rather than dropped from the replay.
 */
function timeOf(raw: unknown): Date {
  if (typeof raw !== 'string' && typeof raw !== 'number') return new Date(0);
  try {
    return new Date(Number(BigInt(raw) / 1_000_000n));
  } catch {
    return new Date(0);
  }
}
