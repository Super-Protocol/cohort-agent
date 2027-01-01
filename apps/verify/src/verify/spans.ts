import { payloadsFromSpansFile, RESOURCE_ATTRIBUTES, type ReceiptPayload } from '@cohort-agent/receipts';
import { BUNDLE, Bundle } from './bundle.js';

/**
 * One receipt, as `verify` reads it out of a bundle's OTLP file.
 *
 * `payload` is the object a signature covers — `{resource, scope, span}` exactly as ADR-006
 * decision 2 fixes it — and is kept beside the decoded view so step 4 re-canonicalises the same
 * object the writer signed rather than a re-serialisation of this struct.
 *
 * Attribute keys are the `cohort.`-prefixed ones OTLP carries; `attribute()` takes the
 * unprefixed name from architecture section 7's table, which is how the ADR writes them.
 */
export interface Receipt {
  readonly node: string;
  readonly spanId: string;
  readonly name: string;
  readonly payload: ReceiptPayload;
  readonly attributes: Readonly<Record<string, AttributeValue>>;
  readonly resourceAttributes: Readonly<Record<string, AttributeValue>>;
  /** OTLP status code: 2 is ERROR. A refusal is a normal outcome and stays unset. */
  readonly error: boolean;
}

export type AttributeValue = string | number | boolean | string[];

const PREFIX = 'cohort.';

/** Every receipt a node wrote, in file order, or `undefined` when there is no spans file. */
export function receiptsOf(bundle: Bundle, node: string): Receipt[] | undefined {
  const text = bundle.text(BUNDLE.spans(node));
  if (text === undefined) return undefined;
  let payloads: ReceiptPayload[];
  try {
    payloads = payloadsFromSpansFile(text);
  } catch {
    return [];
  }
  return payloads.map((payload) => decode(node, payload));
}

function decode(node: string, payload: ReceiptPayload): Receipt {
  const span = payload.span as {
    spanId?: unknown;
    name?: unknown;
    attributes?: unknown;
    status?: { code?: unknown };
  };
  return {
    node,
    spanId: typeof span.spanId === 'string' ? span.spanId : '',
    name: typeof span.name === 'string' ? span.name : '',
    payload,
    attributes: attributesOf(span.attributes),
    resourceAttributes: attributesOf((payload.resource as { attributes?: unknown } | undefined)?.attributes),
    error: span.status?.code === 2,
  };
}

/** OTLP `KeyValue[]` as a map, with the `cohort.` prefix stripped. */
function attributesOf(raw: unknown): Record<string, AttributeValue> {
  const out: Record<string, AttributeValue> = {};
  if (!Array.isArray(raw)) return out;
  for (const entry of raw as Array<{ key?: unknown; value?: unknown }>) {
    if (typeof entry.key !== 'string') continue;
    const value = anyValue(entry.value);
    if (value === undefined) continue;
    out[entry.key.startsWith(PREFIX) ? entry.key.slice(PREFIX.length) : entry.key] = value;
  }
  return out;
}

/** The OTLP `AnyValue` shapes this application writes: string, int, bool and string arrays. */
function anyValue(raw: unknown): AttributeValue | undefined {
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
 * The instant a receipt covers, in milliseconds, or nothing where its timestamps are not readable.
 *
 * The clocks a bundle is read against come from here and not from the manifest, which nothing
 * signs: a span's timestamps are inside the signature step 4 checks, so a reader who moved one
 * moved it where a signature can be held to it. `BigInt('not-a-number')` throws, and a bundle is a
 * document a stranger hands you — an edited timestamp must come out as a finding of some step, not
 * as a `SyntaxError` that takes the whole run down before a line has been printed.
 */
export function spanTimes(receipt: Receipt): { startedAt?: number; endedAt?: number } {
  const span = receipt.payload.span as { startTimeUnixNano?: unknown; endTimeUnixNano?: unknown };
  const startedAt = millisecondsOf(span.startTimeUnixNano);
  const endedAt = millisecondsOf(span.endTimeUnixNano);
  return {
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
  };
}

function millisecondsOf(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  try {
    return Number(BigInt(value) / 1_000_000n);
  } catch {
    return undefined;
  }
}

export function text(value: AttributeValue | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function list(value: AttributeValue | undefined): string[] {
  if (Array.isArray(value)) return value;
  return typeof value === 'string' && value.length > 0 ? [value] : [];
}

export function count(value: AttributeValue | undefined): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

/** The node facts every one of a node's receipts carries as Resource attributes. */
export interface NodeFacts {
  sessionId?: string;
  spiffeId?: string;
  evidenceDigest?: string;
  cloudBuild?: string;
  evidenceHost?: string;
}

export function nodeFactsOf(receipt: Receipt): NodeFacts {
  const attribute = (key: string): string | undefined =>
    text(receipt.resourceAttributes[key.startsWith(PREFIX) ? key.slice(PREFIX.length) : key]);
  return {
    sessionId: attribute(RESOURCE_ATTRIBUTES.sessionId),
    spiffeId: attribute(RESOURCE_ATTRIBUTES.spiffeId),
    evidenceDigest: attribute(RESOURCE_ATTRIBUTES.evidenceDigest),
    cloudBuild: attribute(RESOURCE_ATTRIBUTES.cloudBuild),
    evidenceHost: attribute(RESOURCE_ATTRIBUTES.evidenceHost),
  };
}

/** Every `{spanId, jws}` line of a node's signature file, or `undefined` when there is none. */
export function signaturesOf(bundle: Bundle, node: string): Map<string, string> | undefined {
  const text = bundle.text(BUNDLE.signatures(node));
  if (text === undefined) return undefined;
  const signatures = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (line.trim().length === 0) continue;
    try {
      const parsed = JSON.parse(line) as { spanId?: unknown; jws?: unknown };
      if (typeof parsed.spanId === 'string' && typeof parsed.jws === 'string') {
        signatures.set(parsed.spanId, parsed.jws);
      }
    } catch {
      // A line that is not JSON is a signature that does not cover any span, which step 4
      // reports as a span without a signature rather than swallowing here.
    }
  }
  return signatures;
}
