import { PASSPORT_JWT_TYP, type PassportClaims } from '@cohort-agent/schemas';
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';

import { PassportIssueError } from '../errors.js';
import { issueDelegatedPassport, issueRootPassport } from '../issue.js';
import { verifyPassportChain } from '../verify.js';
import { EXCHANGE_HASH, node, resolverOver, scope, type TestNode } from './fixtures.js';

/**
 * Pharma → Clinic → Lab, as a chain of tokens.
 *
 * The three parties are real keys and real ES256 signatures; what stands in is only the way a
 * receiver comes by an issuer's identity document, which in a deployment is the pinned-channel
 * attestation of ADR-005 item 4 and here is a lookup. Every refusal below is a message a
 * correct Clinic would never send, which is the point of checking it on receipt.
 */
describe('a passport chain, Pharma to Clinic to Lab', () => {
  async function parties(): Promise<{ pharma: TestNode; clinic: TestNode; lab: TestNode }> {
    const [pharma, clinic, lab] = await Promise.all([node('pharma'), node('clinic', 'i-02'), node('lab-a', 'i-07')]);
    return { pharma: pharma as TestNode, clinic: clinic as TestNode, lab: lab as TestNode };
  }

  /** The root Pharma issues for its own request to the Clinic, and the Clinic's delegation of it. */
  async function chainToLab(overrides: { childScope?: ReturnType<typeof scope> } = {}) {
    const { pharma, clinic, lab } = await parties();
    const root = await issueRootPassport({
      issuer: pharma.issuer,
      audience: clinic.svid,
      scope: scope(),
      purpose: 'cohort-feasibility',
      exchangeHash: EXCHANGE_HASH,
    });
    const child = await issueDelegatedPassport({
      issuer: clinic.issuer,
      parent: root.claims,
      audience: lab.svid,
      scope: overrides.childScope ?? scope({ attributeClasses: ['biomarker.x.presence'] }),
      exchangeHash: `sha256/${'f'.repeat(43)}`,
    });
    return { pharma, clinic, lab, root, child };
  }

  it('verifies, and says where each issuer key came from', async () => {
    const { pharma, clinic, lab, root, child } = await chainToLab();
    const verdict = await verifyPassportChain({
      chain: [root.token, child.token],
      audience: lab.svid,
      exchangeHash: child.claims.exchange.hash,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([pharma, clinic]),
      maxDepth: 2,
    });

    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.chain.root.claims.jti).toBe(root.claims.jti);
    expect(verdict.chain.leaf.claims.jti).toBe(child.claims.jti);
    // The task is Pharma's all the way down, and the Clinic is named as the acting party.
    expect(verdict.chain.leaf.claims.sub).toBe(pharma.svid);
    expect(verdict.chain.leaf.claims.act?.sub).toBe(clinic.svid);
    expect(verdict.chain.leaf.claims.task.id).toBe(root.claims.task.id);
    expect(verdict.chain.leaf.claims.task.depth).toBe(1);
  });

  it('refuses a child whose scope is wider than its parent, and names the rule', async () => {
    // The acceptance criterion of SUP-1247: a Clinic that hands a lab a ceiling Pharma never
    // granted is refused on receipt, whatever its own issuer did or did not check.
    const { pharma, clinic, lab, root } = await chainToLab();
    const widened = await forge(clinic, {
      ...(await delegationClaims(clinic, root.claims, lab.svid)),
      scope: scope({ kMax: 50 }),
    });

    const verdict = await verifyPassportChain({
      chain: [root.token, widened],
      audience: lab.svid,
      exchangeHash: EXCHANGE_HASH,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([pharma, clinic]),
    });

    expect(verdict).toMatchObject({
      ok: false,
      stage: 'narrowing',
      reason: 'passport.scope-widened',
      link: 1,
    });
    if (verdict.ok) return;
    expect(verdict.detail).toContain('k-ceiling-falls');
    expect(verdict.detail).toContain('50');
  });

  it('refuses a link signed by a workload the parent did not authorise', async () => {
    // Lab A holds a passport addressed to it and tries to issue the next link to itself. The
    // parent named the Clinic as its audience, so the link does not belong to this chain.
    const { pharma, clinic, lab, root } = await chainToLab();
    const sideways = await issueDelegatedPassport({
      issuer: lab.issuer,
      parent: root.claims,
      audience: lab.svid,
      scope: scope(),
      exchangeHash: EXCHANGE_HASH,
    });

    const verdict = await verifyPassportChain({
      chain: [root.token, sideways.token],
      audience: lab.svid,
      exchangeHash: EXCHANGE_HASH,
      holderKid: lab.key.kid,
      resolveIssuer: resolverOver([pharma, clinic, lab]),
    });

    expect(verdict).toMatchObject({ ok: false, stage: 'narrowing', reason: 'passport.chain-broken' });
    if (verdict.ok) return;
    expect(verdict.detail).toContain('authorised');
  });

  it('refuses a chain whose root was not presented', async () => {
    const { pharma, clinic, lab, child } = await chainToLab();
    const verdict = await verifyPassportChain({
      chain: [child.token],
      audience: lab.svid,
      exchangeHash: child.claims.exchange.hash,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([pharma, clinic]),
    });
    expect(verdict).toMatchObject({ ok: false, reason: 'passport.chain-broken', link: 0 });
  });

  it('refuses a token whose body was edited after it was signed', async () => {
    const { pharma, clinic, lab, root, child } = await chainToLab();
    const [header, , signature] = child.token.split('.');
    const edited = {
      ...child.claims,
      scope: { ...child.claims.scope, kMax: 50 },
    };
    const tampered = `${header}.${Buffer.from(JSON.stringify(edited)).toString('base64url')}.${signature}`;

    const verdict = await verifyPassportChain({
      chain: [root.token, tampered],
      audience: lab.svid,
      exchangeHash: child.claims.exchange.hash,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([pharma, clinic]),
    });
    expect(verdict).toMatchObject({ ok: false, stage: 'signature', reason: 'passport.signature' });
  });

  it('refuses an issuer it cannot attest', async () => {
    // Pharma, seen from a lab whose pack does not pin Pharma's cloud root: the root link is
    // unverifiable, which is the consequence ADR-005 item 4 records rather than a surprise.
    const { clinic, lab, root, child } = await chainToLab();
    const verdict = await verifyPassportChain({
      chain: [root.token, child.token],
      audience: lab.svid,
      exchangeHash: child.claims.exchange.hash,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([clinic]),
    });
    expect(verdict).toMatchObject({ ok: false, stage: 'issuer', reason: 'passport.issuer-unresolved', link: 0 });
  });

  it('refuses a passport addressed to another node', async () => {
    const { pharma, clinic, lab, root, child } = await chainToLab();
    const verdict = await verifyPassportChain({
      chain: [root.token, child.token],
      audience: pharma.svid,
      exchangeHash: child.claims.exchange.hash,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([pharma, clinic]),
    });
    expect(verdict).toMatchObject({ ok: false, stage: 'claims', reason: 'passport.audience-mismatch' });
    void lab;
  });

  it('refuses a passport presented by something other than its holder', async () => {
    const { pharma, clinic, lab, root, child } = await chainToLab();
    const verdict = await verifyPassportChain({
      chain: [root.token, child.token],
      audience: lab.svid,
      exchangeHash: child.claims.exchange.hash,
      // A token lifted out of a log and replayed by whoever found it: holder-of-key is what
      // makes that useless (ADR-005, alternatives).
      holderKid: lab.key.kid,
      resolveIssuer: resolverOver([pharma, clinic]),
    });
    expect(verdict).toMatchObject({ ok: false, stage: 'binding', reason: 'passport.holder-mismatch' });
  });

  it('refuses a passport that is not bound to the request it arrived with', async () => {
    const { pharma, clinic, lab, root, child } = await chainToLab();
    const verdict = await verifyPassportChain({
      chain: [root.token, child.token],
      audience: lab.svid,
      exchangeHash: `sha256/${'z'.repeat(43)}`,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([pharma, clinic]),
    });
    expect(verdict).toMatchObject({ ok: false, stage: 'binding', reason: 'passport.exchange-mismatch' });
  });

  it('refuses an expired passport', async () => {
    const { pharma, clinic, lab, root, child } = await chainToLab();
    const verdict = await verifyPassportChain({
      chain: [root.token, child.token],
      audience: lab.svid,
      exchangeHash: child.claims.exchange.hash,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([pharma, clinic]),
      now: new Date(Date.now() + 30 * 60_000),
    });
    expect(verdict).toMatchObject({ ok: false, stage: 'claims', reason: 'passport.expired' });
  });

  it('refuses a passport minted with a lifetime past the 15-minute bound', async () => {
    const { pharma, clinic, lab, root } = await chainToLab();
    const base = await delegationClaims(clinic, root.claims, lab.svid);
    const long = await forge(clinic, {
      ...base,
      exp: base.iat + 60 * 60,
      scope: { ...base.scope, notAfter: new Date(Date.now() + 2 * 60 * 60_000).toISOString() },
    });
    const verdict = await verifyPassportChain({
      chain: [root.token, long],
      audience: lab.svid,
      exchangeHash: base.exchange.hash,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([pharma, clinic]),
    });
    expect(verdict).toMatchObject({ ok: false, reason: 'passport.lifetime-too-long' });
  });

  it('refuses a chain deeper than this organization accepts', async () => {
    const { pharma, clinic, lab, root, child } = await chainToLab();
    const verdict = await verifyPassportChain({
      chain: [root.token, child.token],
      audience: lab.svid,
      exchangeHash: child.claims.exchange.hash,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([pharma, clinic]),
      // A pack that says "I accept originating requests and nothing delegated".
      maxDepth: 0,
    });
    expect(verdict).toMatchObject({ ok: false, reason: 'passport.chain-too-long' });
  });

  it('refuses a caller that presents no passport at all', async () => {
    const { clinic, lab } = await chainToLab();
    const verdict = await verifyPassportChain({
      chain: [],
      audience: lab.svid,
      exchangeHash: EXCHANGE_HASH,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([]),
    });
    expect(verdict).toMatchObject({ ok: false, stage: 'pre-check', reason: 'passport.missing' });
  });

  it.each([
    ['another typ, so a JWS for one purpose cannot be read as another', { typ: 'JWT' }, 'passport.malformed'],
    ['an algorithm nothing here signs with', { alg: 'HS256' }, 'passport.unsupported-algorithm'],
    ['no algorithm at all', { alg: 'none' }, 'passport.unsupported-algorithm'],
  ])('refuses a token with %s', async (_label, header, reason) => {
    const { pharma, clinic, lab, root } = await chainToLab();
    const base = await delegationClaims(clinic, root.claims, lab.svid);
    // Assembled by hand: `SignJWT` will not produce any of these, and the header is read
    // before a signature is, which is the order that lets the refusal name the header.
    const odd = handwritten({ alg: 'ES256', kid: clinic.key.kid, typ: PASSPORT_JWT_TYP, ...header }, base);
    const verdict = await verifyPassportChain({
      chain: [root.token, odd],
      audience: lab.svid,
      exchangeHash: base.exchange.hash,
      holderKid: clinic.key.kid,
      resolveIssuer: resolverOver([pharma, clinic]),
    });
    expect(verdict).toMatchObject({ ok: false, stage: 'decode', reason });
  });
});

