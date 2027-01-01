/**
 * Signed OpenTelemetry receipts: the span processor, the span signer, the append-only store and
 * the bundle writer (ADR-006).
 *
 * Owned by SUP-1244. `apps/node` wires the recorder into its own SDK; nothing here reaches the
 * network, and the signing key never leaves the workload.
 */
export { RESOURCE_ATTRIBUTES, SPAN, type SpanName, TRACER_NAME } from './attributes.js';
export {
  type BundleManifest,
  type ExportOptions,
  type ExportResult,
  exportBundle,
  hashTree,
  MANIFEST_FILE,
  payloadsFromSpansFile,
} from './bundle.js';
export { type CliOutput, runBundleCli, USAGE } from './cli.js';
export {
  buildIdentityDocument,
  IDENTITY_JWS_TYP,
  type IdentityCheck,
  type IdentityDocument,
  type IdentityInput,
  verifyIdentityDocument,
} from './identity.js';
export { jcs, sha256Hex } from './jcs.js';
export { type DetachedVerification, RECEIPT_JWS_TYP, signDetached, verifyDetached } from './jws.js';
export { generateNodeKey, importPublicKey, type NodeKeyPair, RECEIPT_KEY_ALG } from './keys.js';
export {
  type DecodedReceipt,
  decodeReceipt,
  fromOtlpRequest,
  type ReceiptAttribute,
  type ReceiptPayload,
  spanIdOf,
  toOtlpRequest,
  toReceiptPayload,
} from './otlp.js';
export { createNodeResource, type NodeIdentityFacts } from './resource.js';
export { SigningSpanProcessor, UnsignedSpansError } from './signing-span-processor.js';
export {
  AppendOnlyViolation,
  InvalidReceiptPath,
  type ReceiptEntry,
  ReceiptStore,
} from './store.js';
export {
  createReceiptRecorder,
  type ReceiptRecorder,
  type ReceiptRecorderOptions,
} from './tracer.js';
export type { CryptoKeyRef } from './webcrypto.js';
