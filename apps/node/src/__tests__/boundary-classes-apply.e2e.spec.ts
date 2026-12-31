import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hexDigest } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type { BoundaryApplied, BoundaryPreviewed, CohortResult, ConsoleBoundary } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SESSION_HEADER } from '../egress/session-header.js';
import type { A2aAcknowledgement } from '../internal/internal.controller.js';
import { dataEnvelope } from '../psi/psi-round.js';
import { type FakeIdentityProvider, startIdentityProvider } from '../testing/identity-provider.js';
import { CLINIC_PROPOSAL, Cohort, type Peer } from '../testing/index.js';

/**
 * An apply that narrows only the attribute classes, and the agreement that was
 * admitted under the catalogue it narrowed (ADR-010 §4.2, SUP-1412).
 *
 * The `classes` slot is the one part of the officer's sentence that compiles into
 * `entities.json` rather than into the policies, so this apply moves the entity
 * store and leaves the **meaning hash exactly where it was** — which
 * `verify-entities-of-the-decision.e2e` asserts for its own reason and which this
 * suite turns into the question §4.2 actually asks: does the apply close what was
 * agreed under the boundary it replaced?
 *
 * Keyed on the meaning hash it did not. `closeOtherThan` saw the same hash on
 * both sides and closed nothing, the preview screen told the officer that nothing
 * closes, and the exchange admitted under three classes stayed in force after a
 * class left the catalogue — so a later message on that session was held to an
 * agreement the boundary in force would refuse today. The hashes agreed and the
 * meaning did not.
 *
 * Everything here is the real path: the Clinic's handshake, Laboratory A's own
 * Cedar decision, the console's compiler, cedar-wasm's strict validation, the
 * organization signing key, the sealed state, the engine swap, and the gate
 * relaying A2A traffic on the session the handshake opened. Only the identity
 * provider's login page is a stand-in.
 */
