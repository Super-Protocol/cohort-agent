import { describe, expect, it } from 'vitest';

import { isTransportReason, TRANSPORT_REASONS } from '../types.js';

/**
 * Which refusals a caller waiting for a deployment to appear may ask again about (SUP-1279).
 *
 * The line is not "how bad does it sound": it is whether the check got an answer from the peer at
 * all. A connection that was refused and a well-known path that is not being served say nothing
 * about the deployment behind them, and on a confidential cloud both are what an unpublished
 * cluster space and a booting Pod look like from outside. Everything else is the peer's own answer
 * and no amount of asking again can change it.
 */
describe('transport reasons', () => {
  it('names the refusals that got no answer from the peer', () => {
    expect([...TRANSPORT_REASONS].sort()).toEqual([
      'evidence.fetch',
      'identity.fetch',
      'pin.not-established',
      'pin.transport',
    ]);
  });

  it('reads the reason code off the line a decision carries a refusal in', () => {
    // Verbatim from the first of the three runs SUP-1279 was measured on.
    expect(
      isTransportReason(
        'pin.transport: https://cohort-dev-clinic-notes.conf-apps.superprotocol.dev/.well-known/swarm-evidence could not be read: fetch failed',
      ),
    ).toBe(true);
    // And the third, where the evidence endpoint answered 200 while the application was down.
    expect(
      isTransportReason(
        'identity.fetch: unexpected status 404 from https://cohort-dev-clinic-notes.conf-apps.superprotocol.dev/.well-known/cohort-agent/identity.json',
      ),
    ).toBe(true);
    expect(isTransportReason('identity.fetch')).toBe(true);
  });

  it('refuses everything the peer answered for itself', () => {
    for (const reason of [
      'digest.not-approved',
      'identity.signature',
      'identity.digest-mismatch',
      'identity.malformed',
      'evidence.stale',
      'evidence.signer-not-hardware-bound',
      'pin.leaf-changed',
      'pack.peer-not-in-pack',
      'the purpose is not one this dataset is held for',
    ]) {
      expect(isTransportReason(reason), reason).toBe(false);
    }
  });

  it('is not fooled by a detail that happens to contain a transport code', () => {
    expect(isTransportReason('digest.not-approved: the peer also logged pin.transport earlier')).toBe(false);
  });
});
