import type { AdmittedCaller, ExchangeRequest, HandshakeDecision } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { AdmittedExchangeStore } from './admitted-exchange.store.js';

/**
 * What a revoke closes, counted by the store the revoke empties (ADR-010 §4.2).
 *
 * The dry run and the real one are the same code on purpose: the officer is shown
 * "this closes two agreements and stops one run" before they apply, and a second
 * implementation behind that number is how a confirmation screen starts lying.
 */

const CLINIC = 'clinic.conf-apps.superprotocol.dev';
const PHARMA = 'pharma.conf-apps.superprotocol.dev';
const POLICY_HASH = 'a'.repeat(64);
const ENTITIES_HASH = 'f'.repeat(64);

function admit(
  store: AdmittedExchangeStore,
  args: { callerHost: string; exchangeHash: string; evidenceDigest?: string; entitiesHash?: string },
): void {
  store.record({
    caller: {
      hostname: args.callerHost,
      spiffeId: `spiffe://${args.callerHost}/cohort-agent/node/${'1'.repeat(12)}`,
      evidenceDigest: args.evidenceDigest ?? 'b'.repeat(64),
      // The chain the caller presented with its `HandshakeProve`. Kept with the agreement, because
      // a `LabRequest` on it declares the chain its data leg runs under and is held to this one
      // (SUP-1401); what a revoke closes does not depend on it.
      passportChain: [`leaf.addressed.to.${args.callerHost}`],
    } as unknown as AdmittedCaller,
    request: {
      context: {
        outputKind: 'range',
        minSampleSize: 10,
        roundingWidth: 20,
        attributeClasses: ['age.band'],
        rawRecords: false,
        freeText: false,
        purpose: 'cohort-feasibility',
      },
    } as unknown as ExchangeRequest,
    decision: { outcome: 'ADMITTED', exchangeHash: args.exchangeHash } as unknown as HandshakeDecision,
    boundary: { policyHash: POLICY_HASH, entitiesHash: args.entitiesHash ?? ENTITIES_HASH },
  });
}

describe('what a revoke of one peer closes', () => {
  it('counts the agreements and the runs they are being driven from, without closing them', () => {
    const store = new AdmittedExchangeStore();
    admit(store, { callerHost: PHARMA, exchangeHash: 'c'.repeat(64) });
    admit(store, { callerHost: PHARMA, exchangeHash: 'd'.repeat(64) });
    admit(store, { callerHost: CLINIC, exchangeHash: 'e'.repeat(64) });
    // An agreement binds a gate session on its first message; one of these two has
    // carried a message and the other has not.
    store.find('c'.repeat(64), PHARMA, 'session-1');

    expect(store.openFor(PHARMA)).toEqual({ agreements: 2, sessions: 1 });
    expect(store.openFor(CLINIC)).toEqual({ agreements: 1, sessions: 0 });
    // Nothing was closed by asking.
    expect(store.live()).toHaveLength(3);
  });

  it('answers zero for a peer this node has never admitted, which is a fact and not an absence', () => {
    const store = new AdmittedExchangeStore();

    expect(store.openFor('lab-d.conf-apps.superprotocol.dev')).toEqual({ agreements: 0, sessions: 0 });
  });

  it('closes every agreement with that peer and leaves every other one standing', () => {
    const store = new AdmittedExchangeStore();
    admit(store, { callerHost: PHARMA, exchangeHash: 'c'.repeat(64) });
    admit(store, { callerHost: PHARMA, exchangeHash: 'd'.repeat(64) });
    admit(store, { callerHost: CLINIC, exchangeHash: 'e'.repeat(64) });

    const closed = store.closeForPeer(PHARMA);

    expect(closed.map((entry) => entry.exchangeHash).sort()).toEqual(['c'.repeat(64), 'd'.repeat(64)]);
    expect(store.live().map((entry) => entry.callerHost)).toEqual([CLINIC]);
    expect(store.find('c'.repeat(64), PHARMA, 'session-1')).toBeNull();
  });

  it('closes wide: an agreement admitted under another version goes with the rest', () => {
    // A revoke that spared an agreement admitted under a version it did not name
    // would leave a live agreement resting on an approval the organization has
    // withdrawn. A re-handshake costs one round trip and tells the peer the truth.
    const store = new AdmittedExchangeStore();
    admit(store, { callerHost: PHARMA, exchangeHash: 'c'.repeat(64), evidenceDigest: '1'.repeat(64) });
    admit(store, { callerHost: PHARMA, exchangeHash: 'd'.repeat(64), evidenceDigest: '2'.repeat(64) });

    expect(store.closeForPeer(PHARMA)).toHaveLength(2);
    expect(store.live()).toEqual([]);
  });

  it('names the version each closed agreement was admitted under, for the receipt', () => {
    const store = new AdmittedExchangeStore();
    admit(store, { callerHost: PHARMA, exchangeHash: 'c'.repeat(64), evidenceDigest: '3'.repeat(64) });

    expect(store.closeForPeer(PHARMA)[0]?.callerDigest).toBe('3'.repeat(64));
  });

  it('leaves the store untouched on a dry run, which is what the confirmation screen reads', () => {
    const store = new AdmittedExchangeStore();
    admit(store, { callerHost: PHARMA, exchangeHash: 'c'.repeat(64) });

    expect(store.closeForPeer(PHARMA, { dryRun: true })).toHaveLength(1);
    expect(store.live()).toHaveLength(1);
  });

  it('does not count an agreement that has already expired', () => {
    const store = new AdmittedExchangeStore().withTtl(1);
    admit(store, { callerHost: PHARMA, exchangeHash: 'c'.repeat(64) });

    expect(store.openFor(PHARMA, Date.now() + 1_000)).toEqual({ agreements: 0, sessions: 0 });
    expect(store.closeForPeer(PHARMA, { now: Date.now() + 1_000 })).toEqual([]);
  });
});