describe('the issuer refuses to sign what the rule forbids', () => {
  it('will not widen a scope it was delegated', async () => {
    const [pharma, clinic, lab] = await Promise.all([node('pharma'), node('clinic'), node('lab-a')]);
    const root = await issueRootPassport({
      issuer: (pharma as TestNode).issuer,
      audience: (clinic as TestNode).svid,
      scope: scope(),
      purpose: 'cohort-feasibility',
      exchangeHash: EXCHANGE_HASH,
    });

    await expect(
      issueDelegatedPassport({
        issuer: (clinic as TestNode).issuer,
        parent: root.claims,
        audience: (lab as TestNode).svid,
        scope: scope({ kMax: 50 }),
        exchangeHash: EXCHANGE_HASH,
      }),
    ).rejects.toThrow(PassportIssueError);
  });

  it('will not delegate past the depth bound', async () => {
    const [a, b, c, d] = await Promise.all([node('pharma'), node('clinic'), node('lab-a'), node('lab-b')]);
    const root = await issueRootPassport({
      issuer: (a as TestNode).issuer,
      audience: (b as TestNode).svid,
      scope: scope(),
      purpose: 'cohort-feasibility',
      exchangeHash: EXCHANGE_HASH,
    });
    const first = await issueDelegatedPassport({
      issuer: (b as TestNode).issuer,
      parent: root.claims,
      audience: (c as TestNode).svid,
      scope: scope(),
      exchangeHash: EXCHANGE_HASH,
    });
    const second = await issueDelegatedPassport({
      issuer: (c as TestNode).issuer,
      parent: first.claims,
      audience: (d as TestNode).svid,
      scope: scope(),
      exchangeHash: EXCHANGE_HASH,
    });
    expect(second.claims.task.depth).toBe(2);

    await expect(
      issueDelegatedPassport({
        issuer: (d as TestNode).issuer,
        parent: second.claims,
        audience: (a as TestNode).svid,
        scope: scope(),
        exchangeHash: EXCHANGE_HASH,
      }),
    ).rejects.toThrow(/depth 3/);
  });

  it('will not sign a scope that permits nothing', async () => {
    const [a, b] = await Promise.all([node('pharma'), node('clinic')]);
    await expect(
      issueRootPassport({
        issuer: (a as TestNode).issuer,
        audience: (b as TestNode).svid,
        scope: scope({ kMin: 50, kMax: 20 }),
        purpose: 'cohort-feasibility',
        exchangeHash: EXCHANGE_HASH,
      }),
    ).rejects.toThrow(PassportIssueError);
  });
});

