import { describe, expect, it } from 'vitest';

import { DisplayNames } from '../verify/brief.js';
import type { Finding } from '../verify/report.js';
import { StepRecorder } from '../verify/report.js';
import type { Receipt } from '../verify/spans.js';
import { checkOutcomes } from '../verify/steps/outcomes.js';
import type { LoadedTrust } from '../verify/trust.js';

/**
 * Which of a pair's rounds gets the line on camera (SUP-1361).
 *
 * The closing scene is one line per pair of parties, and a pair is several signed rounds: a probe,
 * a retry, the answer. The verdict on that line is the **last** round's, so the reason beside it
 * has to be the last round's refusal too — and the recorded session of 2026-12-30 is the bundle
 * that proved it does not follow from brevity alone. The Clinic asked Laboratory C twenty-two
 * times: twenty-one refusals at `attestation.tls-pin` while the stand's gateway intermittently
 * failed the evidence read (the retry of SUP-1285), then one refusal at `attestation.digest`,
 * which is the one the scene exists for. `pin.transport` is the shorter string, so the frame named
 * an environment hiccup beside a verdict taken over an unapproved version.
 *
 * Checked over `checkOutcomes` directly rather than over a session, because what decides the line
 * is a shape of the rounds — a refusal at one stage repeated under a refusal at another — and a
 * session that records it is a session with a flaky gateway in it.
 */
