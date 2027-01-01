import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { APPLIED_TRUST_CACHE_MS, AppliedTrustReader } from '@cohort-agent/gate';
import { fingerprintOfRootPem, hexDigest, type IdentityDocument } from '@cohort-agent/peer-attestation';
import { buildPki } from '@cohort-agent/peer-attestation/testing';
import { SPAN } from '@cohort-agent/receipts';
import type {
  AppliedTrust,
  ConsolePeers,
  Ledger,
  PeerInspection,
  PeersApplied,
  PinnedRootDocument,
  RootImported,
} from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SessionRecorders } from '../receipts/session-recorders.service.js';
import { AppliedTrustService } from '../state/applied-trust.service.js';
import { type FakeIdentityProvider, startIdentityProvider } from '../testing/identity-provider.js';
import { CLINIC_PROPOSAL, Cohort, type Peer, policySetNaming, repoRoot } from '../testing/index.js';

/**
 * A real pinned-root document, read from the one copy this repository keeps.
 *
 * The root of cloud `cohort-rec-b` as `cohort-agent policy pin-root` wrote it:
 * 21,495 characters, because the TEE quote and Intel's PCK chain are inside the
 * certificate. The import block below runs on this rather than on a generated
 * root, since a root built here carries no quote and is a twentieth of the length
 * of anything the route is given — which is how the schema came to cap the
 * certificate under every real document with this suite green (SUP-1442). The
 * schema contract parses the same file; one copy, two bars it has to clear.
 */
const PINNED_ROOT = JSON.parse(
  readFileSync(join(repoRoot, 'packages/schemas/src/__tests__/fixtures/root-cohort-rec-b.json'), 'utf8'),
) as PinnedRootDocument;

/**
 * A version an officer approved on the console, and a version they revoked — end
 * to end (ADR-010 §4.4, SUP-1381).
 *
 * Two real pairs of containers with a real identity provider beside the Clinic.
 * Laboratory C is the storyboard's own patched deployment: its evidence is valid,
 * fresh and hardware-bound, and it attests to a digest the Clinic's officer never
 * approved — which is why the Clinic BLOCKS it at `attestation.digest` today and
 * why it is the right peer for this suite.
 *
 * What the suite is for is the one claim this stage rests on: **the version the
 * officer approved is the version the next handshake is decided by** — not a copy
 * of the list, not a description of it, but the signed trust generation the node
 * put in force and the gate pulled over loopback. And the other direction with
 * it: a revoke closes what was agreed under the approval it withdrew, and the
 * peer's next handshake meets the same stage with the opposite answer.
 *
 * Every step of the apply is the real one — the compare-and-swap, the
 * organization signing key, the AES-256-GCM envelopes on the state volume, the
 * receipt in the published ledger, the `TrustStore.replace` in both containers —
 * and the only stand-in is the provider's login page.
 */
