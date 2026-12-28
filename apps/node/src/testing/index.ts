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
export { policySetWithout } from './policy-sets.js';
export { RecordingReceipts } from './recording-receipts.js';
