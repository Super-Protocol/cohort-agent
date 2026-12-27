import type { SignerBinding } from '@super-protocol/swarm-attestation';

/**
 * The receipt port.
 *
 * `packages/receipts` (SUP-1244) implements it over a signing OpenTelemetry `SpanProcessor`;
 * the content — span names and `cohort.*` attributes — is fixed here by ADR-006 section 7, so
 * the two packages agree on it without depending on each other. Only the transport is stubbed
 * while that package is unmerged, never the content.
 */
export type ReceiptAttributeValue = string | number | boolean | readonly string[];

export type ReceiptSpanName =
  | 'handshake.peer.tls'
  | 'handshake.peer.evidence'
  | 'handshake.peer.digest'
  | 'handshake.peer.identity'
  | 'handshake.peer.proof'
  | 'handshake.outcome';

export interface ReceiptSpan {
  name: ReceiptSpanName;
  /** Keys are written without the `cohort.` prefix; the emitter adds it. */
  attributes: Record<string, ReceiptAttributeValue | undefined>;
}

export interface ReceiptEmitter {
  emit(span: ReceiptSpan): void;
}

/** Drops every span. Only for code paths that have no session yet; never a production default. */
export const nullReceiptEmitter: ReceiptEmitter = { emit: () => undefined };

/**
 * Keeps spans in memory — what the tests assert on.
 *
 * TODO(SUP-1244): the gate binds this today because `packages/receipts` is still a placeholder.
 * When the signing span processor lands, the gate's `RECEIPTS` provider binds the adapter over
 * it instead, and this stays test-only. Nothing about the span content changes.
 */
export class RecordingReceiptEmitter implements ReceiptEmitter {
  readonly spans: ReceiptSpan[] = [];

  emit(span: ReceiptSpan): void {
    this.spans.push(span);
  }

  named(name: ReceiptSpanName): ReceiptSpan[] {
    return this.spans.filter((span) => span.name === name);
  }
}

/** `cohort.`-prefixed attributes, which is how they appear in OTLP (ADR-006 decision 4). */
export function prefixedAttributes(span: ReceiptSpan): Record<string, ReceiptAttributeValue> {
  const out: Record<string, ReceiptAttributeValue> = {};
  for (const [key, value] of Object.entries(span.attributes)) {
    if (value !== undefined) out[`cohort.${key}`] = value;
  }
  return out;
}

/**
 * `kind/challenge/binding` — a stable one-line encoding of what the evidence signer's
 * certificate proves, so `verify` can print it and a receipt can carry it as one attribute.
 */
export function encodeSignerBinding(binding: SignerBinding): string {
  const challenge = binding.challengeType ?? 'none';
  const subtype = binding.challengeSubtype ? `(${binding.challengeSubtype})` : '';
  return `${binding.kind}/${challenge}${subtype}/${binding.hardwareBound ? 'hardware-bound' : 'not-hardware-bound'}`;
}
