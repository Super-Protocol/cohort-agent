import type { ReceiptEmitter } from '@cohort-agent/peer-attestation';

/**
 * Injection token for the receipt port.
 *
 * `packages/receipts` (SUP-1244) provides the signing OpenTelemetry implementation; until it
 * lands the gate binds a recorder, so the content of every span is already what ADR-006 fixes
 * and only the transport is missing.
 */
export const RECEIPTS = Symbol('RECEIPTS');

export type { ReceiptEmitter };

/**
 * The transport the receipts are written to, before the tap that feeds the
 * inbound verdicts of the public status page (SUP-1249).
 *
 * Separate from {@link RECEIPTS} for the same reason the node separates them: a
 * suite replaces the transport, and replacing the tapped emitter itself would
 * leave the status page empty in exactly the tests that drive the protocol.
 */
export const RECEIPT_SINK = Symbol('GATE_RECEIPT_SINK');
