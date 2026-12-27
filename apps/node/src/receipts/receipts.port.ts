import type { PolicyReceiptAttribute } from '@cohort-agent/boundary';
import type { ReceiptSpanName } from '@cohort-agent/peer-attestation';
import type { SpanName } from '@cohort-agent/receipts';

/**
 * The port every step of the node emits a receipt through.
 *
 * The span names and the `cohort.*` attribute names are ADR-006's and come from
 * `@cohort-agent/receipts` (SUP-1244); what is here is only the shape of the
 * call. `emit` is synchronous on purpose — a caller must not be able to proceed
 * past a step without the receipt for it having been enqueued — while signing is
 * not, so `flush` is what guarantees the spans of a session, the closing
 * `handshake.outcome` among them, are written signed before it is closed.
 */
/**
 * Every span name the node can write.
 *
 * `SPAN` (SUP-1244) is ADR-006's table; `ReceiptSpanName` (SUP-1242) is what the
 * peer verifier the node hosts emits. The two lists almost agree — SUP-1242
 * writes `handshake.peer.proof`, which ADR-006's table does not name — so this
 * union is where that gap is visible rather than cast away. One of the two lists
 * should gain the name; until then the node accepts both, and the attributes are
 * spelled the same way by both.
 */
export type NodeSpanName = SpanName | ReceiptSpanName;

export interface NodeReceiptSpan {
  readonly name: NodeSpanName;
  readonly attributes: Readonly<Record<string, PolicyReceiptAttribute | undefined>>;
  /** `error` only when the step itself failed; a refusal is a normal outcome. */
  readonly status?: 'ok' | 'error';
}

export interface NodeReceipts {
  emit(span: NodeReceiptSpan): void;
  flush(): Promise<void>;
}

export const RECEIPTS = Symbol('RECEIPTS');
