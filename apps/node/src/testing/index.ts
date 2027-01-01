/**
 * A whole cohort of real nodes, in one process.
 *
 * Exported as a subpath so that the dashboard's end-to-end test can stand the
 * same five organizations up and film a browser against them (SUP-1249), rather
 * than keeping a second, slightly different copy of the setup. Only the
 * platform's Deployment Evidence is a fixture here; above that line everything is
 * the application.
 *
 * Nothing in a deployment imports this: `apps/node`'s image starts
 * `dist/main.js`, and `RecordingReceipts` signs nothing.
 */
/**
 * The synthetic corpora and the deterministic model the suites drive the agent with.
 *
 * Re-exported from here because `apps/verify`'s end-to-end suite runs `verify` over a session this
 * cohort produced (SUP-1250), and a second copy of "where the Clinic's notes are" would be a second
 * answer to it.
 */
export { DeterministicModel } from '../agent/__tests__/deterministic-model.js';
export {
  CLINIC_DATASET,
  LAB_A_DATASET,
  LAB_A_SHARED_WITH_CLINIC,
  LAB_B_DATASET,
  PHARMA_BRIEF,
} from '../agent/__tests__/local-records.js';
export type { CohortOptions, PackModelEndpoint } from './cohort.js';
export {
  CLINIC_PROPOSAL,
  CLOUD_BUILD,
  Cohort,
  hostnameOf,
  type Peer,
  readCommittedPack,
  repoRoot,
  rootPassportFor,
} from './cohort.js';
export {
  type FakeIdentityProvider,
  REALM_DEFAULT_ROLES,
  startIdentityProvider,
  type TokenClaims,
} from './identity-provider.js';
export { policySetNaming, policySetWithout } from './policy-sets.js';
export { type RecordedArtifact, RecordingBundle } from './recording-bundle.js';
export { RecordingReceipts } from './recording-receipts.js';
export { SigningRecordingReceipts } from './signing-recording-receipts.js';
