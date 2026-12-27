/**
 * A2A envelope discipline: DataPart only (ADR-004 decision 1).
 *
 * Two part encodings exist in `@a2a-js/sdk` 1.3 and both are accepted here, because the gate and
 * the client may be built on either: the protobuf-derived shape of the 1.x types
 * (`part.content.$case === 'data'`) and the JSON-RPC shape of the A2A v0.3 wire format and the
 * SDK's `compat/v0_3` types (`part.kind === 'data'`). Anything else — a TextPart, a FilePart, a
 * part with no recognisable encoding — fails closed.
 */

export type PartClass = 'data' | 'text' | 'file' | 'unrecognised';

export interface EnvelopeInspection {
  /** Every part is a data part and at least one part is present. */
  ok: boolean;
  /** The `data` payloads, in envelope order. Empty when `ok` is false. */
  dataParts: unknown[];
  /** Classes of the parts that are not data parts, in envelope order. */
  offendingParts: PartClass[];
  reason?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function classifyKind(kind: string): PartClass {
  if (kind === 'data') return 'data';
  if (kind === 'text') return 'text';
  if (kind === 'file') return 'file';
  return 'unrecognised';
}

function classifyCase(discriminator: string): PartClass {
  if (discriminator === 'data') return 'data';
  if (discriminator === 'text') return 'text';
  if (discriminator === 'raw' || discriminator === 'url') return 'file';
  return 'unrecognised';
}

interface ClassifiedPart {
  class: PartClass;
  data?: unknown;
}

function classifyPart(part: unknown): ClassifiedPart {
  if (!isRecord(part)) return { class: 'unrecognised' };

  // A file name only ever belongs to a FilePart; its presence is enough to reject.
  if (typeof part.filename === 'string' && part.filename.length > 0) return { class: 'file' };
  if ('file' in part) return { class: 'file' };

  if (typeof part.kind === 'string') {
    const cls = classifyKind(part.kind);
    if (cls !== 'data') return { class: cls };
    if (!isRecord(part.data)) return { class: 'unrecognised' };
    return { class: 'data', data: part.data };
  }

  if (isRecord(part.content) && typeof part.content.$case === 'string') {
    const cls = classifyCase(part.content.$case);
    if (cls !== 'data') return { class: cls };
    if (!isRecord(part.content.value)) return { class: 'unrecognised' };
    return { class: 'data', data: part.content.value };
  }

  return { class: 'unrecognised' };
}

export function inspectEnvelope(envelope: unknown): EnvelopeInspection {
  if (!isRecord(envelope)) {
    return { ok: false, dataParts: [], offendingParts: [], reason: 'envelope is not an object' };
  }
  const parts = envelope.parts;
  if (!Array.isArray(parts) || parts.length === 0) {
    return { ok: false, dataParts: [], offendingParts: [], reason: 'envelope carries no parts' };
  }

  const dataParts: unknown[] = [];
  const offendingParts: PartClass[] = [];
  for (const part of parts) {
    const classified = classifyPart(part);
    if (classified.class === 'data') dataParts.push(classified.data);
    else offendingParts.push(classified.class);
  }

  if (offendingParts.length > 0) {
    return {
      ok: false,
      dataParts: [],
      offendingParts,
      reason: `envelope carries non-data parts: ${offendingParts.join(', ')}`,
    };
  }
  return { ok: true, dataParts, offendingParts };
}

/**
 * Rebuild an envelope with the single data part's payload replaced. The egress gateway uses it to
 * put the normalised message back where the transport expects it; an envelope with anything other
 * than exactly one data part is not something it will rebuild.
 */
export function replaceSingleDataPart(envelope: unknown, payload: unknown): unknown {
  const inspection = inspectEnvelope(envelope);
  if (!inspection.ok || inspection.dataParts.length !== 1) {
    throw new Error('envelope does not carry exactly one data part');
  }
  const clone = structuredClone(envelope) as Record<string, unknown>;
  const parts = clone.parts as Array<Record<string, unknown>>;
  const part = parts[0];
  if (!part) throw new Error('envelope lost its part while being cloned');
  if (typeof part.kind === 'string') part.data = payload;
  else (part.content as Record<string, unknown>).value = payload;
  return clone;
}
