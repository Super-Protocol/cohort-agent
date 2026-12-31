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

function admit(
  store: AdmittedExchangeStore,
  args: { callerHost: string; exchangeHash: string; evidenceDigest?: string },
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
    policyHash: POLICY_HASH,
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