describe('the camera line of a pair of parties', () => {
  const CLINIC = 'cohort-rec-clinic.conf-apps.superprotocol.dev';
  const LAB_C = 'cohort-rec-lab-c.conf-apps.superprotocol.dev';

  const hosts = new Map([
    ['clinic', CLINIC],
    ['lab-c', LAB_C],
  ]);

  const peers = [
    { hostname: CLINIC, organization: 'clinic', displayName: 'Clinic', cloud: 'cohort-rec-a', cloudBuild: 'api-pin' },
    {
      hostname: LAB_C,
      organization: 'lab-c',
      displayName: 'Laboratory C',
      cloud: 'cohort-rec-b',
      cloudBuild: 'api-pin',
    },
  ];

  const trusts = [{ organization: 'clinic', peers } as unknown as LoadedTrust];

  /** One signed `handshake.outcome`, as a node writes it. */
  function round(attributes: { outcome?: string; stage: string; reason: string }): Receipt {
    const { outcome, ...rest } = attributes;
    return {
      node: 'clinic',
      spanId: 'a'.repeat(16),
      name: 'handshake.outcome',
      payload: {} as Receipt['payload'],
      attributes: { 'peer.hostname': LAB_C, ...rest, ...(outcome === undefined ? {} : { outcome }) },
      resourceAttributes: {},
      error: false,
    };
  }

  /**
   * The two rounds one refusal is recorded as.
   *
   * The verifier writes the clause on its own span with the stage bare (`digest`); the node relays
   * it with the stage prefixed and the whole comparison behind the clause (`attestation.digest`).
   * Two spellings of one refusal, and a frame has room for the first.
   */
  function refusal(stage: string, clause: string, comparison: string): Receipt[] {
    return [
      round({ outcome: 'BLOCKED', stage, reason: clause }),
      round({ outcome: 'BLOCKED', stage: `attestation.${stage}`, reason: `${clause}: ${comparison}` }),
    ];
  }

  const transport = () =>
    refusal('tls-pin', 'pin.transport', `https://${LAB_C}/.well-known/swarm-evidence could not be read: fetch failed`);

  const digest = () =>
    refusal(
      'digest',
      'digest.not-approved',
      `${LAB_C} attests to b131e9cf9724aad409b5c6fed0e97b08c6da460d356d71cd3635fadc32143d3d, which this organization has not approved for cloud build api-pin-077ba74c`,
    );

  function findingsOf(receipts: readonly Receipt[]): Finding[] {
    const step = new StepRecorder(10, 'laboratories', 'handshake outcomes');
    checkOutcomes({ step, names: new DisplayNames(trusts, hosts), receipts, trusts, hosts });
    return step.findings;
  }

  /** The wordings of this step that reach the frame — one per pair, plus the fold they collapse to. */
  function cameraLines(receipts: readonly Receipt[]): string[] {
    return findingsOf(receipts).flatMap((finding) => (typeof finding.brief === 'string' ? [finding.brief] : []));
  }

  it('names the refusal the pair was decided by, not the shortest one it recorded', () => {
    // The recorded session: twenty-one transport refusals under the digest refusal that ended it.
    const rounds = [...Array.from({ length: 21 }, transport).flat(), ...digest()];

    expect(cameraLines(rounds)).toEqual(['Clinic -> Laboratory C  BLOCKED — digest not approved, 0 bytes of payload']);
  });

  it('still takes the briefest of the two spellings of that refusal', () => {
    // Within the stage the pair ended on, brevity is right and is what the frame gets: the clause,
    // not the clause with the whole comparison behind it.
    const lines = cameraLines(digest());

    expect(lines).toEqual(['Clinic -> Laboratory C  BLOCKED — digest not approved, 0 bytes of payload']);
    // And the comparison is one flag away, on the long form of every round.
    expect(findingsOf(digest()).map((finding) => finding.line)).toContain(
      `clinic -> ${LAB_C}: BLOCKED at attestation.digest — digest.not-approved: ${LAB_C} attests to b131e9cf9724aad409b5c6fed0e97b08c6da460d356d71cd3635fadc32143d3d, which this organization has not approved for cloud build api-pin-077ba74c`,
    );
  });

  it('keeps every round of the pair in the long form, and gives the frame one of them', () => {
    const rounds = [...transport(), ...digest()];
    const findings = findingsOf(rounds).filter((finding) => finding.line.startsWith('clinic -> '));

    expect(findings).toHaveLength(rounds.length);
    // One of them carries the frame's wording and the fold it takes part in; the rest are passes.
    expect(findings.filter((finding) => finding.group === 'exchanges')).toHaveLength(1);
    expect(findings.filter((finding) => finding.brief !== undefined)).toHaveLength(1);
    expect(findings.map((finding) => finding.line)).toEqual(
      rounds.map(
        (one) => `clinic -> ${LAB_C}: ${one.attributes.outcome} at ${one.attributes.stage} — ${one.attributes.reason}`,
      ),
    );
  });

  it('reads the reason off a round that ended the way the pair did', () => {
    // A pair that was refused on the way and admitted in the end: the verdict is the last round's,
    // so the reason may not come from the refusals under it however short they are.
    const rounds = [
      ...transport(),
      round({ outcome: 'ADMITTED', stage: 'boundary.admitted', reason: 'permitted by clinic-aggregates' }),
    ];

    expect(cameraLines(rounds)).toEqual(['Clinic -> Laboratory C  ADMITTED — permitted by clinic-aggregates']);
  });

  it('does not fold two refusals of different kinds into one line', () => {
    // `attestation.digest` and `attestation.tls-pin` are different refusals, so the pair ending on
    // the transport one says so — the rule is the last round's stage, not a preference for digests.
    const rounds = [...digest(), ...transport()];

    expect(cameraLines(rounds)).toEqual(['Clinic -> Laboratory C  BLOCKED — pin transport, 0 bytes of payload']);
  });

  it('prints the pair rather than throwing when a round records no outcome at all', () => {
    // A malformed bundle is a bundle this tool reports on, not one it crashes over: the reason and
    // the stage are checked above, and an outcome attribute nothing wrote has to reach the frame as
    // the `<no outcome>` the line says it is.
    const rounds = [round({ stage: 'attestation.digest', reason: 'digest.not-approved' })];

    expect(cameraLines(rounds)).toEqual(['Clinic -> Laboratory C  <no outcome> — digest not approved']);
  });
});
