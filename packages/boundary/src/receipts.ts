import type { SpanName } from '@cohort-agent/receipts';

/**
 * The sink an evaluation writes its receipt to.
 *
 * Structural on purpose: the span names and the `cohort.*` attribute names are
 * ADR-006's and come from `@cohort-agent/receipts` (SUP-1244); the transport is
 * the node's (`apps/node/src/receipts`), and the gate has its own
 * (`ReceiptEmitter`, SUP-1242). All three satisfy this shape, so the engine
 * depends on none of them.
 */
export type PolicyReceiptAttribute = string | number | boolean | readonly string[];

export interface PolicyReceiptSpan {
  readonly name: SpanName;
  readonly attributes: Readonly<Record<string, PolicyReceiptAttribute | undefined>>;
}

export interface PolicyReceipts {
  emit(span: PolicyReceiptSpan): void;
}
