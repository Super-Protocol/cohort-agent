import type { IdentityProvider, WhoAmI } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Cohort } from '../testing/cohort.js';
import { type FakeIdentityProvider, startIdentityProvider } from '../testing/identity-provider.js';

/**
 * The door in front of the console, end to end (ADR-010 §1, SUP-1379).
 *
 * A real pair of containers with a real identity provider beside them: the pack
 * the node started with names the issuer **inside the officer's signature**, the
 * node fetched that issuer's discovery document and key set over HTTP, and every
 * request below carries — or does not carry — a token that provider signed. What
 * is under test is the three claims the record makes about this surface:
 *
 * 1. **The node is the only enforcement point.** Not the dashboard, not the
 *    Ingress: a request to the node's own loopback port with no token is refused
 *    by the node itself.
 * 2. **Every screen is behind the login, `viewer` included** — the Session Room's
 *    document as much as the console's, which closes ADR-009's consequence about
 *    the unauthenticated board hostname (§1.5).
 * 3. **A role a body names is ignored** (§1.4). The proposal endpoints have
 *    carried a `requestedBy` since SUP-1313; it is a note on a proposal and has
 *    never been an authority, and this is where that is asserted rather than
 *    assumed.
 *
 * The one route that answers without a token is the provider document, because a
 * sign-in page cannot be drawn before anybody is signed in.
 */
describe('the console behind an identity provider', () => {
  let cohort: Cohort;
  let idp: FakeIdentityProvider;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Clinic identity' });
    cohort = await Cohort.start(['clinic'], {
      identityProviders: { clinic: idp.pack },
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

  const post = (path: string, body: unknown, token?: string): Promise<Response> =>
    fetch(`${origin()}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });

  /** Every path on the two prefixes ADR-010 §1.5 puts behind the login. */
  const READS = [
    '/internal/session',
    '/internal/session/receipts',
    '/internal/console/boundary',
    '/internal/console/facts',
    '/internal/console/peers',
    '/internal/console/sessions',
    '/internal/console/whoami',
  ] as const;

  describe('the provider document, which is the one route without a token', () => {
    it('serves the issuer, the client and where the roles are', async () => {
      const response = await get('/internal/console/identity-provider');

      expect(response.status).toBe(200);
      const provider = (await response.json()) as IdentityProvider;
      expect(provider.issuer).toBe(idp.issuer);
      expect(provider.clientId).toBe('cohort-agent');
      expect(provider.roleClaim).toBe('/realm_access/roles');
      expect(provider.roles).toEqual({ officer: 'officer', operator: 'operator', viewer: 'viewer' });
    });

    it('does not serve the client secret, which is not in the signed section at all', async () => {
      const body = await (await get('/internal/console/identity-provider')).text();

      expect(body).not.toContain('the-dashboards-secret');
      expect(body.toLowerCase()).not.toContain('secret');
    });
  });

  describe('a request with no token', () => {
    it('is refused on every screen, the Session Room included', async () => {
      for (const path of READS) {
        const response = await get(path);
        expect(response.status, path).toBe(401);
        await expect(response.json()).resolves.toMatchObject({ status: 'unauthorized', reason: 'no-token' });
      }
    });

    it('is refused on every write', async () => {
      for (const path of ['/internal/console/boundary/proposals', '/internal/console/sessions']) {
        expect((await post(path, { requestedBy: 'someone' })).status, path).toBe(401);
      }
    });
  });

  describe('a token the node will not accept', () => {
    it('names which of the checks failed, and never what the token said', async () => {
      const cases = [
        ['expired', await idp.token({ expiresIn: -120 })],
        ['audience', await idp.token({ audience: 'account' })],
        ['issuer', await idp.token({ issuer: 'https://evil.example/realms/clinic' })],
        ['signature', await idp.foreignToken({ roles: ['officer'] })],
        ['malformed', 'not-a-jwt'],
      ] as const;

      for (const [reason, token] of cases) {
        const response = await get('/internal/console/boundary', token);
        expect(response.status, reason).toBe(401);
        await expect(response.json()).resolves.toEqual({ status: 'unauthorized', reason });
      }
    });

    it('refuses a token with none of the three roles, naming the roles rather than the token', async () => {
      const response = await get('/internal/console/boundary', await idp.token({ roles: [] }));

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({
        reason: 'no-role',
        roles: ['viewer', 'operator', 'officer'],
      });
    });
  });

  describe('a viewer', () => {
    it('reads every screen', async () => {
      const token = await idp.token({ roles: ['viewer'], name: 'V. Viewer' });

      for (const path of READS) {
        expect((await get(path, token)).status, path).toBe(200);
      }
    });

    it('is told which role a write needs, rather than being told nothing', async () => {
      const token = await idp.token({ roles: ['viewer'] });
      const response = await post('/internal/console/sessions', { requestedBy: 'someone' }, token);

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({
        reason: 'role',
        requiredRole: 'operator',
        role: 'viewer',
      });
    });

    it('does not become an operator by writing a role into the body', async () => {
      const token = await idp.token({ roles: ['viewer'] });

      for (const body of [
        { requestedBy: 'officer', note: 'n', minimum: 25 },
        { requestedBy: 'someone', role: 'officer', minimum: 25 },
      ]) {
        const response = await post('/internal/console/boundary/proposals', body, token);
        expect(response.status).toBe(403);
      }
    });
  });

  describe('an operator', () => {
    it('may put a proposal, and the boundary in force does not move', async () => {
      const token = await idp.token({ roles: ['operator'] });
      const before = await (await get('/internal/console/boundary', token)).json();

      const response = await post(
        '/internal/console/boundary/proposals',
        { requestedBy: 'privacy.officer@clinic.example', note: 'a higher floor', minimum: 25 },
        token,
      );
      expect(response.status).toBe(202);
      await expect(response.json()).resolves.toMatchObject({ applied: false });

      const after = await (await get('/internal/console/boundary', token)).json();
      expect((after as { policy: unknown }).policy).toEqual((before as { policy: unknown }).policy);
    });
  });

  describe('whoami', () => {
    it('is the token the node verified, with the hash a receipt would carry', async () => {
      const token = await idp.token({ roles: ['officer', 'viewer'], name: 'A. Officer' });
      const response = await get('/internal/console/whoami', token);

      expect(response.status).toBe(200);
      const who = (await response.json()) as WhoAmI;
      // The highest of the three wins, which is the ladder (§1.2).
      expect(who.role).toBe('officer');
      expect(who.displayName).toBe('A. Officer');
      expect(who.provider).toBe('Clinic identity');
      expect(who.issuer).toBe(idp.issuer);
      expect(who.subjectHash).toMatch(/^sha256\/[A-Za-z0-9_-]{43}$/);
      expect(Date.parse(who.expiresAt)).not.toBeNaN();
      expect(Date.parse(who.authTime ?? '')).not.toBeNaN();
    });

    it('carries no token, no subject and no e-mail', async () => {
      const token = await idp.token({ roles: ['viewer'], preferredUsername: 'v.viewer' });
      const body = await (await get('/internal/console/whoami', token)).text();

      expect(body).not.toContain(token);
      expect(body).not.toContain('f:realm:officer');
      expect(body).not.toContain('@');
    });
  });

  it('is still not reachable through the gate, token or no token', async () => {
    const token = await idp.token({ roles: ['officer'] });

    for (const path of [...READS, '/internal/console/identity-provider']) {
      const response = await fetch(`${cohort.peer('clinic').gateOrigin}${path}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.status, path).toBe(404);
    }
  });
});
