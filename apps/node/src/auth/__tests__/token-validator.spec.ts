import type { PackIdentityProvider } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type FakeIdentityProvider, startIdentityProvider } from '../../testing/identity-provider.js';
import {
  authenticationIsFresh,
  type IdentityProviderAttestor,
  type IdentityProviderEvidence,
  PROVIDER_ATTESTATION_MAX_AGE_MS,
  type ProviderAttestation,
  TokenValidator,
} from '../token-validator.js';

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

  /**
   * The case the discovery test above does **not** cover (CTO review of PR #97).
   *
   * Once discovery has succeeded its result is cached for the life of the
   * process, and the key set is fetched later, from inside `jwtVerify`, whenever
   * a token arrives with a `kid` the cache does not hold. A provider that has
   * gone away by then fails *there*, and `jose` reports it as a raw
   * `TypeError: fetch failed` with no code — which landed in the default branch
   * and was answered as `malformed`: a 401 telling a person their deployment's
   * issuer settings disagree with the provider, for an outage. On a realm that was
   * restarted or restored, the unknown `kid` and the outage arrive together.
   */
  it('reports a provider that goes away after discovery as unreachable, not as a bad token', async () => {
    const provider = await startIdentityProvider();
    const validator = new TokenValidator(provider.pack, { jwksCooldownMs: 0 });

    // Discovery and the first key set, both cached from here on.
    expect((await validator.verify(await provider.token({ roles: ['viewer'] }))).ok).toBe(true);

    // The realm is restored under the same issuer with new keys, and is down at
    // the moment a token signed by one of them arrives.
    await provider.rotate();
    const rotated = await provider.token({ roles: ['officer'] });
    await provider.close();

    expect(await validator.verify(rotated)).toEqual({ ok: false, refusal: 'provider-unreachable' });
  });

  it('reports a key set the provider answers with a status for as unreachable', async () => {
    // The other half of the same case: the issuer is up and its key set is not.
    // `jose` raises `ERR_JOSE_GENERIC` for a non-200 there, which is as far from
    // "this token is malformed" as the fetch failure is.
    const provider = await startIdentityProvider();
    try {
      const refusing: typeof fetch = async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith('/protocol/openid-connect/certs')) return new Response('nope', { status: 503 });
        return await fetch(input, init);
      };
      const validator = new TokenValidator(provider.pack, { fetch: refusing, jwksCooldownMs: 0 });

      expect(await validator.verify(await provider.token({ roles: ['viewer'] }))).toEqual({
        ok: false,
        refusal: 'provider-unreachable',
      });
      // And the injected fetch is the one the key set went through, which is the
      // point of passing it to `jose` rather than only to discovery.
      expect(provider.jwksFetches).toBe(0);
    } finally {
      await provider.close();
    }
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

  /**
   * The provider an officer moved the organization to (ADR-010 §1.3, §5.4).
   *
   * The identity provider starts in the signed pack and may afterwards be changed
   * through the console. This is the other half of that: a node that applied a new
   * issuer and kept verifying against the old one would be a node whose officer
   * moved the door and whose lock did not follow — and the change would *look*
   * applied, because the ledger and the settings document would both say so.
   */
  describe('the provider this validator is pointed at', () => {
    it('drops the cached key set when the issuer moves, and verifies against the new one', async () => {
      const moved = await startIdentityProvider({ displayName: 'the realm it moved to' });
      try {
        const pointed = new TokenValidator(idp.pack, { jwksCooldownMs: 0 });
        expect((await pointed.verify(await idp.token({ roles: ['officer'] }))).ok).toBe(true);

        pointed.reconfigure(moved.pack);

        expect(pointed.provider.issuer).toBe(moved.issuer);
        expect((await pointed.verify(await moved.token({ roles: ['officer'] }))).ok).toBe(true);
        /* A token the previous realm signed fails at the signature rather than at
           the issuer: the key set this validator now holds is the new realm's, and
           the signature is checked before `iss` is compared. Either way it is a
           401, which is the screen somebody holding a token from the realm this
           organization has moved off is owed. */
        expect(await pointed.verify(await idp.token({ roles: ['officer'] }))).toEqual({
          ok: false,
          refusal: 'signature',
        });
      } finally {
        await moved.close();
      }
    });

    /**
     * An officer who applied a display-name change should not cost the node its
     * key set: the discovery document and the keys belong to the issuer, and the
     * issuer did not move.
     */
    it('keeps the key set when nothing it verifies against changed', async () => {
      const pointed = new TokenValidator(idp.pack, { jwksCooldownMs: 0 });
      expect((await pointed.verify(await idp.token({ roles: ['viewer'] }))).ok).toBe(true);

      const before = idp.jwksFetches;
      pointed.reconfigure({ ...idp.pack, displayName: 'The Clinic, renamed' });

      expect((await pointed.verify(await idp.token({ roles: ['viewer'] }))).ok).toBe(true);
      expect(idp.jwksFetches).toBe(before);
      expect(pointed.provider.displayName).toBe('The Clinic, renamed');
    });

    it('re-discovers when the role claim or the client moves, because the audience check does', async () => {
      const pointed = new TokenValidator(idp.pack, { jwksCooldownMs: 0 });
      expect((await pointed.verify(await idp.token({ roles: ['officer'] }))).ok).toBe(true);

      pointed.reconfigure({ ...idp.pack, clientId: 'another-client' });

      // The token's audience is the client the pack named a moment ago, which is
      // not the one this validator now requires.
      expect(await pointed.verify(await idp.token({ roles: ['officer'] }))).toEqual({
        ok: false,
        refusal: 'audience',
      });
    });
  });
});

