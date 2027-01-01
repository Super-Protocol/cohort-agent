import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Cohort } from '../testing/cohort.js';
import { type FakeIdentityProvider, startIdentityProvider } from '../testing/identity-provider.js';

/**
 * A deployment that pins its identity provider's own deployment, end to end
 * (ADR-010 §6, SUP-1422).
 *
 * The Settings screen has said since 0.2.0 that the provider "runs in its own
 * deployment with proof of its own, pinned like a peer's" and that "a replaced
 * one is refused the way a replaced peer is". Until this issue nothing checked
 * it: the pinned digest was read out of the signed document and stamped onto
 * every change receipt, so a Keycloak replaced by one serving the same issuer
 * and a readable key set was accepted — **and its changes were receipted with
 * the digest of the provider that was gone.**
 *
 * What this suite is for is the wiring, which no unit test can reach: a real
 * node, a real signed pack with `trust.identityProvider.evidence` in it, the real
 * `PeerVerifier` behind the token validator's attestor, and the refusal arriving
 * at the browser as its own status. The pinned channel and the digest comparison
 * are `packages/peer-attestation`'s suite; the cadence and the refusals are
 * `src/auth/__tests__/token-validator.spec.ts`'s.
 *
 * The pin here names a cloud this pack has **no root for**, which is the one
 * refusal a suite can produce without standing a second TLS host up under the
 * provider's own hostname: the node cannot check the provider at all, so it will
 * not read a key from it, so nobody signs in and no receipt is written. That is
 * the guard the issue asks for, stated the only way it can be stated from
 * outside — a node that skipped the check would let every one of these requests
 * through and write the approved digest onto whatever they changed.
 */
describe('a pinned identity provider the node cannot confirm', () => {
  let cohort: Cohort;
  let idp: FakeIdentityProvider;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Clinic identity' });
    cohort = await Cohort.start(['clinic'], {
      identityProviders: {
        clinic: {
          ...idp.pack,
          /* The provider's own deployment, as this organization's officer pinned
             it. The hostname is the issuer's own — the schema refuses any other,
             because a pin aimed at a different host says nothing about the keys
             this node reads — and the cloud is one the pack pins no root for. */
          evidence: {
            hostname: '127.0.0.1',
            cloud: 'a-cloud-this-pack-pins-no-root-for',
            cloudBuild: 'api-6d36444',
            digest: 'a'.repeat(64),
          },
        },
      },
      oidcClientSecrets: { clinic: 'the-dashboards-secret' },
    });
  }, 120_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  const origin = (): string => cohort.peer('clinic').nodeOrigin;

  const get = (path: string, token?: string): Promise<Response> =>
    fetch(`${origin()}${path}`, {
      headers: { accept: 'application/json', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
    });

  it('refuses an officer’s own valid token, under a status of its own', async () => {
    const response = await get('/internal/console/whoami', await idp.token({ roles: ['officer'] }));

    /* 503 and not 401: nothing is wrong with this token, and a person told their
       credentials were refused would go and get another one. The status names
       the fact, and the sign-in screen draws it as "your identity provider is
       not the approved version" rather than as "the provider did not answer". */
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'identity-provider-unattested' });
  });

  it('refuses every screen behind the door, whatever role asks', async () => {
    for (const role of ['officer', 'operator', 'viewer'] as const) {
      const token = await idp.token({ roles: [role] });
      for (const path of ['/internal/session', '/internal/console/boundary', '/internal/console/peers']) {
        expect((await get(path, token)).status, `${role} on ${path}`).toBe(503);
      }
    }
  });

  it('refuses an apply, so no change is recorded and no receipt carries a digest', async () => {
    const response = await fetch(`${origin()}/internal/console/boundary/apply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await idp.token({ roles: ['officer'] })}`,
      },
      body: JSON.stringify({ slots: {}, baseGeneration: 0, reason: 'nothing should come of this' }),
    });

    expect(response.status).toBe(503);
  });

  /**
   * The sign-in page has to be drawable while this is true, or a reader is left
   * with a blank screen and no way to find out why. The provider document is the
   * one console route that needs no token for exactly that reason (§1.5), and a
   * provider whose deployment is unconfirmed is still the provider this
   * organization authorizes through.
   */
  it('still serves the provider document, so the sign-in page can say what is wrong', async () => {
    const response = await get('/internal/console/identity-provider');

    expect(response.status).toBe(200);
    expect((await response.json()) as { issuer: string }).toMatchObject({ issuer: idp.issuer });
  });

  /** The public surface never needed a token and is not behind this (§1.5). */
  it('leaves the node’s public documents alone', async () => {
    expect((await get('/internal/identity')).status).toBe(200);
  });
});
