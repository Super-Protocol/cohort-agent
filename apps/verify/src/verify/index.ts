/**
 * `cohort-agent verify` — the one tool a sceptic runs (ADR-006 decision 6, SUP-1250).
 *
 * It is a consumer of the packages the node is built from — `boundary`, `egress`, `passport`,
 * `receipts`, `schemas` — and of the BUSL-1.1 attestation packages, which are allowed here and in
 * `policy pin-root` and nowhere else (ADR-002, SUP-1260). Nothing in it reaches the network unless
 * `--collateral` asks for it.
 */

export { BUNDLE, Bundle, BundleReadError, isSafeBundleKey } from './bundle.js';
export { type AssembleParams, type AssembleResult, assembleBundle, RECEIPTS_PATH } from './fetch.js';
export { linesOf, type RenderOptions, renderJson, renderText, type VerifyLine } from './render.js';
export {
  type Finding,
  STEP_IDS,
  type StepId,
  type StepResult,
  type StepStatus,
  type VerifyReport,
} from './report.js';
export { type VerifyOptions, verifyBundle } from './verify.js';
