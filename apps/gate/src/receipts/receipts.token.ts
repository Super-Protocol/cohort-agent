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
