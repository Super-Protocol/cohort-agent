import type {
  BoundaryProposal,
  ConsoleBoundary,
  ConsolePeers,
  ConsoleSessionTemplate,
  NodeSessionState,
  SessionList,
  SessionReceiptStream,
} from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PHARMA_BRIEF } from '../agent/__tests__/local-records.js';
import { ADMITTED_EXCHANGE_TTL_MS } from '../handshake/admitted-exchange.store.js';
import { CLINIC_PROPOSAL, Cohort } from '../testing/index.js';

/**
 * The surface the product frontend reads and writes (SUP-1313).
 *
 * One suite over a real pair of containers, because what is under test is not the
 * shape of a document — the schemas in `@cohort-agent/schemas` are what hold that
 * — but three claims that only hold end to end:
 *
 * 1. **The stream is the receipts.** Every entry comes from a span this node
 *    wrote, with the span name verbatim and no sentence anywhere in it.
 * 2. **A console write changes no boundary.** The two proposal endpoints record
 *    what was asked for and the boundary served afterwards is the one the officer
 *    signed, byte for byte.
 * 3. **None of it is on the network.** `/internal/*` is reachable inside the Pod
 *    and from nowhere else, which the chart's Ingress states and this asserts
 *    against the gate that is actually serving.
 */
