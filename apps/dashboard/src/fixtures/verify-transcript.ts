/**
 * NOT FIXTURE DATA — this is `cohort-agent verify`'s own output, captured from a run.
 *
 * Every other transcript in this repository's stories is written by a designer; this one is what
 * the CLI classified over the receipt bundle five real nodes produced in the end-to-end suite,
 * copied here line for line so the closing scene is reviewed against the thing that will be filmed
 * rather than against an imitation of it (SUP-1287). The digests, counts and hostnames in it are a
 * local run's, not a deployment's.
 *
 * To refresh it after a change to what `verify` prints:
 *
 * ```bash
 * COHORT_VERIFY_LINES_OUT=$PWD/apps/dashboard/src/fixtures/verify-transcript.json \
 *   pnpm nx run @cohort-agent/verify:test -- --run src/__tests__/verify-session.e2e.spec.ts
 * ```
 *
 * then paste the lines below. The budget it has to meet — 24 lines of 100 characters, inside
 * `SceneFrame` with nothing hidden — is asserted by that suite and by the `InTheFrame` story.
 */
import type { VerifyLine } from '@/lib/session';

export const verifyTranscript: VerifyLine[] = [
  { kind: 'headline', text: 'VERIFIED' },
  {
    kind: 'ok',
    text: 'Clinic clinic.conf-apps.superprotocol.dev  hardware-bound signer, root pinned, digest 45ef61b52212',
  },
  {
    kind: 'ok',
    text: 'Lab A  lab-a.conf-apps.superprotocol.dev   hardware-bound signer, root pinned, digest 45ef61b52212',
  },
  {
    kind: 'ok',
    text: 'Lab B  lab-b.conf-apps.superprotocol.dev   hardware-bound signer, root pinned, digest 45ef61b52212',
  },
  {
    kind: 'ok',
    text: 'Pharma pharma.conf-apps.superprotocol.dev  hardware-bound signer, root pinned, digest 45ef61b52212',
  },
  { kind: 'ok', text: "341 span signatures verify, bound to each node's digest, 4 of 5 re-checked against evidence" },
  { kind: 'ok', text: 'Cedar policies replayed, 24 of 24 decisions reproduced' },
  { kind: 'ok', text: 'Passport chains narrow at every link, deepest depth 1' },
  { kind: 'ok', text: 'Clinic  PSI result hash matches the CohortResult provenance' },
  { kind: 'ok', text: 'Clinic -> Pharma  ADMITTED — permitted by clinic-aggregates' },
  { kind: 'ok', text: 'Clinic -> Lab A   ADMITTED — permitted by clinic-aggregates' },
  { kind: 'ok', text: 'Clinic -> Lab B   DECLINED — forbidden by within-passport-ceiling' },
  { kind: 'ok', text: 'Clinic -> Lab C   BLOCKED — digest not approved, 0 bytes of payload' },
  { kind: 'ok', text: 'Lab A -> Clinic   ADMITTED — permitted by clinic-aggregates' },
  { kind: 'ok', text: 'Lab B -> Clinic   DECLINED — no boundary policy permits the proposed exchange' },
  { kind: 'ok', text: 'Pharma -> Clinic  ADMITTED — permitted by clinic-aggregates' },
  { kind: 'warn', text: 'Root quotes: no TEE evidence to re-check, the pin-time verdict stands, 6 roots' },
  { kind: 'warn', text: 'Lab C: no archived evidence, no observed key binding — refused, nothing to re-check' },
  { kind: 'warn', text: 'Model endpoint signer: not hardware-bound, and no archived evidence to re-check' },
  { kind: 'warn', text: '13 approved peers of 4 organizations were not asked in this session' },
  { kind: 'dim', text: '5 nodes, 341 spans, offline re-check against anchor/, 0.3 s' },
];