/**
 * The provider's **own deployment**, checked before a key is read from it
 * (ADR-010 §6, SUP-1422).
 *
 * The pinned evidence used to be read and stamped onto every change receipt with
 * nothing checking it, while the Settings screen said a replaced provider was
 * refused the way a replaced peer is. These cases are that sentence: what the
 * validator does with each of the attestor's three answers, when it asks, and
 * what it puts on the actor — the number the receipt then carries.
 *
 * The attestor itself is a stub here, and the pinned channel, the pinned root and
 * the digest comparison behind it are
 * `packages/peer-attestation/src/__tests__/peer-verifier.spec.ts`'s. Split that
 * way because each half has a harness the other does not: this one needs a live
 * issuer signing real tokens, and that one needs a live TLS host publishing real
 * Deployment Evidence.
 */
describe('the identity provider’s own deployment', () => {
  const APPROVED = 'a'.repeat(64);
  let idp: FakeIdentityProvider;

  beforeAll(async () => {
    idp = await startIdentityProvider();
  });

  afterAll(async () => {
    await idp?.close();
  });

  /** The pin off a provider this suite built with one, which is every `pinned()`. */
  const evidenceOf = (provider: PackIdentityProvider): IdentityProviderEvidence => {
    const { evidence } = provider;
    if (evidence === undefined) throw new Error('this provider pins no evidence');
    return evidence;
  };

  /** The provider as a pack that pins its deployment names it. */
  const pinned = (): PackIdentityProvider => ({
    ...idp.pack,
    evidence: { hostname: '127.0.0.1', cloud: 'recording-cloud-1', cloudBuild: 'api-6d36444', digest: APPROVED },
  });

  /** An attestor that answers one way, counting how often it was asked. */
  const attestor = (answer: ProviderAttestation | (() => ProviderAttestation)) => {
    const calls: IdentityProviderEvidence[] = [];
    const attest: IdentityProviderAttestor = async (evidence) => {
      calls.push(evidence);
      return typeof answer === 'function' ? answer() : answer;
    };
    return { attest, calls };
  };

  it('records the digest it observed on the actor, which is what a receipt carries', async () => {
    const observed = 'b'.repeat(64);
    const { attest, calls } = attestor({ ok: true, evidenceDigest: observed });
    const validator = new TokenValidator(pinned(), { attestProvider: attest, jwksCooldownMs: 0 });

    const verdict = await validator.verify(await idp.token({ roles: ['officer'] }));
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    /* The **observed** number and not `APPROVED`, which is the whole of this
       issue: a receipt that carried the declared digest would state a version
       the node had not looked at. The two are equal on a real deployment,
       because a mismatch never reaches here — they are deliberately different
       in this case so that a copy of the setting cannot pass it. */
    expect(verdict.actor.idpEvidenceDigest).toBe(observed);
    expect(validator.observedEvidenceDigest).toBe(observed);
    /* Twice on a first verify, and both times about the pin the signed document
       names: once before discovery, and once in front of the key-set fetch
       itself, which is the one `jose` makes from inside `jwtVerify`. */
    expect(calls).toEqual([pinned().evidence, pinned().evidence]);
  });

  it('refuses every token where the provider is not the approved deployment, and reads no key', async () => {
    const { attest } = attestor({
      ok: false,
      refusal: 'provider-unattested',
      detail: 'digest/digest.not-approved: it attests to something else',
    });
    const before = idp.jwksFetches;
    const validator = new TokenValidator(pinned(), { attestProvider: attest, jwksCooldownMs: 0 });

    expect(await validator.verify(await idp.token({ roles: ['officer'] }))).toEqual({
      ok: false,
      refusal: 'provider-unattested',
    });
    // Not one key, and not one discovery document: a provider that is not the
    // approved deployment has nothing this node wants to read.
    expect(idp.jwksFetches).toBe(before);
    expect(validator.observedEvidenceDigest).toBeUndefined();
  });

  it('reports a provider whose evidence could not be read as unreachable, not as unattested', async () => {
    const { attest } = attestor({
      ok: false,
      refusal: 'provider-unreachable',
      detail: 'tls-pin/pin.transport: the channel would not open',
    });
    const validator = new TokenValidator(pinned(), { attestProvider: attest, jwksCooldownMs: 0 });

    expect(await validator.verify(await idp.token({ roles: ['officer'] }))).toEqual({
      ok: false,
      refusal: 'provider-unreachable',
    });
  });

  /**
   * A pin and no way to check it is a **process built without the check**, not a
   * process that may skip it (CTO review of PR #128).
   *
   * It is reachable — `attestProvider` is an option — and what it used to do was
   * accept every token and leave `idp.evidence_digest` off the receipt, which is
   * the quiet half of the same defect: the screen says a replaced provider is
   * refused and nothing is refused. Refused instead, so that pinned evidence and
   * an observed digest cannot come apart.
   */
  it('refuses every token where the pin is there and nothing can check it', async () => {
    const validator = new TokenValidator(pinned(), { jwksCooldownMs: 0 });

    expect(await validator.verify(await idp.token({ roles: ['officer'] }))).toEqual({
      ok: false,
      refusal: 'provider-unattested',
    });
    expect(validator.observedEvidenceDigest).toBeUndefined();
  });

  /**
   * The same invariant from the other end: **an accepted token always carries the
   * digest that justifies the receipt its change will be written with.** Checked
   * where the actor is assembled rather than reasoned about, because a concurrent
   * request whose own attestation was refused clears the memo and this verdict
   * was computed against a key set read before that.
   */
  it('never builds an actor without a digest while evidence is pinned', async () => {
    const digests = ['f'.repeat(64), 'a'.repeat(64)];
    const { attest } = attestor(() => ({ ok: true, evidenceDigest: digests.shift() ?? 'a'.repeat(64) }));
    const validator = new TokenValidator(pinned(), { attestProvider: attest, jwksCooldownMs: 0 });

    for (const role of ['viewer', 'operator', 'officer'] as const) {
      const verdict = await validator.verify(await idp.token({ roles: [role] }));
      expect(verdict.ok).toBe(true);
      if (!verdict.ok) return;
      expect(verdict.actor.idpEvidenceDigest).toBeDefined();
    }
  });

  /**
   * A deployment whose officer pinned nothing. Nothing is checked, nobody is
   * refused, and the absence is what `verify` prints as "identity provider: not
   * attested" — which is the honest answer and not a default that hides.
   */
  it('accepts a provider whose deployment this organization never pinned, and records no digest', async () => {
    const { attest, calls } = attestor({ ok: true, evidenceDigest: APPROVED });
    const validator = new TokenValidator(idp.pack, { attestProvider: attest, jwksCooldownMs: 0 });

    const verdict = await validator.verify(await idp.token({ roles: ['viewer'] }));
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.actor.idpEvidenceDigest).toBeUndefined();
    expect(calls).toEqual([]);
  });

  /**
   * The case the cadence exists for: a realm rebuilt under the same issuer is a
   * `kid` the node has never seen, and `jose` goes back to the key set for it.
   * That fetch is the one moment a replaced deployment can be caught, so it takes
   * a fresh observation rather than the one the request path is standing on.
   */
  it('attests again on every key-set fetch, which is where a rebuilt realm shows up', async () => {
    let digest = APPROVED;
    const { attest, calls } = attestor(() => ({ ok: true, evidenceDigest: digest }));
    const validator = new TokenValidator(pinned(), { attestProvider: attest, jwksCooldownMs: 0 });

    expect((await validator.verify(await idp.token({ roles: ['viewer'] }))).ok).toBe(true);
    const afterFirst = calls.length;
    expect(afterFirst).toBeGreaterThanOrEqual(2);

    // A second token on the cached key set asks nobody: the observation stands.
    expect((await validator.verify(await idp.token({ roles: ['viewer'] }))).ok).toBe(true);
    expect(calls.length).toBe(afterFirst);

    // The realm is rebuilt, and the provider now attests to a different version
    // of itself — which this node is told about because the unknown `kid` sends
    // `jose` back to the key set.
    await idp.rotate();
    digest = 'c'.repeat(64);
    const verdict = await validator.verify(await idp.token({ roles: ['officer'] }));
    expect(calls.length).toBeGreaterThan(afterFirst);
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.actor.idpEvidenceDigest).toBe('c'.repeat(64));
  });

  it('refuses the refreshed key set when the rebuilt provider is not the approved deployment', async () => {
    let answer: ProviderAttestation = { ok: true, evidenceDigest: APPROVED };
    const { attest } = attestor(() => answer);
    const provider = await startIdentityProvider();
    try {
      const validator = new TokenValidator(
        { ...provider.pack, evidence: pinned().evidence },
        { attestProvider: attest, jwksCooldownMs: 0 },
      );
      expect((await validator.verify(await provider.token({ roles: ['viewer'] }))).ok).toBe(true);

      // The realm comes back as a deployment nobody approved. The token is
      // signed by a key the node would have to fetch, and the fetch is what the
      // attestation sits in front of.
      await provider.rotate();
      answer = { ok: false, refusal: 'provider-unattested', detail: 'digest/digest.not-approved: another version' };

      expect(await validator.verify(await provider.token({ roles: ['officer'] }))).toEqual({
        ok: false,
        refusal: 'provider-unattested',
      });
    } finally {
      await provider.close();
    }
  });

  /**
   * The observation is allowed to stand for the request path, and not for
   * longer than `PROVIDER_ATTESTATION_MAX_AGE_MS`: a deployment quietly serving
   * tokens off a cached key set is the gap this bounds.
   */
  it('takes the observation again once it is older than the maximum age', async () => {
    let now = Date.parse('2027-01-01T00:00:00Z');
    const { attest, calls } = attestor({ ok: true, evidenceDigest: APPROVED });
    const validator = new TokenValidator(pinned(), {
      attestProvider: attest,
      jwksCooldownMs: 0,
      now: () => now,
    });

    expect((await validator.verify(await idp.token({ roles: ['viewer'] }))).ok).toBe(true);
    const afterFirst = calls.length;

    now += PROVIDER_ATTESTATION_MAX_AGE_MS - 1_000;
    expect((await validator.verify(await idp.token({ roles: ['viewer'] }))).ok).toBe(true);
    expect(calls.length).toBe(afterFirst);

    now += 2_000;
    expect((await validator.verify(await idp.token({ roles: ['viewer'] }))).ok).toBe(true);
    expect(calls.length).toBe(afterFirst + 1);
  });

  /**
   * An officer may move the pin through the console (§5.4), and a validator that
   * kept attesting against the old one would be a lock that did not follow the
   * door — the same defect a cached key set after a moved issuer would be.
   */
  it('drops the observation when an officer applies a different pin', async () => {
    const { attest, calls } = attestor({ ok: true, evidenceDigest: APPROVED });
    const validator = new TokenValidator(pinned(), { attestProvider: attest, jwksCooldownMs: 0 });
    expect((await validator.verify(await idp.token({ roles: ['viewer'] }))).ok).toBe(true);
    const afterFirst = calls.length;

    const moved = pinned();
    validator.reconfigure({ ...moved, evidence: { ...evidenceOf(moved), digest: 'd'.repeat(64) } });
    expect(validator.observedEvidenceDigest).toBeUndefined();

    expect((await validator.verify(await idp.token({ roles: ['viewer'] }))).ok).toBe(true);
    expect(calls.length).toBeGreaterThan(afterFirst);
    expect(calls.at(-1)?.digest).toBe('d'.repeat(64));
  });

  /** A display-name change is not a moved pin, and must not cost an observation. */
  it('keeps the observation when nothing about the provider’s deployment moved', async () => {
    const { attest, calls } = attestor({ ok: true, evidenceDigest: APPROVED });
    const validator = new TokenValidator(pinned(), { attestProvider: attest, jwksCooldownMs: 0 });
    expect((await validator.verify(await idp.token({ roles: ['viewer'] }))).ok).toBe(true);
    const afterFirst = calls.length;

    validator.reconfigure({ ...pinned(), displayName: 'The Clinic, renamed' });
    expect(validator.observedEvidenceDigest).toBe(APPROVED);
    expect((await validator.verify(await idp.token({ roles: ['viewer'] }))).ok).toBe(true);
    expect(calls.length).toBe(afterFirst);
  });
});
