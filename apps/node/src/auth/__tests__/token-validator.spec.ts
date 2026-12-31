import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type FakeIdentityProvider, startIdentityProvider } from '../../testing/identity-provider.js';
import { authenticationIsFresh, TokenValidator } from '../token-validator.js';

/**
 * The node's token checks, one refusal at a time (ADR-010 §1.2).
 *
 * Against a live HTTP issuer rather than a stub: the discovery document, the key
 * set and the RS256 signature are the real ones, and the key set is `jose`'s own
 * remote resolver, so the cache and the refresh on an unknown `kid` are under test
 * too. What this suite cannot say anything about is whether a person can sign in —
 * that needs a login page and a code exchange, which is the Keycloak suite
 * (`apps/dashboard/e2e/keycloak-sign-in.spec.ts`).
 *
 * Every case here is one of the eight the issue asks for, plus the two the
 * appendix's error table implies: a provider the node cannot reach, and an
 * `auth_time` too old for an officer to sign with.
 */
describe('the access token the node verifies', () => {
  let idp: FakeIdentityProvider;
  let validator: TokenValidator;

  beforeAll(async () => {
    idp = await startIdentityProvider();
    // The cooldown is `jose`'s wait before it re-fetches a key set for a `kid` it
    // does not hold. Thirty seconds is right against a live realm and far too
    // long for a suite that rotates a key between two assertions.
    validator = new TokenValidator(idp.pack, { jwksCooldownMs: 0 });
  });

  afterAll(async () => {
    await idp?.close();
  });

  it('accepts a good token and reads the actor off it', async () => {
    const verdict = await validator.verify(
      await idp.token({ roles: ['officer'], name: 'A. Officer', jti: 'jti-1', acr: '1', amr: ['pwd', 'otp'] }),
    );

    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.actor.role).toBe('officer');
    expect(verdict.actor.displayName).toBe('A. Officer');
    expect(verdict.actor.jti).toBe('jti-1');
    expect(verdict.actor.acr).toBe('1');
    expect(verdict.actor.amr).toEqual(['pwd', 'otp']);
    expect(verdict.actor.kid).toBe('k-1');
    // `sha256(iss + "|" + sub)` in this repository's one hash framing, and the
    // subject itself kept in the process rather than served.
    expect(verdict.actor.subjectHash).toMatch(/^sha256\/[A-Za-z0-9_-]{43}$/);
    expect(verdict.actor.tokenHash).toMatch(/^sha256\/[A-Za-z0-9_-]{43}$/);
    expect(verdict.actor.issuer).toBe(idp.issuer);
  });

  it('refuses a request with no token at all', async () => {
    await expect(validator.verify(undefined)).resolves.toEqual({ ok: false, refusal: 'no-token' });
    await expect(validator.verify('')).resolves.toEqual({ ok: false, refusal: 'no-token' });
  });

  it('refuses something that is not a token', async () => {
    await expect(validator.verify('not-a-jwt')).resolves.toEqual({ ok: false, refusal: 'malformed' });
  });

  it('refuses an expired token', async () => {
    const verdict = await validator.verify(await idp.token({ expiresIn: -120 }));
    expect(verdict).toEqual({ ok: false, refusal: 'expired' });
  });

  it('refuses a token that is not valid yet', async () => {
    expect(await validator.verify(await idp.token({ notBefore: 600 }))).toEqual({
      ok: false,
      refusal: 'not-yet-valid',
    });
  });

  it('allows a minute of clock skew either way', async () => {
    // Thirty seconds past expiry and thirty seconds before `nbf` are the same
    // question — is this token current — and the answer is one skew (§1.2).
    expect((await validator.verify(await idp.token({ expiresIn: -30 }))).ok).toBe(true);
    expect((await validator.verify(await idp.token({ notBefore: 30 }))).ok).toBe(true);
  });

  it('refuses a token issued in the future, which `exp` alone would let through', async () => {
    expect(await validator.verify(await idp.token({ issuedAt: 600 }))).toEqual({
      ok: false,
      refusal: 'issued-in-the-future',
    });
  });

  it('refuses a token for another audience', async () => {
    expect(await validator.verify(await idp.token({ audience: 'account' }))).toEqual({
      ok: false,
      refusal: 'audience',
    });
  });

  it('accepts an audience array that contains the client, as a real realm sends it', async () => {
    expect((await validator.verify(await idp.token({ audience: ['account', 'cohort-agent'] }))).ok).toBe(true);
  });

  it('refuses a token from another issuer, even one signed by this provider', async () => {
    expect(await validator.verify(await idp.token({ issuer: 'https://evil.example/realms/clinic' }))).toEqual({
      ok: false,
      refusal: 'issuer',
    });
  });

  it('refuses a token signed by a key the issuer does not publish', async () => {
    expect(await validator.verify(await idp.foreignToken({ roles: ['officer'] }))).toEqual({
      ok: false,
      refusal: 'signature',
    });
  });

  it('refuses an unknown kid, and accepts it once the refreshed key set holds it', async () => {
    const before = idp.jwksFetches;
    await idp.rotate();
    const rotated = await idp.token({ roles: ['operator'] });

    // The node has a cached key set that cannot verify this token; `jose` re-fetches.
    expect((await validator.verify(rotated)).ok).toBe(true);
    expect(idp.jwksFetches).toBeGreaterThan(before);
    // And a key the provider has stopped publishing stays refused.
    expect(await validator.verify(await idp.foreignToken())).toEqual({ ok: false, refusal: 'signature' });
  });

  it('reports a provider it cannot reach as that, and not as a bad token', async () => {
    const unreachable = new TokenValidator({ ...idp.pack, issuer: 'http://127.0.0.1:1/realms/none' });
    expect(await unreachable.verify(await idp.token())).toEqual({ ok: false, refusal: 'provider-unreachable' });
  });

  it('refuses a provider whose discovery document names a different issuer', async () => {
    // The pack says one issuer and the document says another: a provider that
    // disagrees with the signed pack about who it is has nothing more to say.
    const other = await startIdentityProvider();
    try {
      const mismatched = new TokenValidator({ ...idp.pack, issuer: `${other.issuer}/` });
      expect(await mismatched.verify(await other.token())).toEqual({ ok: false, refusal: 'provider-unreachable' });
    } finally {
      await other.close();
    }
  });

  describe('the role', () => {
    it('ignores every name outside the three the pack configures', async () => {
      // A real realm's token always carries `default-roles-<realm>`,
      // `offline_access` and `uma_authorization`.
      const verdict = await validator.verify(await idp.token({ roles: ['viewer', 'account-manager'] }));
      expect(verdict.ok && verdict.actor.role).toBe('viewer');
    });

    it('takes the highest when several of the three are present', async () => {
      const verdict = await validator.verify(await idp.token({ roles: ['viewer', 'officer', 'operator'] }));
      expect(verdict.ok && verdict.actor.role).toBe('officer');
    });

    it('refuses a token that carries none of them', async () => {
      expect(await validator.verify(await idp.token({ roles: [] }))).toEqual({ ok: false, refusal: 'no-role' });
    });

    it('refuses a token whose role claim is missing or is not an array of names', async () => {
      expect(await validator.verify(await idp.token({ roleClaim: 'none' }))).toEqual({
        ok: false,
        refusal: 'no-role',
      });
      expect(await validator.verify(await idp.token({ roleClaim: 'not-an-array' }))).toEqual({
        ok: false,
        refusal: 'no-role',
      });
    });

    it('reads the flat claim the recording realms map, where the pack points at it', async () => {
      const flat = new TokenValidator({ ...idp.pack, roleClaim: '/roles' }, { jwksCooldownMs: 0 });
      const verdict = await flat.verify(await idp.token({ roles: ['operator'], roleClaim: 'flat' }));
      expect(verdict.ok && verdict.actor.role).toBe('operator');
      // And the pointer is what decides: the same token read at the other pointer
      // has no role at all.
      expect(await validator.verify(await idp.token({ roles: ['operator'], roleClaim: 'flat' }))).toEqual({
        ok: false,
        refusal: 'no-role',
      });
    });

    it('is never read from anywhere but the claim', async () => {
      // There is no body here to name a role in — that is the point of the type:
      // `verify` takes a token and nothing else, so `apps/node` has no path from
      // a request body to a role (ADR-010 §1.4).
      const verdict = await validator.verify(await idp.token({ roles: ['viewer'] }));
      expect(verdict.ok && verdict.actor.role).toBe('viewer');
    });
  });

  describe('the audience claim a provider cannot set', () => {
    it('accepts `azp` where the signed pack says so, and nowhere else', async () => {
      const onAzp = new TokenValidator({ ...idp.pack, audienceClaim: 'azp' }, { jwksCooldownMs: 0 });
      const token = await idp.token({ audience: 'account', azp: 'cohort-agent' });

      expect((await onAzp.verify(token)).ok).toBe(true);
      expect(await validator.verify(token)).toEqual({ ok: false, refusal: 'audience' });
    });
  });

  describe('the freshness an officer write needs', () => {
    const actorAged = (minutes: number | null) => ({
      subject: 's',
      subjectHash: `sha256/${'a'.repeat(43)}`,
      role: 'officer' as const,
      ...(minutes === null ? {} : { authTime: new Date(Date.now() - minutes * 60_000) }),
      expiresAt: new Date(Date.now() + 300_000),
      issuer: idp.issuer,
      tokenHash: `sha256/${'b'.repeat(43)}`,
    });

    it('holds inside ten minutes and not outside them', () => {
      expect(authenticationIsFresh(actorAged(0))).toBe(true);
      expect(authenticationIsFresh(actorAged(9))).toBe(true);
      expect(authenticationIsFresh(actorAged(11))).toBe(false);
    });

    it('does not hold at all for a token that carries no auth_time', () => {
      // The realm has to put `auth_time` in the **access** token (Keycloak: the
      // `basic` client scope, SUP-1378). A node that treated its absence as
      // "fresh" would let a silently refreshed token sign a boundary.
      expect(authenticationIsFresh(actorAged(null))).toBe(false);
    });
  });
});
