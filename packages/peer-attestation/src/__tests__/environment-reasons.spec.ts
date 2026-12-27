import { describe, expect, it } from 'vitest';

import { ENVIRONMENT_REASONS, isEnvironmentReason } from '../types.js';

/**
 * Which refusals a caller waiting for a deployment to appear may ask again about (SUP-1279).
 *
 * The line is not "how bad does it sound": it is whether the refusal is the environment's answer or
 * the peer's. A connection that was refused and a well-known path that is not being served say
 * nothing about the deployment behind them, and on a confidential cloud both are what an
 * unpublished cluster space and a booting Pod look like from outside. Evidence the platform has not
 * re-signed since the space was published again is the same thing one step later (SUP-1281).
 * Everything else is the peer's own answer and no amount of asking again can change it.
 */
describe('environment reasons', () => {
  it('names the refusals a cloud produces around a deployment that is coming up', () => {
    expect([...ENVIRONMENT_REASONS].sort()).toEqual([
      'evidence.fetch',
      'evidence.stale',
      'identity.fetch',
      'pin.not-established',
      'pin.transport',
    ]);
  });

  it('reads the reason code off the line a decision carries a refusal in', () => {
    // Verbatim from the first of the three runs SUP-1279 was measured on.
    expect(
      isEnvironmentReason(
        'pin.transport: https://cohort-dev-clinic-notes.conf-apps.superprotocol.dev/.well-known/swarm-evidence could not be read: fetch failed',
      ),
    ).toBe(true);
    // And the third, where the evidence endpoint answered 200 while the application was down.
    expect(
      isEnvironmentReason(
        'identity.fetch: unexpected status 404 from https://cohort-dev-clinic-notes.conf-apps.superprotocol.dev/.well-known/cohort-agent/identity.json',
      ),
    ).toBe(true);
    expect(isEnvironmentReason('identity.fetch')).toBe(true);
  });

  /**
   * Verbatim from the SUP-1281 run: the age is, to the second, how long the Clinic's cluster space
   * had been unpublished, and the bundle was fresh again ~30 s later. A node that read this as the
   * peer's own answer stayed idle for the life of its Pod.
   */
  it('asks again about evidence the platform has not re-signed yet', () => {
    expect(isEnvironmentReason('evidence.stale: bundle age 380159ms exceeds maxBundleAge=300000ms')).toBe(true);
    expect(isEnvironmentReason('evidence.stale')).toBe(true);
  });

  it('refuses everything the peer answered for itself', () => {
    for (const reason of [
      'digest.not-approved',
      'identity.signature',
      'identity.digest-mismatch',
      'identity.malformed',
      // Dated ahead of the verifier's clock: a producer that is wrong rather than late, and
      // waiting only makes it older. This is the half of the old single `evidence.stale` code
      // that must stay final (SUP-1281).
      'evidence.issued-in-future',
      'evidence.issued-in-future: payload.issuedAt is 900000ms in the future, beyond allowed skew',
      'evidence.jws',
      'evidence.signer-not-hardware-bound',
      'pin.leaf-changed',
      'pack.peer-not-in-pack',
      'the purpose is not one this dataset is held for',
    ]) {
      expect(isEnvironmentReason(reason), reason).toBe(false);
    }
  });

  it('is not fooled by a detail that happens to contain an environment code', () => {
    expect(isEnvironmentReason('digest.not-approved: the peer also logged pin.transport earlier')).toBe(false);
    expect(isEnvironmentReason('digest.not-approved: its evidence.stale refusal came first')).toBe(false);
  });
});