describe('an apply that narrows only the attribute classes', () => {
  let cohort: Cohort;
  let clinic: Peer;
  let lab: Peer;
  let idp: FakeIdentityProvider;
  /** The exchange Laboratory A admitted under the three-class catalogue. */
  let exchangeHash: string;
  /** The gate session the Clinic's criteria travel on. */
  let sessionId: string;
  let generation0Hash: string;
  let classesInForce: readonly string[];
  let entitiesBefore: string;
  let preview: BoundaryPreviewed;
  let applied: BoundaryApplied;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Laboratory A identity' });
    cohort = await Cohort.start(['clinic', 'lab-a'], {
      identityProviders: { 'lab-a': idp.pack },
      oidcClientSecrets: { 'lab-a': 'the-dashboards-secret' },
      stateDirectories: { 'lab-a': mkdtempSync(join(tmpdir(), 'cohort-state-lab-a-')) },
      stateKeys: { 'lab-a': randomBytes(32).toString('base64') },
    });
    clinic = cohort.peer('clinic');
    lab = cohort.peer('lab-a');
    generation0Hash = lab.boundary.policyHash;
    entitiesBefore = lab.boundary.engine.entityStore.hash;
  }, 180_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  const officer = (): Promise<string> => idp.token({ roles: ['officer'], preferredUsername: 'a.officer' });

  const post = async (path: string, body: unknown): Promise<Response> =>
    await fetch(`${lab.nodeOrigin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await officer()}` },
      body: JSON.stringify(body),
    });

  const boundaryPage = async (): Promise<ConsoleBoundary> =>
    (await (
      await fetch(`${lab.nodeOrigin}/internal/console/boundary`, {
        headers: { accept: 'application/json', authorization: `Bearer ${await officer()}` },
      })
    ).json()) as ConsoleBoundary;

  /**
   * The officer's sentence with the first attribute class taken out of the
   * catalogue, and the summaries in force.
   *
   * Pre-filled summaries because they sit inside the hashed AST: a change that
   * dropped them would be a change to the policies, and then the meaning hash
   * would move and this suite would be asserting nothing.
   */
  const narrowed = async (): Promise<{ slots: unknown[]; summaries: Record<string, string> }> => {
    const page = await boundaryPage();
    const classes = page.slots.find((slot) => slot.id === 'classes')?.value.split(', ') ?? [];
    expect(classes.length).toBeGreaterThan(1);
    return {
      slots: page.slots.map((slot) => (slot.id === 'classes' ? { ...slot, value: classes.slice(1).join(', ') } : slot)),
      summaries: Object.fromEntries(
        page.source
          .flatMap((file) => [...file.text.matchAll(/@id\("([^"]+)"\)\s*\n@summary\("((?:[^"\\]|\\.)*)"\)/g)])
          .map((match) => [match[1] as string, (match[2] as string).replace(/\\(["\\])/g, '$1')]),
      ),
    };
  };

  /**
   * A message on the session the handshake opened, through the gate.
   *
   * A `CohortResult`, because every inbound message is bound to the agreement
   * **before** anything else is read (SUP-1409) and this is the one whose next
   * step is a statement about this node rather than a run: Laboratory A holds no
   * study brief, so a result it did not ask for is refused with the role. That
   * makes the two answers this suite reads apart cleanly —
   * `not-accepted-by-this-role` is past the door and `not-admitted` is the door.
   */
  const sendMessage = async (): Promise<A2aAcknowledgement> => {
    const result: CohortResult = {
      messageType: 'CohortResult',
      exchangeHash,
      cohortHandle: exchangeHash.slice(0, 32),
      cohortSize: { kind: 'range', low: 40, high: 60, width: 20 },
      dropoutFactor: [],
      provenance: { policyHash: hexDigest(generation0Hash), receiptSpanIds: ['a'.repeat(16)] },
    };
    const response = await fetch(`${lab.gateOrigin}/a2a`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [SESSION_HEADER]: sessionId },
      body: JSON.stringify(dataEnvelope(`result-${exchangeHash}`, result)),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as A2aAcknowledgement;
  };

  describe('before the officer changes anything', () => {
    it('admits an exchange under the catalogue the pack declares, and remembers both hashes', async () => {
      const decision = await clinic.handshake.initiate({
        peerOrganization: 'lab-a',
        datasetId: 'clinic-records',
        proposal: CLINIC_PROPOSAL,
      });

      expect(decision.outcome, decision.reason).toBe('ADMITTED');
      exchangeHash = hexDigest(decision.exchangeHash);
      sessionId = decision.sessionId ?? '';
      classesInForce = lab.boundary.attributeClasses;
      expect(classesInForce.length).toBeGreaterThan(1);

      const agreement = lab.admittedExchanges.live().find((entry) => entry.exchangeHash === exchangeHash);
      // The pair the evaluation named, both halves, because an apply that moves
      // either one is an apply this agreement was not reached under.
      expect(agreement?.policyHash).toBe(hexDigest(generation0Hash));
      expect(agreement?.entitiesHash).toBe(hexDigest(entitiesBefore));
    }, 60_000);

    it('lets a message on that session past the binding, which is the agreement doing its work', async () => {
      const acknowledgement = await sendMessage();

      /* `not-accepted-by-this-role` and not `not-admitted`: the message matched
         the agreement and was then answered with a fact about this node. The
         refusals are ordered, and this is the one past the door. */
      expect(acknowledgement).toMatchObject({ accepted: false, reason: 'not-accepted-by-this-role' });
      // Bound to this gate session on its first message, so a closure reports one
      // run stopped half-way and not an agreement nobody was driving.
      expect(lab.admittedExchanges.live().find((entry) => entry.exchangeHash === exchangeHash)?.sessionId).toBe(
        sessionId,
      );
    });
  });

  describe('the review screen', () => {
    it('compiles a sentence whose meaning hash has not moved, because only the catalogue did', async () => {
      const response = await post('/internal/console/boundary/preview', {
        ...(await narrowed()),
        // The generation this screen is drawn on, which is what the
        // compare-and-swap compares — and not the meaning hash, which this very
        // apply leaves where it is (SUP-1414).
        baseGeneration: 0,
      });

      expect(response.status).toBe(200);
      preview = (await response.json()) as BoundaryPreviewed;
      expect(preview.diff).toEqual([
        { id: 'classes', from: classesInForce.join(', '), to: classesInForce.slice(1).join(', ') },
      ]);
      // The defect in one line: which attribute classes exist is a fact about the
      // dataset entity rather than a rule, so the set this officer is about to
      // apply *means* what the set in force means.
      expect(preview.policyHash).toBe(generation0Hash);
    });

    it('tells the officer that one agreement closes and one run stops half-way', () => {
      // Read off the very store the apply will empty. Keyed on the meaning hash
      // this was 0 — the officer was told nothing closes while the boundary they
      // were about to put in force would have refused the exchange in flight.
      expect(preview.wouldClose).toEqual({ agreements: 1, sessions: 1 });
    });
  });

  describe('the apply', () => {
    it('closes the agreement admitted under the catalogue it narrowed', async () => {
      const response = await post('/internal/console/boundary/apply', {
        ...(await narrowed()),
        baseGeneration: 0,
        reason: 'the ethics board took a class out of the catalogue',
      });

      expect(response.status).toBe(200);
      applied = (await response.json()) as BoundaryApplied;
      expect(applied.generation).toBe(1);
      // The number the screen showed, from the code that did the closing.
      expect(applied.closed).toEqual(preview.wouldClose);
      expect(lab.admittedExchanges.live().map((entry) => entry.exchangeHash)).not.toContain(exchangeHash);
    }, 60_000);

    it('really is the apply this issue is about: the entity store moved and the meaning hash did not', () => {
      expect(lab.boundary.engine.entityStore.hash).not.toBe(entitiesBefore);
      expect(lab.boundary.attributeClasses).toEqual(classesInForce.slice(1));
      expect(lab.boundary.policyHash).toBe(generation0Hash);
      expect(applied.policyHash).toBe(generation0Hash);
    });

    it('names both halves of the boundary on the session.closed a reader of the rail sees', () => {
      const closed = lab.receipts.named(SPAN.sessionClosed).at(-1);

      expect(closed?.attributes.reason).toBe('boundary.changed');
      expect(closed?.attributes['exchange.hash']).toBe(exchangeHash);
      expect(closed?.attributes['change.generation']).toBe(applied.generation);
      // Both, because the policy half of this receipt is one hash written twice:
      // a reader given only that would have no fact on the record for why the
      // agreement stopped existing.
      expect(closed?.attributes['policy.previous_hash']).toBe(closed?.attributes['policy.hash']);
      expect(closed?.attributes['entities.previous_hash']).toBe(entitiesBefore);
      expect(closed?.attributes['entities.hash']).toBe(lab.boundary.engine.entityStore.hash);
    });
  });

  describe('the next message on the session the gate still holds', () => {
    it('is refused: this node holds no agreement matching it, and the peer re-handshakes', async () => {
      // The gate's session outlives the agreement by design (§4a item 5), so this
      // is the message a real run sends a moment later — and before this change it
      // was answered out of an agreement reached under a catalogue the officer had
      // taken a class out of.
      expect(await sendMessage()).toMatchObject({ accepted: false, reason: 'not-admitted' });
    });

    it('admits again at the next handshake, under the catalogue now in force', async () => {
      const decision = await clinic.handshake.initiate({
        peerOrganization: 'lab-a',
        datasetId: 'clinic-records',
        proposal: { ...CLINIC_PROPOSAL, attributeClasses: [...lab.boundary.attributeClasses] },
      });

      expect(decision.outcome, decision.reason).toBe('ADMITTED');
      const agreement = lab.admittedExchanges
        .live()
        .find((entry) => entry.exchangeHash === hexDigest(decision.exchangeHash));
      expect(agreement?.entitiesHash).toBe(hexDigest(lab.boundary.engine.entityStore.hash));
      expect(agreement?.proposal.attributeClasses).toEqual(lab.boundary.attributeClasses);
    }, 60_000);
  });
});
