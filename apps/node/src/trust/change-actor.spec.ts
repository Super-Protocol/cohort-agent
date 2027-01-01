import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { ConsoleActor } from '../auth/console-actor.js';
import { attributesOf, changeActorOf } from './change-actor.js';

/**
 * Who authorized a generation of the applied trust chain, recorded one way
 * (ADR-010 §2.3, §6, SUP-1422 and SUP-1419).
 *
 * The two assertions below are about the same field from two directions: the
 * digest on a change receipt is the one this node **observed** on the identity
 * provider's own deployment, and it reaches the receipt from the actor the token
 * validator built — never from the settings, which hold what an officer approved
 * for that provider and not what the node saw.
 *
 * The grep at the bottom is the one that earns its place. Two services append to
 * this one chain, consecutively, over the same `previousHash` links; the first
 * copy of these helpers to drift produces two receipts on one chain that mean
 * different things by one field, with nothing on either saying so. That is not a
 * hypothetical — it happened on this branch inside a single review cycle.
 */
const actor: ConsoleActor = {
  /* `sub` and the token's `exp` are on the actor and on neither projection: the
     first is kept in the process and never published (§2.3), and the second is
     about the credential rather than about the change. They are here so the
     fixture is a whole actor, and the last assertion is what holds them off. */
  subject: 'the-subject-claim',
  expiresAt: new Date('2026-12-31T09:30:00.000Z'),
  displayName: 'M. Halvorsen',
  subjectHash: `sha256/${'A'.repeat(43)}`,
  role: 'officer',
  tokenHash: `sha256/${'B'.repeat(43)}`,
  issuer: 'https://idp.test/realms/clinic',
  jti: 'a-token-id',
  authTime: new Date('2026-12-31T09:00:00.000Z'),
  kid: 'C'.repeat(43),
  acr: '1',
  amr: ['pwd', 'otp'],
  idpEvidenceDigest: 'd'.repeat(64),
};

describe('the actor a trust generation is recorded under', () => {
  it('publishes the digest this node observed on the provider’s own deployment', () => {
    expect(attributesOf(actor)['idp.evidence_digest']).toBe(actor.idpEvidenceDigest);
    expect(changeActorOf(actor).idpEvidenceDigest).toBe(actor.idpEvidenceDigest);
  });

  /* A pack that pins no evidence for its provider is a deployment `verify`
     prints as "identity provider: not attested", and the absence is the claim.
     A field that defaulted to something would put a number on a receipt for a
     deployment nobody looked at. */
  it('leaves it off entirely where the node attested nothing', () => {
    const { idpEvidenceDigest: _unattested, ...unattested } = actor;

    expect(attributesOf(unattested)).not.toHaveProperty('idp.evidence_digest');
    expect(changeActorOf(unattested)).not.toHaveProperty('idpEvidenceDigest');
  });

  it('carries the opaque subject and never the claim, the name or the expiry', () => {
    const published = JSON.stringify([attributesOf(actor), changeActorOf(actor)]);

    expect(published).toContain(actor.subjectHash);
    // `sub`, the display name and the token's `exp` are on the actor and on no
    // receipt: the ledger is published (ADR-010 §2.3).
    expect(published).not.toContain(actor.subject);
    expect(published).not.toContain('M. Halvorsen');
    expect(published).not.toContain(actor.expiresAt.toISOString());
  });

  /**
   * Neither service on this chain builds an actor of its own.
   *
   * Read off the sources rather than asserted through a stand, because what this
   * guards is the *shape of the code*: a second copy of these two functions
   * compiles, passes every end-to-end suite on a pack that pins no provider
   * evidence, and is wrong only on the deployments that do.
   */
  it('is the only place either service on this chain builds one', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const file of ['peers-apply.service.ts', 'roots-import.service.ts']) {
      const source = readFileSync(join(here, file), 'utf8');
      expect(`${file}: ${source.includes('function attributesOf')}`).toBe(`${file}: false`);
      expect(`${file}: ${source.includes('function changeActorOf')}`).toBe(`${file}: false`);
      // And neither reads the declared digest off the settings behind its back.
      expect(`${file}: ${source.includes('identityProvider?.evidence')}`).toBe(`${file}: false`);
    }
  });
});