describe('a version an officer approved on the console', () => {
  /** The sixth organization: named by the Clinic's officer, approved for nothing. */
  const LAB_E = 'lab-e.conf-apps.superprotocol.dev';
  let cohort: Cohort;
  let clinic: Peer;
  let labC: Peer;
  /** The organization that asks the Clinic, and therefore the one with an agreement to close. */
  let pharma: Peer;
  let idp: FakeIdentityProvider;
  /** What Laboratory C actually attests to: the patched version nobody approved. */
  let patched: string;
  let applied: PeersApplied;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Clinic identity' });
    cohort = await Cohort.start(['clinic', 'lab-c', 'pharma'], {
      /* The Clinic's officer has named Laboratory E's organization and has
         approved no version of it — which is the state an officer adds a peer
         from (SUP-1428). Every derived agent is a child of the organization entry
         of its trust domain, so an add of a host the signed store describes
         nowhere is refused: the committed set names the five of the storyboard and
         nothing else, and a suite that wants to exercise the add needs a set whose
         officer named the sixth. Re-signed with the committed demonstration key;
         the meaning hash does not move. */
      policySets: {
        clinic: await policySetNaming({
          organization: 'clinic',
          organizations: [{ id: 'lab-e', trustDomain: LAB_E }],
        }),
      },
      identityProviders: { clinic: idp.pack },
      oidcClientSecrets: { clinic: 'the-dashboards-secret' },
      stateDirectories: { clinic: mkdtempSync(join(tmpdir(), 'cohort-state-clinic-')) },
      stateKeys: { clinic: randomBytes(32).toString('base64') },
    });
    clinic = cohort.peer('clinic');
    labC = cohort.peer('lab-c');
    pharma = cohort.peer('pharma');
    patched = labC.fake.evidenceDigestHex;
  }, 180_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  const officer = (claims: Record<string, unknown> = {}): Promise<string> =>
    idp.token({ roles: ['officer'], preferredUsername: 'c.officer', ...claims });

  const get = async (path: string, token: string): Promise<Response> =>
    await fetch(`${clinic.nodeOrigin}${path}`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });

  const post = async (path: string, body: unknown, token: string): Promise<Response> =>
    await fetch(`${clinic.nodeOrigin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });

  const peersPage = async (): Promise<ConsolePeers> =>
    (await (await get('/internal/console/peers', await officer())).json()) as ConsolePeers;

  /**
   * The gate's next read, taken on the real clock.
   *
   * The reader reuses one read for a second by contract, and the suite is not
   * asking it to be faster than that — a fake future `now` would poison the very
   * cache window under test.
   */
  const afterTheCacheLapses = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, APPLIED_TRUST_CACHE_MS + 100));
    await clinic.gate.get(AppliedTrustReader).refresh();
  };

  const askLabC = () =>
    clinic.handshake.initiate({
      peerOrganization: 'lab-c',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });

  describe('before anything is applied', () => {
    it('is BLOCKED at the digest stage, because the version it runs is one nobody approved', async () => {
      const decision = await askLabC();

      expect(decision.outcome).toBe('BLOCKED');
      expect(decision.stage).toBe('attestation.digest');
      const digest = clinic.receipts.named(SPAN.handshakePeerDigest).at(-1);
      expect(digest?.attributes['peer.observed_digest']).toBe(patched);
      expect(digest?.attributes.decision).toBe('refused');
    });

    it('is trust generation 0, which is the section the officer signed in the pack', async () => {
      const page = await peersPage();

      expect(page.generation).toBe(0);
      expect(page.editable).toBe(true);
      expect(page.history?.map((entry) => entry.generation)).toEqual([0]);
      const entry = page.peers.find((peer) => peer.organization === 'lab-c');
      expect(entry?.source).toBe('pack');
      expect(entry?.approvedDigests).not.toContain(patched);
      expect(entry?.open).toEqual({ agreements: 0, sessions: 0 });
    });
  });

  describe('inspecting the host, which applies nothing', () => {
    it('reports the four checks, the version it observed and the document it served', async () => {
      const response = await post('/internal/console/peers/inspect', { hostname: labC.hostname }, await officer());
      expect(response.status).toBe(200);
      const inspection = (await response.json()) as PeerInspection;

      expect(inspection.hostname).toBe(labC.hostname);
      expect(inspection.approved).toBe(true);
      expect(inspection.observedDigest).toBe(patched);
      expect(inspection.hardwareBound).toBe(true);
      expect(inspection.checks).toEqual([
        { id: 'evidence', outcome: 'pass' },
        { id: 'chain', outcome: 'pass' },
        expect.objectContaining({ id: 'digest', outcome: 'fail', reason: 'digest.not-approved' }),
        // Never answered by a fetch: a Cedar decision happens between two enclaves
        // at a handshake, and a check that never ran is never green.
        { id: 'boundary', outcome: 'pending' },
      ]);
      // The document this host served on the channel whose leaf was pinned —
      // which is the whole reason an officer can tell which deployment they are
      // about to approve.
      const identity = inspection.identity as unknown as IdentityDocument;
      expect(identity.hostname).toBe(labC.hostname);
      expect(identity.evidenceDigest).toBe(patched);
    });

    it('applies nothing: the generation does not move and the peer is still BLOCKED', async () => {
      await post('/internal/console/peers/inspect', { hostname: labC.hostname }, await officer());

      expect((await peersPage()).generation).toBe(0);
      expect((await askLabC()).outcome).toBe('BLOCKED');
    });

    it('colours the one check that failed and leaves the ones that never ran neutral', async () => {
      // A host on a cloud this organization pins no root for: there is nothing to
      // check the evidence against, which is the `chain` check and not the
      // `evidence` one — and the two read very differently to an officer deciding
      // whether to import a root or to go back to the peer.
      const response = await post(
        '/internal/console/peers/inspect',
        { hostname: 'lab-d.conf-apps.superprotocol.dev', cloud: 'another-cloud', cloudBuild: 'api-6d36444' },
        await officer(),
      );
      expect(response.status).toBe(200);
      const inspection = (await response.json()) as PeerInspection;

      expect(inspection.approved).toBe(false);
      expect(inspection.checks).toEqual([
        { id: 'evidence', outcome: 'pending' },
        expect.objectContaining({ id: 'chain', outcome: 'fail', reason: 'pack.no-root-for-cloud' }),
        { id: 'digest', outcome: 'pending' },
        { id: 'boundary', outcome: 'pending' },
      ]);
      expect(inspection.observedDigest).toBeUndefined();
    });

    it('answers for a host that is no peer and names no cloud, rather than failing on it', async () => {
      // `{hostname}` alone is the body the appendix gives, and a host the trust in
      // force does not name has no cloud to read: the inspection says so on the
      // `chain` check and leaves the cloud out rather than serving `''` as one.
      const response = await post(
        '/internal/console/peers/inspect',
        { hostname: 'lab-e.conf-apps.superprotocol.dev' },
        await officer(),
      );

      expect(response.status).toBe(200);
      const inspection = (await response.json()) as PeerInspection;
      expect(inspection.approved).toBe(false);
      expect(inspection.cloud).toBeUndefined();
      expect(inspection.checks.find((entry) => entry.id === 'chain')).toMatchObject({
        outcome: 'fail',
        reason: 'pack.peer-not-in-pack',
      });
    });

    it('refuses an operator, because it opens a channel to a host the body names', async () => {
      const token = await idp.token({ roles: ['operator'], preferredUsername: 'c.operator' });
      const response = await post('/internal/console/peers/inspect', { hostname: labC.hostname }, token);

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ requiredRole: 'officer' });
    });
  });

  describe('applying the approval', () => {
    it('refuses a change against a generation that has moved, naming the one in force', async () => {
      const response = await post(
        '/internal/console/peers/apply',
        {
          baseGeneration: 7,
          approve: { hostname: labC.hostname, cloudBuild: 'api-6d36444', listingVersion: 'v0.2.0', digest: patched },
          reason: 'a stale screen',
        },
        await officer(),
      );

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ status: 'stale-trust', currentGeneration: 0 });
    });

    it('refuses a digest for a cloud build the peer does not run, naming the field', async () => {
      const response = await post(
        '/internal/console/peers/apply',
        {
          baseGeneration: 0,
          approve: { hostname: labC.hostname, cloudBuild: 'api-elsewhere', listingVersion: 'v0.2.0', digest: patched },
          reason: 'the wrong build',
        },
        await officer(),
      );

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'approve.cloudBuild' });
    });

    it('refuses a version for a host this organization does not approve at all', async () => {
      const response = await post(
        '/internal/console/peers/apply',
        {
          baseGeneration: 0,
          approve: {
            hostname: 'lab-d.conf-apps.superprotocol.dev',
            cloudBuild: 'api-6d36444',
            listingVersion: 'v0.2.0',
            digest: patched,
          },
          reason: 'a host nobody added',
        },
        await officer(),
      );

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'approve.hostname' });
    });

    it('refuses a change that names nothing, because an apply that changes nothing is not a change', async () => {
      const response = await post(
        '/internal/console/peers/apply',
        { baseGeneration: 0, reason: 'nothing at all' },
        await officer(),
      );

      expect(response.status).toBe(400);
    });

    it('refuses an officer whose authentication is older than the step-up allows', async () => {
      const stale = await idp.token({
        roles: ['officer'],
        preferredUsername: 'c.officer',
        authenticatedMinutesAgo: 60,
      });
      const response = await post(
        '/internal/console/peers/apply',
        {
          baseGeneration: 0,
          approve: { hostname: labC.hostname, cloudBuild: 'api-6d36444', listingVersion: 'v0.2.0', digest: patched },
          reason: 'a silent refresh is not an authentication',
        },
        stale,
      );

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ reason: 'stale-auth' });
    });

    it('signs the generation, records it, and answers with the chain it extended', async () => {
      const response = await post(
        '/internal/console/peers/apply',
        {
          baseGeneration: 0,
          approve: { hostname: labC.hostname, cloudBuild: 'api-6d36444', listingVersion: 'v0.2.0', digest: patched },
          reason: 'Laboratory C has published the patched build and its evidence was inspected',
        },
        await officer(),
      );

      expect(response.status).toBe(200);
      applied = (await response.json()) as PeersApplied;
      expect(applied.generation).toBe(1);
      expect(applied.trustHash).toMatch(/^sha256\/[A-Za-z0-9_-]{43}$/);
      expect(applied.previousHash).not.toBe(applied.trustHash);
      expect(applied.receiptSpanId).toMatch(/^[0-9a-f]{16}$/);
      // Nothing was agreed with this peer, so nothing closed.
      expect(applied.closed).toEqual({ agreements: 0, sessions: 0 });
    });

    it('is the version the next handshake is decided by', async () => {
      const decision = await askLabC();

      expect(decision.outcome).toBe('ADMITTED');
      const digest = clinic.receipts.named(SPAN.handshakePeerDigest).at(-1);
      expect(digest?.attributes['peer.observed_digest']).toBe(patched);
      expect(digest?.attributes.decision).toBe('approved');
      expect(digest?.attributes['peer.expected_digests']).toContain(patched);
    });

    it('publishes the change as a receipt, with the role and the opaque subject that authorized it', async () => {
      const receipt = clinic.node
        .get(AppliedTrustService)
        .records.find((signed) => signed.record.generation === 1)?.record;
      expect(receipt?.name).toBe(SPAN.peersApplied);
      expect(receipt?.approved?.digest).toBe(patched);
      expect(receipt?.actor?.role).toBe('officer');
      expect(receipt?.actor?.subjectHash).toMatch(/^sha256\/[A-Za-z0-9_-]{43}$/);
      expect(receipt?.actor?.issuer).toBe(idp.issuer);
      expect(receipt?.receiptSpanId).toBe(applied.receiptSpanId);
      /* This pack pins no deployment evidence for its identity provider, so the
         record names no digest for it — and `verify` prints "identity provider:
         not attested" beside this change. The absence is the assertion: the
         digest is written from what the node **observed** on the provider's own
         deployment before it read the key that verified this token (ADR-010 §6,
         SUP-1422), and a node that stamped the approved number without having
         looked would put one here (SUP-1422). */
      expect(receipt?.actor?.idpEvidenceDigest).toBeUndefined();
      // No name, no e-mail and no free text: the ledger is published.
      expect(JSON.stringify(receipt)).not.toContain('c.officer');
      expect(JSON.stringify(receipt)).not.toContain('Laboratory C has published');
    });

    it('shows it on the peers page as applied, by the person the private store knows', async () => {
      const page = await peersPage();

      expect(page.generation).toBe(1);
      const entry = page.peers.find((peer) => peer.organization === 'lab-c');
      expect(entry?.approvedDigests).toContain(patched);
      // Still a peer the **pack** carried: approving a version for it does not
      // change which document it came in on, which is what `source` is about.
      expect(entry?.source).toBe('pack');
      // The display name comes from this node's private store and from no receipt.
      expect(entry?.approvedBy).toBe('c.officer');
      expect(entry?.receiptSpanId).toBe(applied.receiptSpanId);
      expect(page.history?.[0]).toMatchObject({
        generation: 1,
        reason: 'Laboratory C has published the patched build and its evidence was inspected',
        appliedBy: 'c.officer',
      });
    });

    it('answers a retried request with what it did, rather than with a 409 about a change that happened', async () => {
      const token = await officer();
      const change = {
        baseGeneration: 1,
        approve: {
          hostname: labC.hostname,
          cloudBuild: 'api-6d36444',
          listingVersion: 'v0.3.0',
          digest: 'a'.repeat(64),
        },
        reason: 'a request whose answer was lost',
      };
      const first = (await (await post('/internal/console/peers/apply', change, token)).json()) as PeersApplied;
      // The same body with the same token, as a client whose first attempt timed
      // out after the generation landed sends it.
      const retry = await post('/internal/console/peers/apply', change, token);

      expect(retry.status).toBe(200);
      await expect(retry.json()).resolves.toMatchObject({ generation: first.generation });
      expect(clinic.node.get(AppliedTrustService).generation).toBe(first.generation);
    });

    it('serves the generation to its own gate, and to nothing on the network', async () => {
      const document = (await (await fetch(`${clinic.nodeOrigin}/internal/trust/applied`)).json()) as AppliedTrust;

      expect(document.generation).toBe(clinic.node.get(AppliedTrustService).generation);
      expect(document.trust.approvedDigests.some((entry) => entry.digest === patched)).toBe(true);
      expect(document.records.map((signed) => signed.record.generation)).toEqual([
        ...Array(document.generation + 1).keys(),
      ]);
      // The gate relays none of it — the 404 is asserted end to end in
      // `console-endpoints.e2e.spec.ts` — and what it does with it is pull it on
      // its own next hello, which is the direction the whole design turns on.
      await afterTheCacheLapses();
      expect(clinic.gate.get(AppliedTrustReader).generation).toBe(document.generation);
    });

    it('carries the applied chain on the console ledger, beside the boundary chain', async () => {
      const ledger = (await (await get('/internal/console/ledger', await officer())).json()) as Ledger;

      expect(ledger.trustGeneration).toBe(clinic.node.get(AppliedTrustService).generation);
      expect(ledger.trustRecords?.map((signed) => signed.record.generation)).toContain(1);
      // The boundary chain did not move: the two are separate chains over separate
      // documents, which is why they are two.
      expect(ledger.generation).toBe(0);
    });

    /**
     * A session opened **after** the apply (ADR-010 §4.4, SUP-1452).
     *
     * The defect QA found on the `0.2.4` re-test: the applied section and its
     * chain were written into the bootstrap bundle alone, so a session a hello or
     * the console opened afterwards carried only the officer pack's trust
     * section. Such a session is admitted or refused by the generation in force,
     * and `verify` over its bundle checked the exchange against the pack — which
     * reads a correct refusal as unexplained and a correct admission as a defect.
     *
     * So this opens a store the way a responder does, with no other traffic, and
     * reads what landed on the claim.
     */
    it('carries the generation in force into a session opened after it, and the chain with it', async () => {
      const applied = clinic.node.get(AppliedTrustService);
      const session = await clinic.node.get(SessionRecorders).open('s-after-the-apply');

      const generations = await readdir(join(session.bundle.bundleDir, 'trust'));

      expect(generations).toContain(`clinic.applied-trust-g${applied.generation}.json`);
      // Generation 0 is there too, because the session's digest decisions could
      // have been taken under either: the bundle is append-only and a deployment
      // that has applied once names two generations.
      expect(generations).toContain('clinic.applied-trust-g0.json');
      expect(generations).toContain('clinic.approved-digests.json');

      // The applied section is the one the node is actually deciding by, not a
      // copy of the pack's: the approval this suite made is in it.
      const document = JSON.parse(
        await readFile(
          join(session.bundle.bundleDir, 'trust', `clinic.applied-trust-g${applied.generation}.json`),
          'utf8',
        ),
      ) as { generation: number; trust: { approvedDigests: { digest: string }[] } };
      expect(document.generation).toBe(applied.generation);
      expect(document.trust.approvedDigests.map((entry) => entry.digest)).toContain(patched);

      // And the chain, which is what tells a reader a generation was in force at
      // all — without it a bundle the section was left out of is indistinguishable
      // from a bundle of a deployment that applied nothing.
      const chain = JSON.parse(
        await readFile(join(session.bundle.bundleDir, 'trust', 'clinic.provenance.json'), 'utf8'),
      ) as { records: { record: { generation: number } }[] };
      expect(chain.records.map((signed) => signed.record.generation)).toEqual([
        ...Array(applied.generation + 1).keys(),
      ]);
    });
  });

  describe('revoking a version', () => {
    /**
     * Pharma, not Laboratory C, and that is the storyboard rather than a
     * convenience: the Clinic is Pharma's responder and Laboratory C's requester,
     * so the only peer the Clinic has an **agreement** with is the one that asks
     * it. A revoke closes what was agreed, and there is nothing to close on the
     * side that does the asking — the requester's own run is stopped by its
     * egress gateway instead (ADR-010 §4.2).
     */
    const pharmaAsks = () =>
      pharma.handshake.initiate({
        peerOrganization: 'clinic',
        datasetId: 'clinic-records',
        proposal: { ...CLINIC_PROPOSAL },
      });

    let openSessionId: string;
    /** A second session of the same peer that this node holds **no** agreement for. */
    let agreementlessSessionId: string;
    let revoked: PeersApplied;
    let pharmaDigest: string;

    it('starts from an open agreement, admitted under the approval about to be withdrawn', async () => {
      pharmaDigest = pharma.fake.evidenceDigestHex;
      const decision = await pharmaAsks();

      expect(decision.outcome).toBe('ADMITTED');
      openSessionId = decision.sessionId ?? '';
      expect(clinic.admittedExchanges.live().map((entry) => entry.callerHost)).toContain(pharma.hostname);
      expect(clinic.sessions.find(openSessionId)).not.toBeNull();
      const page = await peersPage();
      expect(page.peers.find((peer) => peer.organization === 'pharma')?.open.agreements).toBe(1);
    });

    it('and from a second session of the same peer that no agreement is behind', async () => {
      /* The state a boundary change leaves (§4a item 7): the node drops its
         agreements and the gate's sessions deliberately stay, so a peer that
         re-handshakes afterwards holds one session with an agreement and one
         without. Reproduced here by taking the agreement away from under the
         first session, which is exactly what `closeOtherThan` does on an apply. */
      const second = await pharmaAsks();
      expect(second.outcome).toBe('ADMITTED');
      agreementlessSessionId = second.sessionId ?? '';
      expect(agreementlessSessionId).not.toBe(openSessionId);

      for (const agreement of clinic.admittedExchanges.live()) {
        if (agreement.callerHost === pharma.hostname) clinic.admittedExchanges.forget(agreement.exchangeHash);
      }
      // Both sessions are at the gate's door and neither has an agreement behind
      // it; the next handshake puts one back.
      expect(clinic.sessions.find(agreementlessSessionId)).not.toBeNull();
      const third = await pharmaAsks();
      expect(third.outcome).toBe('ADMITTED');
      openSessionId = third.sessionId ?? '';
      expect(clinic.admittedExchanges.live().filter((entry) => entry.callerHost === pharma.hostname)).toHaveLength(1);
      expect(clinic.sessions.find(agreementlessSessionId)).not.toBeNull();
    });

    it('refuses a version this organization does not approve, naming the field', async () => {
      const response = await post(
        '/internal/console/peers/apply',
        {
          baseGeneration: clinic.node.get(AppliedTrustService).generation,
          revoke: { hostname: pharma.hostname, digest: 'f'.repeat(64) },
          reason: 'a version nobody approved',
        },
        await officer(),
      );

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'revoke.digest' });
    });

    it('closes the agreement it was admitted under, and says how many runs stop', async () => {
      const response = await post(
        '/internal/console/peers/apply',
        {
          baseGeneration: clinic.node.get(AppliedTrustService).generation,
          revoke: { hostname: pharma.hostname },
          reason: 'the sponsor withdrew its build pending a review',
        },
        await officer(),
      );

      expect(response.status).toBe(200);
      revoked = (await response.json()) as PeersApplied;
      expect(revoked.closed.agreements).toBe(1);
      expect(clinic.admittedExchanges.live().map((entry) => entry.callerHost)).not.toContain(pharma.hostname);

      // One `session.closed` per agreement, naming the version it was admitted
      // under and why it stopped — which is what a reader of the rail came for.
      const closed = clinic.receipts.named(SPAN.sessionClosed).at(-1);
      expect(closed?.attributes.reason).toBe('approval.revoked');
      expect(closed?.attributes['peer.hostname']).toBe(pharma.hostname);
      expect(closed?.attributes['peer.evidence_digest']).toBe(pharmaDigest);
      expect(closed?.attributes['change.generation']).toBe(revoked.generation);
    });

    it('names the closed sessions in the document its gate pulls, and the gate drops every one', async () => {
      const document = (await (await fetch(`${clinic.nodeOrigin}/internal/trust/applied`)).json()) as AppliedTrust;
      const mine = document.closed.filter((entry) => entry.hostname === pharma.hostname);
      expect(mine.every((entry) => entry.reason === 'approval.revoked')).toBe(true);
      // The agreement that was closed, **and** the peer as a whole: the second is
      // what reaches a session this node held no agreement for.
      expect(mine.some((entry) => entry.exchangeHash !== undefined)).toBe(true);
      expect(mine.some((entry) => entry.exchangeHash === undefined)).toBe(true);

      // What the gate does on its next read, a second later on a deployment.
      await afterTheCacheLapses();

      expect(clinic.sessions.find(openSessionId)).toBeNull();
      // The one no agreement was behind goes too — a revoked peer holding a
      // credential the gate still accepts at the door is the state this ends.
      expect(clinic.sessions.find(agreementlessSessionId)).toBeNull();
      expect(clinic.sessions.live().map((session) => session.callerHost)).not.toContain(pharma.hostname);
      expect(clinic.gate.get(AppliedTrustReader).generation).toBe(document.generation);
    });

    it('BLOCKS the peer at the digest stage on its next handshake, with no new outcome and no new stage', async () => {
      const decision = await pharmaAsks();

      expect(decision.outcome).toBe('BLOCKED');
      expect(decision.stage).toBe('attestation.digest');
      const digest = clinic.gateReceipts.named(SPAN.handshakePeerDigest).at(-1);
      expect(digest?.attributes['peer.observed_digest']).toBe(pharmaDigest);
      // Nothing at all is approved for it now, which is what a revoke of the whole
      // peer means — and the entry is still in the list, so this is a decision
      // about the peer rather than a pack nobody filled in.
      expect(digest?.attributes['peer.expected_digests']).toEqual([]);
      expect((await peersPage()).peers.map((peer) => peer.organization)).toContain('pharma');
    });

    it('stops naming the officer who approved a version this organization has withdrawn', async () => {
      const entry = (await peersPage()).peers.find((peer) => peer.organization === 'pharma');

      // The entry is still here and still came in on the pack; what is gone is the
      // approval. A page that kept naming the officer who approved it, with the
      // receipt id of their change, would be naming a change that is not in force.
      expect(entry?.approvedDigests).toEqual([]);
      expect(entry?.approvedBy).toBeUndefined();
      expect(entry?.approvedAt).toBeUndefined();
      expect(entry?.receiptSpanId).toBeUndefined();
      // And it is still a peer the **pack** carried: which document a peer came in
      // on does not change because a version of it was approved or withdrawn.
      expect(entry?.source).toBe('pack');
    });

    it('stops naming a digest-specific approval a later generation withdrew', async () => {
      const token = await officer();
      const extra = 'e'.repeat(64);
      const approve = await post(
        '/internal/console/peers/apply',
        {
          baseGeneration: clinic.node.get(AppliedTrustService).generation,
          approve: { hostname: pharma.hostname, cloudBuild: 'api-6d36444', listingVersion: 'v0.3.0', digest: extra },
          reason: 'a second build, approved alongside',
        },
        token,
      );
      expect(approve.status).toBe(200);
      expect((await peersPage()).peers.find((peer) => peer.organization === 'pharma')?.approvedBy).toBe('c.officer');

      // The revoke names that one digest, a generation later. The approval it
      // withdraws is in a record of its own, which is the case a walk that looked
      // only inside one record would have missed.
      const revoke = await post(
        '/internal/console/peers/apply',
        {
          baseGeneration: clinic.node.get(AppliedTrustService).generation,
          revoke: { hostname: pharma.hostname, digest: extra },
          reason: 'the second build was withdrawn',
        },
        await officer(),
      );
      expect(revoke.status).toBe(200);

      const entry = (await peersPage()).peers.find((peer) => peer.organization === 'pharma');
      expect(entry?.approvedDigests).toEqual([]);
      expect(entry?.approvedBy).toBeUndefined();
    });

    it('stops naming a closure once no gate session it could be about is still alive', () => {
      const applied = clinic.node.get(AppliedTrustService);
      expect(applied.document().closed.length).toBeGreaterThan(0);

      // A gate session lives fifteen minutes; a closure older than that names a
      // session no gate still holds, and the document the gate pulls once a second
      // must not carry it for the life of the Pod.
      expect(applied.document(Date.now() + 16 * 60_000).closed).toEqual([]);
    });

    it('is admitted again when the officer approves the version back', async () => {
      const response = await post(
        '/internal/console/peers/apply',
        {
          baseGeneration: clinic.node.get(AppliedTrustService).generation,
          approve: {
            hostname: pharma.hostname,
            cloudBuild: 'api-6d36444',
            listingVersion: 'v0.2.0',
            digest: pharmaDigest,
          },
          reason: 'the review closed and the build was approved again',
        },
        await officer(),
      );
      expect(response.status).toBe(200);

      const decision = await pharmaAsks();

      expect(decision.outcome).toBe('ADMITTED');
      // A new agreement, not the one that was closed: the peer re-handshook.
      expect(hexDigest(decision.exchangeHash)).toMatch(/^[0-9a-f]{64}$/);
      expect(decision.sessionId).not.toBe(openSessionId);
    });
  });

  /**
   * The one step of approving a peer that does not happen in the console
   * (ADR-010 §4.4).
   *
   * A cloud nobody pinned a root for is a cloud nothing served on it could ever be
   * verified against, and the console cannot pin one: the quote verifier is
   * confined to `apps/verify`, so `cohort-agent policy pin-root` is run on an
   * operator's machine against a live control plane and writes a document. This is
   * that document arriving — and the pair of assertions that make it worth having
   * is the same peer refused before the import and accepted after it.
   */
  describe('importing a cloud root an officer pinned out of band', () => {
    /** A cloud this organization's pack pins nothing for. */
    const cloud = PINNED_ROOT.cloud;
    const newcomer = LAB_E;
    const pinned = PINNED_ROOT;
    let imported: RootImported;

    const addLabE = async (token: string, baseGeneration: number): Promise<Response> =>
      await post(
        '/internal/console/peers/apply',
        {
          baseGeneration,
          add: { hostname: newcomer, organization: 'lab-e', displayName: 'Laboratory E', cloud, cloudBuild: 'api-7a1' },
          reason: 'Laboratory E joined the cohort',
        },
        token,
      );

    const importRoot = async (
      token: string,
      overrides: Partial<PinnedRootDocument> = {},
      baseGeneration?: number,
    ): Promise<Response> =>
      await post(
        '/internal/console/roots/import',
        {
          root: { ...pinned, ...overrides },
          baseGeneration: baseGeneration ?? clinic.node.get(AppliedTrustService).generation,
          reason: `the root of ${cloud} was pinned with the command-line tool`,
        },
        token,
      );

    /* The checked-in document, held to the one thing the node checks about it
       before anything else: the recorded fingerprint is the fingerprint of the
       certificate beside it. A file re-encoded or trimmed on its way into the
       repository fails here rather than somewhere downstream. */
    it('is the file the tool wrote — 21,495 characters, and the fingerprint is the certificate’s', async () => {
      expect(pinned.pem).toHaveLength(21_495);
      await expect(fingerprintOfRootPem(pinned.pem)).resolves.toBe(pinned.fingerprint);
    });

    it('refuses a peer on a cloud this organization pins no root for, naming the field', async () => {
      const response = await addLabE(await officer(), clinic.node.get(AppliedTrustService).generation);

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'add.cloud' });
    });

    it('refuses an operator: a root is what every future verification of that cloud chains to', async () => {
      const token = await idp.token({ roles: ['operator'], preferredUsername: 'c.operator' });
      const response = await importRoot(token);

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ requiredRole: 'officer' });
    });

    it('refuses an officer whose authentication is older than the step-up allows', async () => {
      const stale = await idp.token({
        roles: ['officer'],
        preferredUsername: 'c.officer',
        authenticatedMinutesAgo: 60,
      });
      const response = await importRoot(stale);

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ reason: 'stale-auth' });
    });

    it('refuses a document whose recorded fingerprint is not the certificate beside it', async () => {
      const response = await importRoot(await officer(), { fingerprint: `sha256/${'e'.repeat(43)}` });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'root.fingerprint' });
    });

    it('refuses a verdict that did not pass, because a root is pinned on a verified quote', async () => {
      const response = await importRoot(await officer(), {
        quoteVerdict: { ...pinned.quoteVerdict, verified: false },
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'root.quoteVerdict.verified' });
    });

    it('refuses a root pinned on a network type that is not trusted', async () => {
      const response = await importRoot(await officer(), {
        quoteVerdict: { ...pinned.quoteVerdict, networkType: 'untrusted' },
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'root.quoteVerdict.networkType' });
    });

    it('refuses a document read against a generation that has moved, naming the one in force', async () => {
      const response = await importRoot(await officer(), {}, 99);

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        status: 'stale-trust',
        currentGeneration: clinic.node.get(AppliedTrustService).generation,
      });
    });

    it('pins it as a generation of the trust chain, with a receipt that says the CLI verified the quote', async () => {
      // The document is the one the tool wrote, at the length a pinned root is —
      // over the twenty thousand characters `pinnedRootSchema` used to cap the
      // certificate at and refuse every real one on (SUP-1442).
      expect(pinned.pem).toHaveLength(21_495);
      const before = clinic.node.get(AppliedTrustService).generation;
      const response = await importRoot(await officer());

      expect(response.status).toBe(200);
      imported = (await response.json()) as RootImported;
      expect(imported.generation).toBe(before + 1);
      expect(imported.cloud).toBe(cloud);
      expect(imported.fingerprint).toBe(pinned.fingerprint);
      expect(imported.receiptSpanId).toMatch(/^[0-9a-f]{16}$/);

      const record = clinic.node
        .get(AppliedTrustService)
        .records.find((signed) => signed.record.generation === imported.generation)?.record;
      expect(record?.name).toBe(SPAN.rootImported);
      // What it changed, named rather than repeated: the certificate itself is in
      // the section this record's `trustHash` covers.
      expect(record?.pinnedRoot).toEqual({ cloud, name: pinned.name, fingerprint: pinned.fingerprint });
      expect(record?.actor?.role).toBe('officer');
      expect(record?.receiptSpanId).toBe(imported.receiptSpanId);
      // The officer's words stay in the private store, as on every other change.
      expect(JSON.stringify(record)).not.toContain('c.officer');
      expect(JSON.stringify(record)).not.toContain('pinned with the command-line tool');
    });

    it('is in force for the gate as well, which pulls the section rather than being told', async () => {
      const document = (await (await fetch(`${clinic.nodeOrigin}/internal/trust/applied`)).json()) as AppliedTrust;

      expect(document.trust.roots.some((root) => root.fingerprint === pinned.fingerprint)).toBe(true);
      await afterTheCacheLapses();
      expect(clinic.gate.get(AppliedTrustReader).generation).toBe(document.generation);
    });

    it('is what lets the peer the same officer was refused be added', async () => {
      const response = await addLabE(await officer(), clinic.node.get(AppliedTrustService).generation);

      expect(response.status).toBe(200);
      const page = await peersPage();
      expect(page.peers.find((peer) => peer.organization === 'lab-e')?.source).toBe('applied');
    });

    it('refuses a root this organization already pins, rather than signing a generation for nothing', async () => {
      const response = await importRoot(await officer());

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'root.fingerprint' });
    });

    /**
     * One chain, one queue — whichever service is writing it (CTO review of
     * SUP-1419).
     *
     * The compare-and-swap is over the generation in force and `append` has
     * several awaits between reading it and assigning the next one, so two
     * changes that both read generation N would both pass the swap and both
     * write N+1: one sealed slot written twice, one published chain with a
     * duplicate in it, and a receipt attached to whichever of the two lost. A
     * lock per *service* does not close it, because a peers apply and a root
     * import are two services and one chain — which is exactly this pair.
     */
    it('does not let a peers apply and a root import land on one generation', async () => {
      const pki = await buildPki('control-plane.swarm-eu-4.test', { rootName: 'swarm-eu-4-root' });
      const base = clinic.node.get(AppliedTrustService).generation;
      const token = await officer();

      const [imported, approved] = await Promise.all([
        post(
          '/internal/console/roots/import',
          {
            root: {
              ...pinned,
              cloud: 'swarm-eu-4',
              name: pki.root.cert.subject,
              pem: pki.root.pem,
              fingerprint: await fingerprintOfRootPem(pki.root.pem),
            },
            baseGeneration: base,
            reason: 'two changes against one generation',
          },
          token,
        ),
        post(
          '/internal/console/peers/apply',
          {
            baseGeneration: base,
            approve: {
              hostname: labC.hostname,
              cloudBuild: 'api-6d36444',
              listingVersion: 'v0.4.0',
              digest: 'f'.repeat(64),
            },
            reason: 'two changes against one generation',
          },
          await officer(),
        ),
      ]);

      // One of them read the generation the other had already moved.
      expect([imported.status, approved.status].sort()).toEqual([200, 409]);
      const generations = clinic.node.get(AppliedTrustService).records.map((signed) => signed.record.generation);
      expect(generations).toEqual([...new Set(generations)]);
      expect(generations).toEqual([...Array(generations.length).keys()]);
    });

    it('answers a retried import with what it did, rather than with a 409 about an import that happened', async () => {
      const pki = await buildPki('control-plane.swarm-eu-3.test', { rootName: 'swarm-eu-3-root' });
      const second: PinnedRootDocument = {
        ...pinned,
        cloud: 'swarm-eu-3',
        name: pki.root.cert.subject,
        pem: pki.root.pem,
        fingerprint: await fingerprintOfRootPem(pki.root.pem),
      };
      const token = await officer();
      const body = {
        root: second,
        baseGeneration: clinic.node.get(AppliedTrustService).generation,
        reason: 'an import whose answer was lost',
      };
      const first = (await (await post('/internal/console/roots/import', body, token)).json()) as RootImported;
      // The same body with the same token, as a client whose first attempt timed
      // out after the generation landed sends it.
      const retry = await post('/internal/console/roots/import', body, token);

      expect(retry.status).toBe(200);
      await expect(retry.json()).resolves.toMatchObject({ generation: first.generation });
      expect(clinic.node.get(AppliedTrustService).generation).toBe(first.generation);
    });
  });
});