describe('the console and the receipt stream a product frontend reads', () => {
  let cohort: Cohort;

  beforeAll(async () => {
    cohort = await Cohort.start(['pharma', 'clinic', 'lab-c'], { studyBriefs: { pharma: PHARMA_BRIEF } });
  }, 120_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  const get = async <T>(organization: string, path: string): Promise<T> => {
    const response = await fetch(`${cohort.peer(organization).nodeOrigin}${path}`);
    expect(response.status, `${organization} ${path}`).toBe(200);
    return (await response.json()) as T;
  };

  const post = (organization: string, path: string, body: unknown) =>
    fetch(`${cohort.peer(organization).nodeOrigin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  describe('the session receipt stream', () => {
    it('carries every receipt the node wrote, in a stable order, and no sentence', async () => {
      const stream = await get<SessionReceiptStream>('clinic', '/internal/session/receipts');

      expect(stream.version).toBe('1');
      expect(stream.sessionId).toBe('s-clinic');
      // Every node writes `policy.loaded` before it serves anything: the boundary
      // is loaded, checked and recorded at start-up.
      expect(stream.receipts.map((receipt) => receipt.name)).toContain('policy.loaded');
      // The one thing the wire must not carry. The glossary is the frontend's.
      for (const receipt of stream.receipts) {
        expect(Object.keys(receipt).sort()).toEqual(expect.arrayContaining(['at', 'name', 'spanId']));
        expect(receipt).not.toHaveProperty('text');
        expect(receipt).not.toHaveProperty('state');
        expect(Date.parse(receipt.at)).not.toBeNaN();
      }

      const again = await get<SessionReceiptStream>('clinic', '/internal/session/receipts');
      expect(again.receipts.map((receipt) => receipt.spanId)).toEqual(stream.receipts.map((receipt) => receipt.spanId));
    });

    it('names the peer as the signed pack names it, and the outcome the handshake reached', async () => {
      const decision = await cohort.peer('clinic').handshake.initiate({
        peerOrganization: 'lab-c',
        datasetId: 'clinic-records',
        proposal: { ...CLINIC_PROPOSAL },
      });
      // Lab C attests to a digest nobody approved, so this is BLOCKED — and a
      // blocked peer is exactly the case where a hostname must not become content.
      expect(decision.outcome).toBe('BLOCKED');

      const stream = await get<SessionReceiptStream>('clinic', '/internal/session/receipts');
      const outcome = stream.receipts.filter((receipt) => receipt.name === 'handshake.outcome').at(-1);

      expect(outcome).toMatchObject({ outcome: 'BLOCKED', peer: 'Lab C' });
      /* Where it stopped, served beside the outcome (SUP-1363). `BLOCKED` alone
         cannot tell a peer whose evidence could not be read from one running a
         version nobody approved, and a reader of the Receipts screen has nothing
         else to tell them apart by. The assertion is the stage and not its
         spelling: the node's own outcome prefixes it and the peer verifier's
         refusal does not, and both are receipts this node wrote. */
      expect(outcome?.stage).toMatch(/^(attestation\.)?digest$/);
      // The attestation spans of the same handshake name the peer too, and carry
      // no boundary outcome: VERIFIED is a verdict about a proof, not a decision.
      const proof = stream.receipts.find((receipt) => receipt.name === 'handshake.peer.digest');
      expect(proof?.peer).toBe('Lab C');
      expect(proof?.outcome).toBeUndefined();
    });
  });

  /**
   * The Session Room draws the laboratories a session is about to involve before
   * it has contacted any of them, and this is where it reads them (SUP-1352).
   *
   * Both halves come from documents this organization's officer signed — the
   * pack's peer list and the entity set the policy set manifest hashes — so the
   * node can serve them at start-up, with nothing verified about anybody yet.
   */
  describe('the approved peers on the session document', () => {
    it('names every peer the officer approved, with the role its own entity set gives it', async () => {
      const document = await get<NodeSessionState>('clinic', '/internal/session');

      expect(document.approvedPeers.map((peer) => [peer.organization, peer.role])).toEqual([
        ['pharma', 'sponsor'],
        ['lab-a', 'laboratory'],
        ['lab-b', 'laboratory'],
        ['lab-c', 'laboratory'],
      ]);
      // Lab A and Lab B are not even running in this suite: who may be asked is
      // the pack's answer, not a reachability check.
      expect(document.approvedPeers.map((peer) => peer.hostname)).toContain('lab-a.conf-apps.superprotocol.dev');
    });

    it('states nothing about a peer that a verification would have to establish', async () => {
      const document = await get<NodeSessionState>('clinic', '/internal/session');

      for (const peer of document.approvedPeers) {
        expect(Object.keys(peer).sort()).toEqual(['cloudBuild', 'displayName', 'hostname', 'organization', 'role']);
      }
    });
  });

  describe('the boundary page', () => {
    it('serves the sentence, the Cedar beside it and the set the board reports', async () => {
      const page = await get<ConsoleBoundary>('clinic', '/internal/console/boundary');

      expect(page.policy.approvedBy).toMatch(/\S/);
      expect(page.slots).toEqual([
        { id: 'aggregate', value: 'aggregate', effect: 'permit', source: 'clinic-aggregates' },
        { id: 'range', value: 'range', effect: 'permit', source: 'clinic-aggregates' },
        {
          id: 'classes',
          value: 'age.band, biomarker.x.presence, dx.c50',
          effect: 'permit',
          source: 'clinic-aggregates',
        },
        { id: 'minimum', value: '10', effect: 'permit', source: 'clinic-aggregates' },
        { id: 'raw', value: 'rawRecords', effect: 'forbid', source: 'clinic-no-raw-records' },
        { id: 'free-text', value: 'freeText', effect: 'forbid', source: 'clinic-no-free-text' },
      ]);
      // The officer's own text, comments included: the sentence above it is read
      // off the AST, and a reviewer reads the file.
      expect(page.source.map((file) => file.file)).toEqual(['boundary.cedar']);
      expect(page.source.at(0)?.text).toContain('@id("clinic-aggregates")');

      // One reading of "which set is loaded", for the console and for the board.
      const session = await get<{ policy?: { hash: string } }>('clinic', '/internal/session');
      expect(page.policy.hash).toBe(session.policy?.hash);
    });

    it('records a proposed change and applies it to nothing', async () => {
      const before = await get<ConsoleBoundary>('clinic', '/internal/console/boundary');

      const response = await post('clinic', '/internal/console/boundary/proposals', {
        requestedBy: 'privacy.officer@clinic.example',
        note: 'the ethics board asked for a higher floor',
        minimum: 25,
      });
      expect(response.status).toBe(202);
      const proposal = (await response.json()) as BoundaryProposal;
      expect(proposal).toMatchObject({
        applied: false,
        basePolicyHash: before.policy.hash,
        change: { minimum: 25 },
        requestedBy: 'privacy.officer@clinic.example',
      });
      // The officer whose signature would turn it into a boundary, named on it.
      expect(proposal.signatureRequiredBy).toBe(before.policy.signerKid);

      const after = await get<ConsoleBoundary>('clinic', '/internal/console/boundary');
      expect(after.policy).toEqual(before.policy);
      expect(after.slots).toEqual(before.slots);
      expect(after.source).toEqual(before.source);
      expect(after.proposals[0]).toEqual(proposal);
    });

    it('refuses a class this organization’s signed entity set does not declare', async () => {
      const response = await post('clinic', '/internal/console/boundary/proposals', {
        requestedBy: 'someone',
        attributeClasses: ['patient.name'],
      });

      expect(response.status).toBe(400);
      expect(JSON.stringify(await response.json())).toContain('patient.name');
    });

    it('refuses a proposal that asks for no change at all', async () => {
      const response = await post('clinic', '/internal/console/boundary/proposals', { requestedBy: 'someone' });

      expect(response.status).toBe(400);
      expect(JSON.stringify(await response.json())).toContain('minimum');
    });
  });

  describe('the peers page', () => {
    it('lists the pack’s peers with the versions the officer approved for them', async () => {
      const page = await get<ConsolePeers>('clinic', '/internal/console/peers');

      const labC = page.peers.find((peer) => peer.organization === 'lab-c');
      expect(labC).toMatchObject({ displayName: 'Lab C', hostname: 'lab-c.conf-apps.superprotocol.dev' });
      expect(labC?.approvedDigests.length).toBeGreaterThan(0);
      // The digest it was observed running is not one of them, which is the fact
      // that produced the BLOCKED above — and it is named here before any session.
      expect(labC?.approvedDigests).not.toContain(labC?.observedDigest);
      expect(labC?.outcome).toBe('BLOCKED');
    });

    it('records a proposed approval and applies it to nothing', async () => {
      const before = await get<ConsolePeers>('clinic', '/internal/console/peers');
      const digest = 'a'.repeat(64);

      const response = await post('clinic', '/internal/console/peers/proposals', {
        requestedBy: 'privacy.officer@clinic.example',
        organization: 'lab-c',
        change: 'approve',
        cloudBuild: before.peers.find((peer) => peer.organization === 'lab-c')?.cloudBuild,
        digest,
      });
      expect(response.status).toBe(202);
      await expect(response.json()).resolves.toMatchObject({ applied: false, organization: 'lab-c', digest });

      const after = await get<ConsolePeers>('clinic', '/internal/console/peers');
      expect(after.peers.find((peer) => peer.organization === 'lab-c')?.approvedDigests).toEqual(
        before.peers.find((peer) => peer.organization === 'lab-c')?.approvedDigests,
      );
    });

    it('refuses a proposal about an organization the pack does not approve', async () => {
      const response = await post('clinic', '/internal/console/peers/proposals', {
        requestedBy: 'someone',
        organization: 'lab-z',
        change: 'approve',
        cloudBuild: 'api-6d36444',
        digest: 'b'.repeat(64),
      });

      expect(response.status).toBe(400);
      expect(JSON.stringify(await response.json())).toContain('lab-z');
    });
  });

  describe('the sessions page', () => {
    it('reports one row, with what the session produced apart from how its handshakes went', async () => {
      const list = await get<SessionList>('clinic', '/internal/console/sessions');

      expect(list.sessions).toHaveLength(1);
      const session = list.sessions.at(0);
      expect(session?.id).toBe('s-clinic');
      // The Clinic and the one laboratory it contacted, in pack order; not every
      // organization the pack approves.
      expect(session?.participants).toEqual(['Clinic', 'Lab C']);
      expect(session?.outcomes).toEqual({ admitted: 0, declined: 0, blocked: 1 });
      // Nothing crossed, so the session has produced no answer — which is a state
      // and not a failure — and the window has no end yet. How long it has been
      // running is `observedAt - startedAt`, which the reader already has.
      expect(session?.end).toBe('none');
      expect(session).not.toHaveProperty('endedAt');
      expect(Date.parse(session?.startedAt ?? '')).not.toBeNaN();
    });

    /**
     * What a start may be built out of, on a deployment with no provider at all
     * (SUP-1420).
     *
     * The catalogues are the signed pack's and the set in force's, so they are
     * there whether or not this deployment has a door — and the brief's own
     * parameters are there on the node whose brief asks the question and absent on
     * the one that carries none, which is the difference a form has to draw.
     */
    it('serves the catalogues a start is checked against, and the brief’s own question with them', async () => {
      const template = await get<ConsoleSessionTemplate>('pharma', '/internal/console/sessions/template');

      expect(template.version).toBe('1');
      expect(template.parameters?.peerOrganizations).toEqual(['clinic']);
      expect(template.attributeClasses).toEqual(['age.band', 'biomarker.x.presence', 'dx.c50']);
      expect(template.outputKinds).toEqual(['aggregate', 'range', 'psi-cardinality']);
      expect(template.peers.map((peer) => peer.displayName)).toEqual(['Clinic', 'Lab A', 'Lab B', 'Lab C']);
      expect(template.minSampleSize).toBe(10);
      expect(template.passportScope).toEqual({ kMin: 10, kMax: 20 });
    });

    it('carries no question on a node that asks nothing, and the catalogues still', async () => {
      const template = await get<ConsoleSessionTemplate>('clinic', '/internal/console/sessions/template');

      // A laboratory or a clinic answers a start with `no-study-brief`, so a form
      // on it would be a form with nothing to ask — and an absent field says so,
      // rather than an empty one that reads as a question with no parts.
      expect(template.parameters).toBeUndefined();
      expect(template.minSampleSize).toBeUndefined();
      expect(template.attributeClasses.length).toBeGreaterThan(0);
    });

    it('answers a start on a node that asks nothing with the reason, not an error', async () => {
      const response = await post('clinic', '/internal/console/sessions', { requestedBy: 'operator' });

      expect(response.status).toBe(202);
      await expect(response.json()).resolves.toMatchObject({ accepted: false, reason: 'no-study-brief' });
    });

    it('starts the opening act on the node whose signed brief asks the question', async () => {
      const response = await post('pharma', '/internal/console/sessions', { requestedBy: 'operator' });

      expect(response.status).toBe(202);
      await expect(response.json()).resolves.toMatchObject({ accepted: true, asking: ['Clinic'] });
      // The act runs off the request; the suite waits for it so the node is not
      // torn down mid-handshake. The driver holds the promise, as it holds the
      // bootstrap act's — a console that kept one of its own would be a session
      // abandoned mid-handshake when the Pod goes down.
      await cohort.peer('pharma').driver.opening;
    });

    it('refuses a body that is not a start request, naming the field', async () => {
      const response = await post('pharma', '/internal/console/sessions', { by: 'operator' });

      expect(response.status).toBe(400);
      /* The key it does not recognise, and not a missing `requestedBy`: since
         SUP-1420 the console sends no name at all, so an absent one is a start
         with the brief's own parameters and the only thing wrong with this body is
         the field nobody declared. */
      expect(JSON.stringify(await response.json())).toContain('by');
    });

    it('starts with the brief’s own parameters when the body names nobody', async () => {
      // What the operator console sends: who started a session is the token's
      // subject, as an opaque hash, and never a name a body carried (§2.3).
      const response = await post('pharma', '/internal/console/sessions', {});

      expect(response.status).toBe(202);
      await expect(response.json()).resolves.toMatchObject({ accepted: true, asking: ['Clinic'] });
      await cohort.peer('pharma').driver.opening;
    });
  });

  /**
   * Read after the session, which is when a console is read.
   *
   * It comes last because the state it is about is the one the opening act above left: Pharma
   * handshook this Clinic through the product's own start endpoint, and the Clinic admitted it.
   */
  describe('the peers page, once the exchange is over', () => {
    /**
     * "Its last request" is a fact about an exchange that happened, and a person opens the console
     * long after one. It used to be read from the live agreement store, which expires an entry with
     * the gate's session lifetime — so the column was populated for fifteen minutes after an
     * exchange and empty for the rest of the deployment's life, which is when the camera and every
     * other reader see it (SUP-1347).
     */
    it('keeps a peer’s last request after the agreement the gate forwards on has expired', async () => {
      const proposed = cohort.peer('pharma').pharmaAgent.proposal();

      const page = await get<ConsolePeers>('clinic', '/internal/console/peers');
      const pharma = page.peers.find((peer) => peer.organization === 'pharma');
      expect(pharma?.outcome).toBe('ADMITTED');
      expect(pharma?.lastRequest).toEqual(proposed);

      const store = cohort.peer('clinic').admittedExchanges;
      try {
        // What the gate may still forward traffic on, gone — the state the deployment is in for
        // all but the first fifteen minutes of its life.
        expect(store.withTtl(0).live()).toEqual([]);

        const after = await get<ConsolePeers>('clinic', '/internal/console/peers');
        expect(after.peers.find((peer) => peer.organization === 'pharma')?.lastRequest).toEqual(proposed);
        // And still only about a peer that asked: the Clinic put its own proposal to Lab C, and a
        // request of this node's own is not a request of Lab C's.
        expect(after.peers.find((peer) => peer.organization === 'lab-c')).not.toHaveProperty('lastRequest');
      } finally {
        store.withTtl(ADMITTED_EXCHANGE_TTL_MS);
      }
    });
  });

  it('is not reachable through the gate, which is the one thing on the network', async () => {
    for (const path of [
      '/internal/session',
      '/internal/session/receipts',
      '/internal/console/boundary',
      '/internal/console/peers',
      '/internal/console/sessions',
      // The two routes SUP-1379 added. The provider document is served without a
      // token on loopback, which is exactly why the gate has to answer 404 for it:
      // "no token needed inside the Pod" and "readable from the network" are a
      // long way apart (ADR-010 §1.3).
      '/internal/console/identity-provider',
      '/internal/console/whoami',
      // The settings surface SUP-1382 added. The endpoint, the bound dataset and
      // the provider this organization authorizes through are inside the
      // perimeter: what a peer may read of this node is its public status page
      // (ADR-010 §5).
      '/internal/console/settings',
      '/internal/console/data-sources',
      // The archive SUP-1404 added. It is every document this deployment holds in
      // one file — both chains, every signed set, and on request the access tokens
      // that authorized each change — so the gate answering 404 for it is the
      // difference between an officer's download and a public one (ADR-010 §3.7).
      '/internal/console/export',
      '/internal/console/import',
      // The root import SUP-1419 added. A root is what every future verification of
      // a cloud chains to, so a route that could add one from the network would be
      // the widest surface this Pod has (ADR-010 §4.4).
      '/internal/console/roots/import',
      // The rails sidecar's one address. Open to the sidecar only while the node is
      // waiting on a completion of its own, and on the network never (ADR-010 §8.1).
      '/internal/model/complete',
      // The applied trust section, which this Pod's own gate pulls over loopback
      // and which carries no token for the same reason `/internal/identity` does
      // not: it is the Pod's surface and the gate holds no human token. What keeps
      // it off the network is this 404 (ADR-010 §4.4).
      '/internal/trust/applied',
    ]) {
      const response = await fetch(`${cohort.peer('clinic').gateOrigin}${path}`);
      expect(response.status, path).toBe(404);
    }
  });

  /**
   * ADR-010's last consequence, asserted rather than assumed: a node whose pack
   * names no `trust.identityProvider` behaves exactly as it did before stage 2.
   *
   * It is what keeps the recording stand valid while the operator console is
   * built, and it is the whole reason the provider is optional in the pack schema.
   * Every assertion above this one is already a request with no token — the suite
   * never sends one — so this states the claim those make in passing: the guard is
   * in the Pod, and on this deployment it opens.
   */
  it('requires no token on a deployment whose pack names no identity provider', async () => {
    const response = await fetch(`${cohort.peer('clinic').nodeOrigin}/internal/console/identity-provider`);

    // The provider document is the one place that says which deployment this is,
    // and it says it with a status code rather than an empty document.
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ status: 'no-identity-provider' });
  });
});