/**
 * What an **apply** closes, which is decided by the pair and not by the meaning
 * hash alone (ADR-010 §4.2, SUP-1412).
 *
 * The `classes` slot of the officer's sentence compiles into `entities.json`
 * rather than into the policies, so an apply that only narrows the catalogue
 * moves the entity store and leaves the meaning hash exactly where it was. Keyed
 * on the meaning hash the closure saw equal hashes on both sides and closed
 * nothing — and the preview screen, reading the same code, told the officer that
 * nothing closes.
 */
describe('what an applied boundary closes', () => {
  const EXCHANGE = 'c'.repeat(64);
  const NARROWED_CLASSES = '9'.repeat(64);

  it('closes an agreement whose entity set the apply moved, with the meaning hash unchanged', () => {
    const store = new AdmittedExchangeStore();
    admit(store, { callerHost: PHARMA, exchangeHash: EXCHANGE });

    const closed = store.closeOtherThan({ policyHash: POLICY_HASH, entitiesHash: NARROWED_CLASSES });

    expect(closed.map((entry) => entry.exchangeHash)).toEqual([EXCHANGE]);
    expect(store.live()).toEqual([]);
  });

  it('counts the same one on the dry run the preview screen reads, and closes nothing', () => {
    const store = new AdmittedExchangeStore();
    admit(store, { callerHost: PHARMA, exchangeHash: EXCHANGE });

    expect(
      store.closeOtherThan({ policyHash: POLICY_HASH, entitiesHash: NARROWED_CLASSES }, { dryRun: true }),
    ).toHaveLength(1);
    expect(store.live()).toHaveLength(1);
  });

  it('closes an agreement whose policies the apply moved, with the entity set unchanged', () => {
    const store = new AdmittedExchangeStore();
    admit(store, { callerHost: PHARMA, exchangeHash: EXCHANGE });

    expect(store.closeOtherThan({ policyHash: '7'.repeat(64), entitiesHash: ENTITIES_HASH })).toHaveLength(1);
  });

  it('leaves standing an agreement reached under the very pair now in force', () => {
    // An apply that changed neither file is not a thing the console can produce,
    // but a summary edit moves the meaning hash and nothing else — so "the pair
    // in force closes nothing" is what keeps a closure from being a function of
    // the generation counter.
    const store = new AdmittedExchangeStore();
    admit(store, { callerHost: PHARMA, exchangeHash: EXCHANGE });

    expect(store.closeOtherThan({ policyHash: POLICY_HASH, entitiesHash: ENTITIES_HASH })).toEqual([]);
    expect(store.live()).toHaveLength(1);
  });

  it('compares the two framings a hash is written in, not their spellings', () => {
    const store = new AdmittedExchangeStore();
    admit(store, { callerHost: PHARMA, exchangeHash: EXCHANGE });

    expect(
      store.closeOtherThan({
        policyHash: `sha256/${Buffer.from(POLICY_HASH, 'hex').toString('base64url')}`,
        entitiesHash: `sha256/${Buffer.from(ENTITIES_HASH, 'hex').toString('base64url')}`,
      }),
    ).toEqual([]);
  });

  it('does not close an agreement that has already expired, because there is nothing to close', () => {
    const store = new AdmittedExchangeStore().withTtl(1);
    admit(store, { callerHost: PHARMA, exchangeHash: EXCHANGE });

    expect(
      store.closeOtherThan({ policyHash: POLICY_HASH, entitiesHash: NARROWED_CLASSES }, { now: Date.now() + 1_000 }),
    ).toEqual([]);
  });
});
