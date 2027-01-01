import type { IdentityProviderTrust } from '@cohort-agent/peer-attestation';
import { describe, expect, it } from 'vitest';

import { StepRecorder } from '../verify/report.js';
import { reportIdentityProvider } from '../verify/steps/identity-provider.js';

/**
 * What `verify` says about the provider that authorized an applied change
 * (ADR-010 §2.5 step 5a, §6a.1).
 *
 * The regression this exists for: the first version of the line **passed on the
 * mere presence of a digest on the record** and said "which lab-a had approved
 * for it" about a number nothing in the bundle had been compared with. A node
 * that recorded a digest it never observed — which is exactly what every node
 * before 0.2.2 did — read as a proof (CTO review of PR #128).
 *
 * Driven over the reporter rather than over a bundle because what decides the
 * line is a pair of values, and a bundle that carries a mismatching pair is a
 * bundle whose officer signature would have to be forged to build. The two
 * chains that say this sentence — the boundary's and the applied trust's — go
 * through this one function, so both are under these cases.
 */
describe('the identity-provider line of an applied change', () => {
  const PINNED = 'a'.repeat(64);
  const pin = (digest: string): IdentityProviderTrust => ({
    hostname: 'lab-a-idp.conf-apps.superprotocol.dev',
    cloud: 'cohort-rec-b',
    cloudBuild: 'api-6d36444',
    digest,
  });

  const report = (observed: string | undefined, pinned: IdentityProviderTrust | null) => {
    const step = new StepRecorder(5, 'cedar', 'the boundary');
    reportIdentityProvider({
      step,
      organization: 'lab-a',
      name: 'Lab A',
      observed,
      pinned,
      chain: 'the chain',
    });
    expect(step.findings).toHaveLength(1);
    return step.findings[0];
  };

  it('passes where the record names the version the trust section in force pins', () => {
    const finding = report(PINNED, pin(PINNED));

    expect(finding?.status).toBe('ok');
    expect(finding?.line).toContain('attested to deployment aaaaaaaaaaaa');
    expect(finding?.line).toContain('the version lab-a pins for it');
  });

  /**
   * The case the comparison exists for, and the one that used to be a pass.
   *
   * Not FAILED, deliberately: a record written before 0.2.2 carries the digest
   * the settings declared rather than one the node observed, and an officer may
   * have moved the pin through the console since — both produce this and neither
   * is a broken bundle. What the reader is owed is both numbers and the word
   * "not attested", which is what `notProven` is.
   */
  it('does not pass where the record names another version than the pin', () => {
    const finding = report('b'.repeat(64), pin(PINNED));

    expect(finding?.status).toBe('not-proven');
    expect(finding?.line).toContain('bbbbbbbbbbbb');
    expect(finding?.line).toContain('aaaaaaaaaaaa');
    expect(finding?.line).toContain('not attested');
  });

  it('does not pass where the record names a version and the trust section pins none', () => {
    const finding = report(PINNED, null);

    expect(finding?.status).toBe('not-proven');
    expect(finding?.line).toContain('pins no evidence for the identity provider');
    expect(finding?.brief).toContain('a version nothing in this bundle pins');
  });

  it('says the provider is not attested where the record names no version at all', () => {
    const finding = report(undefined, null);

    expect(finding?.status).toBe('not-proven');
    expect(finding?.brief).toContain('identity provider: not attested');
  });

  /**
   * A receipt writes `sha256/<base64url>` where a pack writes lower-case hex, and
   * the two are the same number. Normalised on both sides, or the comparison
   * would refuse every record of a deployment that happens to spell it the other
   * way.
   */
  it('compares the two framings of one digest as equal', () => {
    const hex = 'c'.repeat(64);
    const base64url = `sha256/${Buffer.from(hex, 'hex').toString('base64url')}`;

    expect(report(base64url, pin(hex))?.status).toBe('ok');
    expect(report(hex, pin(base64url))?.status).toBe('ok');
  });

  /** The chain it is about is named, because two of them say this sentence. */
  it('names the chain the caller gave it', () => {
    const step = new StepRecorder(1, 'evidence', 'the evidence');
    reportIdentityProvider({
      step,
      organization: 'lab-a',
      name: 'Lab A',
      observed: undefined,
      pinned: null,
      chain: 'the applied trust chain',
    });

    expect(step.findings[0]?.line).toContain('the applied trust chain names no approved deployment digest');
  });
});
