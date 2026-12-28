/**
 * NOT FIXTURE DATA — this is `cohort-agent verify`'s own output, captured from a run.
 *
 * Every other transcript in this repository's stories is written by a designer; these two are what
 * the CLI classified over the receipt bundle five real nodes produced in the end-to-end suite,
 * copied here line for line so the closing scene is reviewed against the thing that will be filmed
 * rather than against an imitation of it (SUP-1287). The digests, counts and hostnames in them are a
 * local run's, not a deployment's.
 *
 * To refresh them after a change to what `verify` prints:
 *
 * ```bash
 * COHORT_VERIFY_LINES_OUT=$PWD/apps/dashboard/src/fixtures/verify-transcript.json \\
 * COHORT_VERIFY_FAILED_LINES_OUT=$PWD/apps/dashboard/src/fixtures/verify-failed.json \\
 *   pnpm nx run @cohort-agent/verify:test -- --run src/__tests__/verify-session.e2e.spec.ts
 * ```
 *
 * then paste the lines below. The budget they have to meet — 24 lines of 100 characters, inside
 * `SceneFrame` with nothing hidden — is asserted by that suite and by the two `InTheFrame` stories.
 */
import type { VerifyLine } from '@/lib/session';

/** The verified session: the last scene of the storyboard. */
export const verifyTranscript: VerifyLine[] = [
  { kind: 'headline', tone: 'ok', text: 'VERIFIED' },
  { kind: 'ok', text: 'Clinic clinic.conf-apps.superprotocol.dev  hardware-bound signer, digest 45ef61b52212' },
  { kind: 'ok', text: 'Lab A  lab-a.conf-apps.superprotocol.dev   hardware-bound signer, digest 45ef61b52212' },
  { kind: 'ok', text: 'Lab B  lab-b.conf-apps.superprotocol.dev   hardware-bound signer, digest 45ef61b52212' },
  { kind: 'ok', text: 'Pharma pharma.conf-apps.superprotocol.dev  hardware-bound signer, digest 45ef61b52212' },
  { kind: 'ok', text: "6 cloud roots pinned by their officers, every node's evidence chains to one" },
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

/**
 * The same session with one receipt edited — the suite's tampered-span case.
 *
 * The failure frame is the one the demonstration is *about*: a sceptic is being shown that the
 * check can come out the other way. It is reviewed at recording size for the same reason the
 * verified one is.
 *
 * Its `×` line is in the camera vocabulary too since SUP-1289: the party is the display name its
 * pack approved, and the span id is the same eight characters every other handle on a frame is cut
 * to. `--verbose` carries `clinic: span 5349c6569a475bfe …` in full.
 */
export const verifyFailedTranscript: VerifyLine[] = [
  { kind: 'headline', tone: 'fail', text: 'NOT VERIFIED' },
  { kind: 'fail', text: 'Clinic: span 5349c656 (handshake.outcome): signature verification failed' },
  { kind: 'ok', text: 'Clinic clinic.conf-apps.superprotocol.dev  hardware-bound signer, digest 45ef61b52212' },
  { kind: 'ok', text: 'Lab A  lab-a.conf-apps.superprotocol.dev   hardware-bound signer, digest 45ef61b52212' },
  { kind: 'ok', text: 'Lab B  lab-b.conf-apps.superprotocol.dev   hardware-bound signer, digest 45ef61b52212' },
  { kind: 'ok', text: 'Pharma pharma.conf-apps.superprotocol.dev  hardware-bound signer, digest 45ef61b52212' },
  { kind: 'ok', text: "6 cloud roots pinned by their officers, every node's evidence chains to one" },
  { kind: 'ok', text: "340 span signatures verify, bound to each node's digest, 4 of 5 re-checked against evidence" },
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
