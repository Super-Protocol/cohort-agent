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
