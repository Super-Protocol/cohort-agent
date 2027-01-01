import { blocked, errored, type VerifiedEndpoint } from '@cohort-agent/peer-attestation';
import { describe, expect, it } from 'vitest';

import { attestationOf } from '../token-validator.provider.js';

/**
 * Which of the validator's two provider refusals a verdict is (ADR-010 §6a.1).
 *
 * The distinction is not cosmetic: `provider-unreachable` draws "the provider did
 * not answer" and tells an operator to wait, and `provider-unattested` draws
 * "your identity provider is not the approved version" and tells an officer to
 * act. Sending one to the other's screen is the cost of getting this wrong, and
 * the 404 case below is the one that was getting it wrong (CTO review of PR #128).
 */
describe('a provider verdict, as the validator’s refusals', () => {
  const HOST = 'clinic-idp.conf-apps.superprotocol.dev';

  it('carries the observed digest out of a verified endpoint', () => {
    const endpoint = { hostname: HOST, evidenceDigest: 'a'.repeat(64) } as VerifiedEndpoint;

    expect(attestationOf({ outcome: 'VERIFIED', endpoint })).toEqual({
      ok: true,
      evidenceDigest: 'a'.repeat(64),
    });
  });

  it('calls a digest nobody approved an answer about the deployment', () => {
    const verdict = attestationOf(blocked(HOST, 'digest', 'digest.not-approved', 'it attests to something else'));

    expect(verdict).toMatchObject({ ok: false, refusal: 'provider-unattested' });
  });

  it('calls a channel that would not open the environment', () => {
    const verdict = attestationOf(blocked(HOST, 'tls-pin', 'pin.transport', 'connect ECONNREFUSED'));

    expect(verdict).toMatchObject({ ok: false, refusal: 'provider-unreachable' });
  });

  it('calls a bundle the platform has not re-signed yet the environment', () => {
    const verdict = attestationOf(blocked(HOST, 'evidence', 'evidence.stale', 'exceeds maxBundleAge'));

    expect(verdict).toMatchObject({ ok: false, refusal: 'provider-unreachable' });
  });

  /**
   * The departure from `ENVIRONMENT_REASONS`, and the reason it exists.
   *
   * A cluster space that has just been published serves a 404 at the evidence
   * path for a moment, which is why a **peer** treats `evidence.fetch` as the
   * environment and asks again (SUP-1281). A Keycloak replaced by a deployment
   * that is not on the platform at all answers 404 forever — and under the
   * peer's rule every operator of the organization was told to wait for an outage
   * that was not one.
   */
  it('calls a 404 at the evidence path an answer about the deployment, not an outage', () => {
    const verdict = attestationOf(
      blocked(
        HOST,
        'tls-pin',
        'evidence.fetch',
        `unexpected status 404 from https://${HOST}/.well-known/swarm-evidence`,
        404,
      ),
    );

    expect(verdict).toMatchObject({ ok: false, refusal: 'provider-unattested' });
  });

  it('leaves a 5xx at the same path the environment, because a failing gateway may stop failing', () => {
    const verdict = attestationOf(
      blocked(
        HOST,
        'tls-pin',
        'evidence.fetch',
        `unexpected status 502 from https://${HOST}/.well-known/swarm-evidence`,
        502,
      ),
    );

    expect(verdict).toMatchObject({ ok: false, refusal: 'provider-unreachable' });
  });

  /**
   * And the classification is taken from the status rather than from the prose.
   * A refusal whose `detail` names a 404 and whose `status` is absent is not a
   * host that answered — it is a reason code with a sentence in it.
   */
  it('reads the status and never the prose', () => {
    const verdict = attestationOf(blocked(HOST, 'tls-pin', 'evidence.fetch', 'unexpected status 404 from somewhere'));

    expect(verdict).toMatchObject({ ok: false, refusal: 'provider-unreachable' });
  });

  /**
   * An ERROR is this organization's own documents disagreeing — no root pinned
   * for the provider's cloud, a digest that is not a digest. The node cannot tell
   * anybody this provider is the approved one, which is the only claim the
   * refusal makes, so it is `provider-unattested` and not an outage.
   */
  it('calls a misconfigured pin an answer about the deployment', () => {
    const verdict = attestationOf(
      errored(HOST, 'pre-check', 'pack.no-root-for-cloud', 'no attestation root is pinned for that cloud'),
    );

    expect(verdict).toMatchObject({ ok: false, refusal: 'provider-unattested' });
  });
});