/**
 * The claims a correct delegation would carry — the starting point for a token a *buggy or
 * hostile* issuer would sign, which is what several cases above need and `issueDelegatedPassport`
 * refuses to produce.
 */
async function delegationClaims(issuer: TestNode, parent: PassportClaims, audience: string): Promise<PassportClaims> {
  const iat = Math.floor(Date.now() / 1000);
  return {
    iss: issuer.svid,
    sub: parent.sub,
    aud: audience,
    iat,
    exp: Math.min(iat + 600, parent.exp),
    jti: 'abcdef0123456789',
    cnf: { jkt: issuer.key.kid },
    task: { id: parent.task.id, purpose: parent.task.purpose, depth: parent.task.depth + 1, parentJti: parent.jti },
    scope: parent.scope,
    policy: { ...issuer.issuer.policy },
    exchange: { hash: parent.exchange.hash },
    act: { sub: issuer.svid },
  } as PassportClaims;
}

/** A compact JWS with any header at all and a signature that was never computed. */
function handwritten(header: Record<string, unknown>, claims: PassportClaims): string {
  const segment = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${segment(header)}.${segment(claims)}.${Buffer.from('not-a-signature').toString('base64url')}`;
}

/** Signs claims as they are given, bypassing the issuer-side rule. */
async function forge(issuer: TestNode, claims: PassportClaims): Promise<string> {
  return await new SignJWT(claims as unknown as Record<string, unknown>)
    .setProtectedHeader({ alg: 'ES256', kid: issuer.key.kid, typ: PASSPORT_JWT_TYP })
    .sign(issuer.key.privateKey);
}
