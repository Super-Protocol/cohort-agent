import type { CohortResultView } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';
import type { BoardState } from '@/lib/session';
import {
  blockedAtDigest,
  CLOUD_BUILD,
  digests,
  handshake,
  host,
  publicStatus,
  type StatusOptions,
  session,
  verified,
} from '@/test/node-documents';
import { composeBoard } from './compose';

/**
 * What the screen is allowed to say.
 *
 * Each case here is a claim the design makes and the composer has to keep: that
 * no attestation badge is self-reported, that a section with no live source is
 * absent rather than defaulted, and that the act follows the session. A failure
 * here is a screen that would have claimed something no node said.
 */
describe('composing the board from node documents', () => {
  /**
   * The `CohortResult` the gateway produced for the live run of SUP-1246: 31 shared identifiers,
   * `k` 10, width 20. Both sides of the exchange hold these same bytes.
   */
  const releasedResult: CohortResultView = {
    direction: 'out',
    cohortSize: { kind: 'range', low: 20, high: 40, width: 20 },
    dropoutFactor: [{ criterionId: 'biomarker.x.presence', share: { kind: 'range', low: 0.3, high: 0.4, width: 0.1 } }],
    provenance: {
      policyHash: 'd'.repeat(64),
      psiResultHash: 'e'.repeat(64),
      receiptSpanIds: ['4c1a7e9300000001', '4c1a7e9300000002'],
    },
  };

  const clinicStatus: StatusOptions = {
    organization: 'clinic',
    displayName: 'Clinic',
    role: 'clinic',
    datasetId: 'clinic-records',
    /**
     * The Clinic's own pack and entity set, as `policies/clinic/` hold them: four
     * approved peers, one of them the sponsor, and the role of each from the
     * signed `entities.json` the policy set manifest hashes.
     */
    approvedPeers: [
      {
        organization: 'pharma',
        displayName: 'Pharma',
        hostname: host('pharma'),
        cloudBuild: 'api-6d36444',
        role: 'sponsor',
      },
      {
        organization: 'lab-a',
        displayName: 'Lab A',
        hostname: host('lab-a'),
        cloudBuild: 'api-6d36444',
        role: 'laboratory',
      },
      {
        organization: 'lab-b',
        displayName: 'Lab B',
        hostname: host('lab-b'),
        cloudBuild: 'api-6d36444',
        role: 'laboratory',
      },
      {
        organization: 'lab-c',
        displayName: 'Lab C',
        hostname: host('lab-c'),
        cloudBuild: 'api-6d36444',
        role: 'laboratory',
      },
    ],
  };

  /** One laboratory of the panel, by the name the officer-signed pack gives it. */
  const laboratory = (board: BoardState, name: string) => board.peers.find((peer) => peer.peer.name === name);

  /**
   * The opening act: a session has a first moment, and the node is not empty in it.
   *
   * What it holds then is its own signed pack — who it may ask, and, from the
   * entity set the policy set manifest hashes, which of them are laboratories —
   * so the column draws them with the four checks about to run and no outcome
   * (SUP-1352). What it does not hold is anything a verification produces, and
   * none of that is on a card here.
   */
  describe("the laboratories the node's own pack names", () => {
    it('draws all three before a single handshake, with no outcome', () => {
      const board = composeBoard({ own: session({ ...clinicStatus }), peers: [] });

      expect(board.peers.map((peer) => [peer.peer.name, peer.peer.role])).toEqual([
        ['Lab A', 'laboratory'],
        ['Lab B', 'laboratory'],
        ['Lab C', 'laboratory'],
      ]);
      for (const peer of board.peers) {
        expect(peer.approvedOnly).toBe(true);
        expect(peer.outcome).toBeUndefined();
        expect(peer.spanId).toBeUndefined();
        expect(peer.diagnostic).toBeUndefined();
        expect(peer.digestMismatch).toBeUndefined();
        expect(peer.steps.map((step) => step.state)).toEqual(['pending', 'pending', 'pending', 'pending']);
      }
      // Four organizations are approved and one of them is the sponsor. Nothing
      // in the pack says who is about to ask, so the column draws the ones the
      // officer's own entity set calls laboratories and no fourth card.
      expect(board.peers.map((peer) => peer.peer.hostname)).not.toContain(host('pharma'));
      expect(board.act).toBe('organizations');
    });

    it('states nothing a verification would have to establish', () => {
      const board = composeBoard({ own: session({ ...clinicStatus }), peers: [] });

      for (const peer of board.peers) {
        // The cloud build its evidence will come from is the officer's; the
        // digest of that evidence is nobody's until a node has observed one.
        expect(peer.peer.cloudBuild).toBe(CLOUD_BUILD);
        expect(peer.peer.evidenceDigest).toBe('');
        expect(peer.peer.signerHardwareBound).toBe(false);
        expect(peer.peer.evidenceFresh).toBe(false);
        expect(peer.peer.channelEstablished).toBe(false);
      }
      // And no organization card and no pinned digest, which are the claims a
      // peer's verification backs.
      expect(board.organizations).toEqual([]);
      expect(board.header.pinned).toEqual([]);
    });

    it('keeps a laboratory in its place when its own handshake arrives', () => {
      const own = session({
        ...clinicStatus,
        peerVerdicts: [verified('lab-b')],
        handshakes: [handshake('lab-b', { at: '2026-12-27T14:03:10.000Z' })],
      });

      const board = composeBoard({ own, peers: [] });

      // Pack order, whichever laboratory answered first: a card that jumped to
      // the front of the column when its handshake landed would move the other
      // two on a screen that is being filmed.
      expect(board.peers.map((peer) => [peer.peer.name, peer.outcome])).toEqual([
        ['Lab A', undefined],
        ['Lab B', 'ADMITTED'],
        ['Lab C', undefined],
      ]);
      // One laboratory has been asked, so the session is in the laboratory act.
      expect(board.act).toBe('labs');
    });

    it('draws no peer the signed entity set gives no role, because a column is a claim', () => {
      const own = session({
        ...clinicStatus,
        approvedPeers: [
          { organization: 'lab-a', displayName: 'Lab A', hostname: host('lab-a'), cloudBuild: CLOUD_BUILD },
        ],
      });

      expect(composeBoard({ own, peers: [] }).peers).toEqual([]);
    });
  });

  describe('attestation claims are never self-reported', () => {
    it('leaves an organization off the board until somebody has verified it', () => {
      // The Clinic's own session, with nothing verified in either direction. It
      // knows its own digest from its signed pack — and a card would also claim
      // its evidence is fresh and its signer hardware-bound, which it cannot
      // check about itself.
      const board = composeBoard({ own: session({ ...clinicStatus }), peers: [] });

      expect(board.organizations).toEqual([]);
      expect(board.header.pinned).toEqual([]);
      expect(board.act).toBe('organizations');
    });

    it("builds the viewing node's own card from the peer's verdict about it", () => {
      const own = session({ ...clinicStatus, peerVerdicts: [verified('pharma')] });
      const pharma = publicStatus({
        organization: 'pharma',
        displayName: 'Pharma',
        role: 'sponsor',
        peerVerdicts: [verified('clinic')],
      });

      const board = composeBoard({ own, peers: [pharma] });

      const clinic = board.organizations.find((node) => node.hostname === host('clinic'));
      expect(clinic).toMatchObject({
        name: 'Clinic',
        evidenceDigest: digests.honest,
        signerHardwareBound: true,
        evidenceFresh: true,
        channelEstablished: true,
      });
      // The boundary on the card is the organization's own signed policy set,
      // which is the part of the card it can answer for.
      expect(clinic?.rules?.[0]?.text).toContain('Release aggregates and ranges');
      expect(clinic?.policyApprovedBy).toContain('privacy officer');
    });

    it('reports the digest a peer observed, not the one the node reports about itself', () => {
      const own = session({ ...clinicStatus, peerVerdicts: [verified('pharma')] });
      // Pharma observed the Clinic attesting to a digest nobody approved.
      const pharma = publicStatus({
        organization: 'pharma',
        displayName: 'Pharma',
        role: 'sponsor',
        peerVerdicts: [blockedAtDigest('clinic')],
      });

      const board = composeBoard({ own, peers: [pharma] });

      expect(board.organizations.find((node) => node.hostname === host('clinic'))).toMatchObject({
        evidenceDigest: digests.labC,
        // Still on a channel: the claim is "party to a live pinned channel", and
        // the Clinic holds one to Pharma whatever Pharma concluded about it.
        channelEstablished: true,
      });
    });

    it('orders the organizations for the one frame that shows two cards', () => {
      const own = session({ ...clinicStatus, peerVerdicts: [verified('pharma')] });
      const pharma = publicStatus({
        organization: 'pharma',
        displayName: 'Pharma',
        role: 'sponsor',
        peerVerdicts: [verified('clinic')],
      });

      const board = composeBoard({ own, peers: [pharma], order: [host('pharma'), host('clinic')] });

      expect(board.organizations.map((node) => node.name)).toEqual(['Pharma', 'Clinic']);
    });
  });

  describe('the three outcomes', () => {
    const own = (verdicts: ReturnType<typeof verified>[], handshakes: ReturnType<typeof handshake>[]) =>
      session({ ...clinicStatus, peerVerdicts: verdicts, handshakes });

    it('passes all four steps for an ADMITTED peer', () => {
      const board = composeBoard({ own: own([verified('lab-a')], [handshake('lab-a')]), peers: [] });

      const admitted = laboratory(board, 'Lab A');
      expect(admitted?.outcome).toBe('ADMITTED');
      expect(admitted?.approvedOnly).toBeUndefined();
      expect(admitted?.steps.map((step) => step.state)).toEqual(['pass', 'pass', 'pass', 'pass']);
      expect(admitted?.diagnostic).toBeUndefined();
      expect(admitted?.digestMismatch).toBeUndefined();
      expect(board.act).toBe('labs');
    });

    it("fails only the boundary step for a DECLINED peer, with the engine's own line", () => {
      const declined = handshake('lab-b', {
        outcome: 'DECLINED',
        stage: 'boundary.responder',
        reason: 'No boundary policy permits the proposed exchange.',
        cedar: {
          decision: 'deny',
          policyIds: [],
          engineVersion: 'cedar 4.7',
          side: 'responder',
          round: 0,
        },
        counterProposal: { field: 'minSampleSize', from: 10, to: 50, refusedBy: 'within-passport-ceiling' },
      });

      const board = composeBoard({ own: own([verified('lab-b')], [declined]), peers: [] });

      const peer = laboratory(board, 'Lab B');
      expect(peer?.outcome).toBe('DECLINED');
      expect(peer?.steps.map((step) => step.state)).toEqual(['pass', 'pass', 'pass', 'fail']);
      expect(peer?.steps.at(-1)?.detail).toBe('No boundary policy permits the proposed exchange.');
      expect(peer?.diagnostic).toMatchObject({
        decision: false,
        reason: 'No boundary policy permits the proposed exchange.',
        policyIds: [],
        engineVersion: 'cedar 4.7',
        counterProposal: { field: 'minSampleSize', from: 10, to: 50 },
      });
      expect(peer?.digestMismatch).toBeUndefined();
    });

    it('stops a BLOCKED peer at the digest step and never reaches the boundary', () => {
      const blocked = handshake('lab-c', {
        outcome: 'BLOCKED',
        stage: 'attestation.digest',
        reason: 'digest.not-approved: lab-c attests to a digest this organization has not approved',
      });

      const board = composeBoard({ own: own([blockedAtDigest('lab-c')], [blocked]), peers: [] });

      const peer = laboratory(board, 'Lab C');
      expect(peer?.outcome).toBe('BLOCKED');
      expect(peer?.steps.map((step) => [step.id, step.state])).toEqual([
        ['evidence', 'pass'],
        ['chain', 'pass'],
        ['digest', 'fail'],
        ['boundary', 'skipped'],
      ]);
      expect(peer?.digestMismatch).toEqual({ observed: digests.labC, approved: digests.honest });
      // The changed line is a build fact and a node cannot diff two images.
      expect(peer?.digestMismatch?.diff).toBeUndefined();
      expect(peer?.diagnostic).toBeUndefined();
    });

    it('reads a stage in either spelling, so a digest refusal is not reported against the first step', () => {
      // The verifier writes `digest` on its own span; the node's outcome carries
      // the same stage as `attestation.digest`.
      const blocked = handshake('lab-c', {
        outcome: 'BLOCKED',
        stage: 'attestation.digest',
        reason: 'digest.not-approved: lab-c attests to a digest this organization has not approved',
      });
      const verdict = { ...blockedAtDigest('lab-c'), stage: 'attestation.digest' };

      const board = composeBoard({ own: own([verdict], [blocked]), peers: [] });

      expect(laboratory(board, 'Lab C')?.steps.map((step) => step.state)).toEqual(['pass', 'pass', 'fail', 'skipped']);
    });

    /**
     * The verifier's own spelling of a stage, on the receipt the verifier wrote
     * (SUP-1417).
     *
     * Both halves of a handshake write an outcome and they name the stage
     * differently: the node writes `attestation.identity` and the verifier writes
     * `identity`. A row off the second one matched no branch at all, so a BLOCKED
     * receipt drew four checks that all read "not started" — the screen saying
     * nothing had been tried about a handshake that had been refused.
     */
    it('marks the step a refusal reached when the stage comes in the bare spelling', () => {
      const blocked = handshake('lab-a', {
        outcome: 'BLOCKED',
        stage: 'identity',
        reason: 'identity.fetch',
      });

      const board = composeBoard({ own: own([verified('lab-a')], [blocked]), peers: [] });

      expect(laboratory(board, 'Lab A')?.steps.map((step) => [step.id, step.state])).toEqual([
        ['evidence', 'pass'],
        ['chain', 'fail'],
        ['digest', 'pass'],
        ['boundary', 'skipped'],
      ]);
      expect(laboratory(board, 'Lab A')?.steps[1]?.detail).toBe('identity.fetch');
    });

    it('renders an ERROR without an outcome, because an error is not a decision', () => {
      const errored = handshake('lab-a', {
        outcome: 'ERROR',
        stage: 'error.engine',
        reason: 'the Cedar engine returned diagnostics errors',
      });

      const board = composeBoard({ own: own([verified('lab-a')], [errored]), peers: [] });

      expect(laboratory(board, 'Lab A')?.outcome).toBeUndefined();
      expect(laboratory(board, 'Lab A')?.steps.at(-1)).toMatchObject({ state: 'fail' });
    });

    it('marks no step in flight while no handshake has been attempted', () => {
      const board = composeBoard({
        own: own([verified('lab-a', { outcome: 'VERIFIED', approvedDigests: [], observedDigest: digests.honest })], []),
        peers: [],
      });

      // The panel is the pack's laboratories and nothing more: a verdict without
      // a handshake has told this node something about a peer, and the four
      // checks of a handshake it has not run are all still ahead of it.
      expect(board.peers.map((peer) => [peer.peer.name, peer.approvedOnly])).toEqual([
        ['Lab A', true],
        ['Lab B', true],
        ['Lab C', true],
      ]);
      for (const peer of board.peers) {
        expect(peer.steps.map((step) => step.state)).toEqual(['pending', 'pending', 'pending', 'pending']);
      }
      expect(board.act).toBe('organizations');
    });

    it('keeps the latest handshake per peer, because a card states where things stand', () => {
      const first = handshake('lab-b', {
        outcome: 'DECLINED',
        stage: 'boundary.responder',
        at: '2026-12-27T14:03:00.000Z',
      });
      const second = handshake('lab-b', { outcome: 'ADMITTED', at: '2026-12-27T14:03:30.000Z' });

      const board = composeBoard({ own: own([verified('lab-b')], [first, second]), peers: [] });

      expect(board.peers.filter((peer) => peer.approvedOnly !== true)).toHaveLength(1);
      expect(laboratory(board, 'Lab B')?.outcome).toBe('ADMITTED');
    });

    /**
     * The storyboard's frame: the Clinic puts one proposal to three laboratories and the panel
     * shows the three answers side by side, from one session's own state (SUP-1282).
     */
    it('shows all three laboratories of one session, in the order they were asked', () => {
      const admitted = handshake('lab-a', { at: '2026-12-27T14:03:00.000Z' });
      const declined = handshake('lab-b', {
        outcome: 'DECLINED',
        stage: 'boundary.counter-proposal',
        reason: 'No boundary policy permits the proposed exchange.',
        at: '2026-12-27T14:03:10.000Z',
      });
      const blocked = handshake('lab-c', {
        outcome: 'BLOCKED',
        stage: 'attestation.digest',
        reason: 'digest.not-approved: lab-c attests to a digest this organization has not approved',
        at: '2026-12-27T14:03:20.000Z',
      });

      const board = composeBoard({
        own: own([verified('lab-a'), verified('lab-b'), blockedAtDigest('lab-c')], [admitted, declined, blocked]),
        peers: [],
      });

      expect(board.peers.map((peer) => [peer.peer.name, peer.outcome])).toEqual([
        ['Lab A', 'ADMITTED'],
        ['Lab B', 'DECLINED'],
        ['Lab C', 'BLOCKED'],
      ]);
    });

    /**
     * The sponsor is a peer the Clinic both answered and asked: the result travels over a session
     * the Clinic opens in the other direction (architecture 5.2a). It belongs on an organization
     * card, and a fourth panel next to the three laboratories would read as a fourth laboratory.
     */
    it('leaves the organization that asked out of the laboratory panel', () => {
      const board = composeBoard({
        own: own(
          [verified('pharma'), verified('lab-a')],
          [
            handshake('pharma', { direction: 'inbound', at: '2026-12-27T14:02:00.000Z' }),
            handshake('lab-a', { at: '2026-12-27T14:03:00.000Z' }),
            handshake('pharma', { at: '2026-12-27T14:04:00.000Z' }),
          ],
        ),
        peers: [],
      });

      // Lab B and Lab C are the pack's, drawn with no outcome; the sponsor is on
      // neither list, because the pack's laboratories are what this column draws
      // and the organization that asked has a perimeter of its own.
      expect(board.peers.map((peer) => peer.peer.hostname)).toEqual([host('lab-a'), host('lab-b'), host('lab-c')]);
      expect(board.peers.filter((peer) => peer.approvedOnly !== true).map((peer) => peer.peer.hostname)).toEqual([
        host('lab-a'),
      ]);
    });
  });

  describe('absence renders as absence', () => {
    it('carries no perimeter, PSI, passport, result or verify section without a source', () => {
      const board = composeBoard({
        own: session({ ...clinicStatus, peerVerdicts: [verified('lab-a')], handshakes: [handshake('lab-a')] }),
        peers: [],
      });

      expect(board.perimeter).toBeUndefined();
      expect(board.psi).toBeUndefined();
      expect(board.passport).toBeUndefined();
      expect(board.result).toBeUndefined();
      expect(board.verify).toBeUndefined();
    });

    it('draws the perimeter from the node that owns it, conclusion included', () => {
      const own = session({
        ...clinicStatus,
        peerVerdicts: [verified('pharma')],
        crossings: [
          {
            direction: 'in',
            schema: 'CohortCriteria',
            hash: `sha256/${'E'.repeat(43)}`,
            summary: 'CohortCriteria',
            at: '2026-12-27T14:03:01.000Z',
          },
        ],
        perimeter: {
          inside: [{ kind: 'note', label: 'Clinical notes read', count: 240 }],
          agentConclusion: 'Biomarker X is not in these records; a laboratory is needed.',
          modelCall: { calls: 3, signerHardwareBound: false },
        },
      });

      const board = composeBoard({ own, peers: [] });

      expect(board.act).toBe('question');
      expect(board.perimeter).toMatchObject({
        nodeName: 'Clinic',
        nodeHostname: host('clinic'),
        inside: [{ kind: 'note', count: 240 }],
        agentConclusion: 'Biomarker X is not in these records; a laboratory is needed.',
        modelCall: { calls: 3, signerHardwareBound: false },
      });
      // Inbound: the criteria reached the Clinic before its agent ran, so a
      // perimeter populated from egress alone would report an empty boundary.
      expect(board.perimeter?.crossing).toEqual([
        expect.objectContaining({ direction: 'in', schema: 'CohortCriteria' }),
      ]);
    });

    it('shows the PSI exchange without a count, and the count only from its own perimeter', () => {
      const exchange = {
        status: 'done' as const,
        protocol: 'ecdh-psi-p256',
        libraryVersion: '@openmined/psi.js@2.0.6',
        side: 'client' as const,
        rounds: { completed: 2, total: 2 },
        selfSizeBucket: '100-1000',
        resultHash: 'c'.repeat(64),
      };

      const withoutPerimeter = composeBoard({
        own: session({ ...clinicStatus, peerVerdicts: [verified('lab-a')], psi: exchange }),
        peers: [],
      });

      expect(withoutPerimeter.psi).toMatchObject({
        status: 'done',
        protocol: 'ecdh-psi-p256',
        round: 2,
        totalRounds: 2,
        selfSizeBucket: '100-1000',
        resultHash: 'c'.repeat(64),
      });
      // The cardinality is the number the egress gateway rounds and thresholds;
      // `psi.run` carries its hash, so the exchange alone cannot put it on screen.
      expect(withoutPerimeter.psi?.matches).toBeUndefined();
      // Nor can a peer's status page: the board reads no peer's perimeter.
      expect(withoutPerimeter.psi?.peerSizeBucket).toBeUndefined();

      const withPerimeter = composeBoard({
        own: session({
          ...clinicStatus,
          peerVerdicts: [verified('lab-a')],
          psi: exchange,
          perimeter: { inside: [{ kind: 'psi-round', label: 'PSI rounds', count: 2 }], psiMatches: 42 },
        }),
        peers: [],
      });

      expect(withPerimeter.psi?.matches).toBe(42);
      // The library that ran it and the half this node took: what makes an empty result on the
      // other side readable as the protocol rather than as a run that never started (SUP-1284).
      expect(withPerimeter.psi).toMatchObject({ libraryVersion: '@openmined/psi.js@2.0.6', side: 'client' });
    });

    it("draws a laboratory's exchange, which emits no result of its own", () => {
      // The server half: two rounds crossed, its own bucket on the receipt, and no result hash,
      // because the protocol gives that side nothing to hash. Its act is the one its session is
      // in — it sends no `CohortResult` — and the panel has to be drawn there (SUP-1284). That act
      // is `exchange`: a run of its own is the whole of what a laboratory has (SUP-1277).
      const board = composeBoard({
        own: session({
          organization: 'lab-a',
          displayName: 'Lab A',
          role: 'laboratory',
          datasetId: 'lab-a-assays',
          psi: {
            status: 'done',
            protocol: 'ecdh-psi-p256',
            libraryVersion: '@openmined/psi.js@2.0.6',
            side: 'server',
            rounds: { completed: 2, total: 2 },
            selfSizeBucket: '101-1000',
          },
          crossings: [
            {
              direction: 'out',
              schema: 'PsiRound',
              hash: 'b'.repeat(64),
              k: 10,
              width: 20,
              summary: 'PsiRound',
              at: '2026-12-27T14:03:30.000Z',
            },
          ],
        }),
        peers: [],
      });

      expect(board.act).toBe('exchange');
      expect(board.psi).toMatchObject({ status: 'done', side: 'server', round: 2, totalRounds: 2 });
      expect(board.psi?.matches).toBeUndefined();
      expect(board.psi?.resultHash).toBeUndefined();
      // No result crossed this boundary, so the board has none — it does not borrow the
      // requester's.
      expect(board.result).toBeUndefined();
    });

    it('moves to the result act when a result has crossed outbound', () => {
      const own = session({
        ...clinicStatus,
        peerVerdicts: [verified('lab-a')],
        handshakes: [handshake('lab-a')],
        crossings: [
          {
            direction: 'out',
            schema: 'CohortResult',
            hash: `sha256/${'F'.repeat(43)}`,
            k: 10,
            width: 20,
            summary: 'CohortResult',
            at: '2026-12-27T14:03:40.000Z',
          },
        ],
      });

      const board = composeBoard({ own, peers: [] });

      expect(board.act).toBe('result');
      expect(board.perimeter?.crossing[0]).toMatchObject({ direction: 'out', k: 10, width: 20 });
    });

    it('puts the cohort size on the board of the side that released it', () => {
      const own = session({
        ...clinicStatus,
        peerVerdicts: [verified('lab-a')],
        handshakes: [handshake('lab-a')],
        perimeter: {
          inside: [{ kind: 'note', label: 'Clinical notes read', count: 120 }],
          // The exact count is inside the perimeter and stays there; what the board shows is the
          // message the gateway produced from it.
          assessment: {
            datasetId: 'clinic-records',
            decision: 'needs-lab',
            notesConsidered: 120,
            notesRead: 120,
            notesRefused: 0,
            truncated: false,
            matchingCount: 31,
            missingAttributeClasses: ['biomarker.x.presence'],
            labRequest: { attributeClass: 'biomarker.x.presence' },
          },
          cohortResult: releasedResult,
        },
      });

      const board = composeBoard({ own, peers: [] });

      expect(board.act).toBe('result');
      // 31 with k = 10 and width = 20, as the gateway bucketed it. Nothing here recomputed it from
      // `matchingCount`, which is the one number no screen may band a second time.
      expect(board.result).toEqual({
        cohortSize: { kind: 'range', low: 20, high: 40, width: 20 },
        dropoutFactor: { criterionId: 'biomarker.x.presence', share: { low: 0.3, high: 0.4 } },
        provenance: {
          policyHash: 'd'.repeat(64),
          psiResultHash: 'e'.repeat(64),
          receiptSpanIds: ['4c1a7e9300000001', '4c1a7e9300000002'],
        },
      });
    });

    it('puts it on the requester’s board too, which emits no result of its own', () => {
      // The sponsor asked and the answer came back. It sends no `CohortResult`, so a board read
      // from the outbound crossing alone left the one screen the arc is addressed to in an earlier
      // act with `No result yet.` on it (SUP-1284).
      const own = session({
        organization: 'pharma',
        displayName: 'Pharma',
        role: 'sponsor',
        datasetId: null,
        peerVerdicts: [verified('clinic')],
        handshakes: [handshake('clinic')],
        perimeter: {
          inside: [],
          feasibility: {
            studyId: 'sp-demo-01',
            verdict: 'feasible',
            cohortSize: { low: 20, high: 40, width: 20 },
            dropout: [{ criterionId: 'biomarker.x.presence', low: 0.3, high: 0.4 }],
          },
          cohortResult: { ...releasedResult, direction: 'in' },
        },
      });

      const board = composeBoard({ own, peers: [] });

      expect(board.act).toBe('result');
      expect(board.result?.cohortSize).toEqual({ kind: 'range', low: 20, high: 40, width: 20 });
    });

    it('names the criterion that removed the most as the main dropout factor', () => {
      // The message lists the factors in the order the agent evaluated its criteria, so the first
      // one is whichever the study brief happened to name first. The card calls one of them
      // "main", and the main one is the one that removed the largest share.
      const own = session({
        ...clinicStatus,
        peerVerdicts: [verified('lab-a')],
        perimeter: {
          inside: [],
          cohortResult: {
            ...releasedResult,
            dropoutFactor: [
              { criterionId: 'age.band', share: { kind: 'range', low: 0.1, high: 0.2, width: 0.1 } },
              { criterionId: 'biomarker.x.presence', share: { kind: 'range', low: 0.5, high: 0.6, width: 0.1 } },
              { criterionId: 'dx.c50', share: { kind: 'range', low: 0.3, high: 0.4, width: 0.1 } },
            ],
          },
        },
      });

      expect(composeBoard({ own, peers: [] }).result?.dropoutFactor?.criterionId).toBe('biomarker.x.presence');
    });

    it('has no result, and no result act, before one has crossed', () => {
      const own = session({
        ...clinicStatus,
        peerVerdicts: [verified('lab-a')],
        perimeter: { inside: [{ kind: 'note', label: 'Clinical notes read', count: 120 }] },
      });

      const board = composeBoard({ own, peers: [] });

      expect(board.result).toBeUndefined();
      expect(board.act).toBe('question');
    });
  });

  /**
   * The acts are ordered, not latched (SUP-1277).
   *
   * Each case is one role's own last state, and the point of all three is the same:
   * a board is never left in an act the session has moved past, and never in one
   * the panel it needs is not drawn in. Before this, a run in flight had no act of
   * its own — so the exchange panel could only ever be reached with the answer
   * already on screen, and only ever read `done` — and `result` belonged to the one
   * organization that computes an answer, which left the sponsor watching the
   * laboratories for the rest of the session.
   */
  describe('every role reaches its own last act', () => {
    const psiRound = (at: string) => ({
      direction: 'out' as const,
      schema: 'PsiRound',
      hash: `sha256/${'D'.repeat(43)}`,
      summary: 'Round 1 of 2, blinded identifiers.',
      at,
    });

    it('moves to the exchange act while a run is in flight, with the run on the board', () => {
      const own = session({
        ...clinicStatus,
        peerVerdicts: [verified('lab-a')],
        handshakes: [handshake('lab-a')],
        crossings: [psiRound('2026-12-27T14:03:20.000Z')],
        psi: { status: 'running', protocol: 'ecdh-psi-p256', rounds: { completed: 1, total: 2 } },
      });

      const board = composeBoard({ own, peers: [] });

      // The act the rounds cross in, with the exchange on the board in the state it
      // is actually in: `running` is on screen here or nowhere.
      expect(board.act).toBe('exchange');
      expect(board.psi).toMatchObject({ status: 'running', round: 1, totalRounds: 2 });
    });

    it('reaches the result act from a result it was sent, not only from one it sent', () => {
      // The sponsor's session: it asked, a laboratory leg it never saw produced an
      // answer, and the answer came back on a session the Clinic opened.
      const own = session({
        organization: 'pharma',
        displayName: 'Pharma',
        role: 'sponsor',
        datasetId: null,
        peerVerdicts: [verified('clinic')],
        handshakes: [handshake('clinic')],
        crossings: [
          {
            direction: 'out',
            schema: 'CohortCriteria',
            hash: `sha256/${'E'.repeat(43)}`,
            summary: 'Three criteria, purpose: cohort feasibility.',
            at: '2026-12-27T14:02:50.000Z',
          },
          {
            direction: 'in',
            schema: 'CohortResult',
            hash: `sha256/${'F'.repeat(43)}`,
            summary: 'Cohort size 20-40.',
            at: '2026-12-27T14:03:40.000Z',
          },
        ],
      });

      const board = composeBoard({ own, peers: [] });

      expect(board.act).toBe('result');
      // And the perimeter is back on screen with the answer in it, which is what
      // the act is for.
      expect(board.perimeter?.crossing).toEqual([
        expect.objectContaining({ direction: 'out', schema: 'CohortCriteria' }),
        expect.objectContaining({ direction: 'in', schema: 'CohortResult' }),
      ]);
    });

    it("leaves a laboratory's board in the exchange act, which is the whole of its session", () => {
      // A laboratory is called rather than calling, so it has no handshake of its
      // own, and the protocol gives the responder no cardinality and no result
      // hash. Its last act is this one.
      const own = session({
        organization: 'lab-a',
        displayName: 'Lab A',
        role: 'laboratory',
        datasetId: 'lab-a-assays',
        peerVerdicts: [verified('clinic', { direction: 'inbound' })],
        crossings: [psiRound('2026-12-27T14:03:25.000Z')],
        psi: {
          status: 'done',
          protocol: 'ecdh-psi-p256',
          side: 'server',
          rounds: { completed: 2, total: 2 },
          selfSizeBucket: '100-1000',
        },
      });

      const board = composeBoard({ own, peers: [] });

      expect(board.act).toBe('exchange');
      expect(board.psi).toMatchObject({ status: 'done', round: 2, selfSizeBucket: '100-1000' });
      expect(board.psi?.resultHash).toBeUndefined();
      expect(board.psi?.matches).toBeUndefined();
    });
  });

  describe('the header', () => {
    it('names one pinned digest per organization on the board, each with its cloud build', () => {
      const own = session({ ...clinicStatus, peerVerdicts: [verified('pharma')] });
      const pharma = publicStatus({
        organization: 'pharma',
        displayName: 'Pharma',
        role: 'sponsor',
        peerVerdicts: [verified('clinic')],
      });

      const board = composeBoard({ own, peers: [pharma], order: [host('pharma'), host('clinic')] });

      expect(board.header.pinned).toEqual([
        { name: 'Pharma', digest: digests.honest, cloudBuild: 'api-6d36444' },
        { name: 'Clinic', digest: digests.honest, cloudBuild: 'api-6d36444' },
      ]);
      expect(board.header.sessionId).toBe('s-demo');
      expect(board.header.startedAt).toBe('2026-12-27T14:02:41.000Z');
      // The UTC clock is the node's own, not the browser's.
      expect(board.header.observedAt).toBe('2026-12-27T14:04:11.000Z');
      // The indicator is on in exactly one scene of the storyboard, and nothing
      // on a live board is sped up.
      expect(board.header.speedFactor).toBeUndefined();
    });
  });

  /**
   * The node's own pack, which is the one thing a node may state about itself
   * (SUP-1312). It is not an organization card: a card's claims are a peer's
   * verification of this node, and those three fields are not in this type at
   * all. It exists because a session has a first moment — before anyone has
   * verified anyone, the Session Room still draws this node's own perimeter and
   * the console still has a header.
   */
  describe('this node, out of its own pack', () => {
    it('is on the board before any organization has been verified', () => {
      const board = composeBoard({ own: session(clinicStatus), peers: [], order: [] });

      expect(board.organizations).toEqual([]);
      expect(board.self?.name).toBe('Clinic');
      expect(board.self?.role).toBe('clinic');
      expect(board.self?.hostname).toBe(host('clinic'));
      expect(board.self?.policyApprovedBy).toBeTruthy();
      expect(board.self?.rules?.length).toBeGreaterThan(0);
    });

    it('makes no claim a peer has to make for it', () => {
      const board = composeBoard({ own: session(clinicStatus), peers: [], order: [] });

      expect(board.self).not.toHaveProperty('signerHardwareBound');
      expect(board.self).not.toHaveProperty('evidenceFresh');
      expect(board.self).not.toHaveProperty('channelEstablished');
    });
  });

  /**
   * The organization that asked, as its own party (SUP-1312).
   *
   * The Session Room draws it as a perimeter of its own, which the audit board
   * never did — and it is the one party a node can place without knowing a
   * peer's role: a pack names its peers' hostnames and display names and
   * nothing about what they are.
   */
  describe('the organization that asked', () => {
    it('is the inbound handshake, and is not in the laboratory panel', () => {
      const own = session({
        ...clinicStatus,
        peerVerdicts: [verified('pharma', { direction: 'inbound' })],
        handshakes: [
          handshake('pharma', { direction: 'inbound' }),
          handshake('lab-a'),
          handshake('lab-b', { outcome: 'DECLINED', stage: 'boundary.counter-proposal' }),
        ],
      });

      const board = composeBoard({ own, peers: [] });

      expect(board.requester?.peer.name).toBe('Pharma');
      expect(board.requester?.outcome).toBe('ADMITTED');
      // The panel is the laboratories, and the sponsor is not one of them — not
      // the two this node asked, and not the third its pack still names.
      expect(board.peers.map((peer) => peer.peer.name)).toEqual(['Lab A', 'Lab B', 'Lab C']);
      expect(board.peers.map((peer) => peer.outcome)).toEqual(['ADMITTED', 'DECLINED', undefined]);
    });

    it('is absent on a node nobody has asked', () => {
      const own = session({ ...clinicStatus, handshakes: [handshake('lab-a')] });
      expect(composeBoard({ own, peers: [] }).requester).toBeUndefined();
    });
  });
});
