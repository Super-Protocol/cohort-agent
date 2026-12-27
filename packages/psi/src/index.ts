/**
 * The private-set-intersection party: one `PsiParty` interface over
 * `@openmined/psi.js` in cardinality mode with `DataStructure::Raw`, the
 * configuration measured in SUP-1239. Nothing from the library leaks out, so
 * the WebAssembly binding can be replaced by a native one without touching the
 * node.
 *
 * Owned by SUP-1246.
 */
export { PsiError, type PsiErrorOptions, type PsiStep } from './errors.js';
export { packFrames, unpackFrames } from './frames.js';
export { inputSizeBucket } from './inputs.js';
export { assertSetSizesWithinLimit, DEFAULT_FPR, INT64_MAX, maxSetSize, type SetSizes } from './limits.js';
export {
  createPsiClient,
  createPsiServer,
  PSI_DATA_STRUCTURE,
  PSI_LIBRARY,
  PSI_PROTOCOL,
  PSI_ROUNDS,
  type PsiClientParty,
  type PsiParty,
  type PsiPartyOptions,
  type PsiServerParty,
  type PsiSessionFacts,
} from './party.js';

export const PACKAGE_NAME = '@cohort-agent/psi';
