/**
 * Signed OpenTelemetry receipts: the span processor, the span signer and the
 * bundle writer and reader (ADR-006).
 *
 * Owned by SUP-1244. Consumers depend on the `Receipts` port only, so a step
 * that emits a receipt never knows whether the transport writes to disk, to an
 * OTLP collector or to a test double.
 */
export const PACKAGE_NAME = '@cohort-agent/receipts';
