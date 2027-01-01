import { organizationOf, sha256OfText } from '@cohort-agent/boundary';
import { type PackTrust, PeerVerifier } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type {
  ClosedAgreement,
  PeerCheck,
  PeerInspect,
  PeerInspection,
  PeersApplied,
  PeersApply,
} from '@cohort-agent/schemas';
import { peerInspectionSchema, peersAppliedSchema } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import type { ConsoleActor } from '../auth/console-actor.js';
import { BoundaryService } from '../boundary/boundary.service.js';
import { ApplyUnavailable, UncheckableChange } from '../boundary/boundary-apply.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';
import { AppliedTrustService } from '../state/applied-trust.service.js';
import { LedgerService } from '../state/ledger.service.js';
import { OrganizationStateService } from '../state/organization-state.service.js';
import { attributesOf, changeActorOf } from './change-actor.js';

/** The screen the officer was looking at is not the trust in force (409). */
export class StaleTrust extends Error {
  constructor(
    readonly currentGeneration: number,
    readonly currentHash: string,
  ) {
    super(`the applied trust has moved since this screen was drawn; it is now generation ${currentGeneration}`);
    this.name = 'StaleTrust';
  }
}

/**
 * Approving and revoking who may ask, applied (ADR-010 §4.4).
 *
 * The peers half of what SUP-1380 built for the boundary, and the same five
 * steps in the same order: **validate, sign, record, switch, close** — every step
 * that can fail runs before anything is in force, so a failure leaves the
 * previous trust section verifying and nothing half-written, and the receipt is
 * emitted only for a section that **is** in force.
 *
 * ## What an apply is, and is not
 *
 * It is a delta — `add`, `approve`, `revoke` — and not the whole list, which is
 * the opposite of the boundary's apply and is the right shape here. A trust
 * section is a set of independent approvals rather than one sentence a compiler
 * writes, so "approve this version for this peer" is a complete description of
 * what the officer did; "the whole list, with this one added" would also
 * re-assert every approval they did not look at.
 *
 * It cannot pin a root. A root is in a pack because a human verified the TEE
 * quote embedded in it against a live control plane, and `policy pin-root` is
 * where that happens (ADR-001 item 4); adding a peer on a cloud this organization
 * pins no root for is refused here with the field that is wrong, and the answer
 * is to import a root first (§4.4's `POST /internal/console/roots/import`).
 *
 * It cannot name an organization either (SUP-1428). Every `Cohort::Agent` the node
 * derives for an approved version is a child of the `Cohort::Organization` entry of
 * its trust domain, so adding a peer the signed entity store describes nowhere
 * would add a peer that can never be a principal — and would leave the next start
 * refusing to come up on an approved host its store does not describe. Which
 * organization a host is part of is a fact about the cohort that only the officer
 * can state, in a re-signed entity store, out of band.
 *
 * ## No new outcome
 *
 * A revoke produces no new handshake outcome and no new stage. The peer's entry
 * stays with no approved version against it, so its next handshake reaches the
 * digest stage and is BLOCKED there with the version it is running in the span —
 * which is the one thing a reader of the rail needs to see. What the revoke
 * *does* do is close what was agreed under the approval it withdrew: this node's
 * own agreements go at once, and the sessions the gate holds for that peer are
 * named in the applied-trust document the gate pulls (§4.2).
 */
@Injectable()
export class PeersApplyService {
  readonly #log = new Logger(PeersApplyService.name);

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(AppliedTrustService) private readonly applied: AppliedTrustService,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(AdmittedExchangeStore) private readonly admitted: AdmittedExchangeStore,
    @Inject(PeerVerifier) private readonly verifier: PeerVerifier,
    @Inject(RECEIPTS) private readonly receipts: NodeReceipts,
  ) {}

  /**
   * What a host is running, with nothing applied (ADR-010 §4.4).
   *
   * Officer rather than operator and no step-up: an inspection authorizes
   * nothing, and a step-up in front of a question would be a step-up in front of
   * reading. The four checks are the Session Room's four, in its order, and
   * `boundary` is always `pending` — a Cedar decision happens between two
   * enclaves at a handshake and cannot be taken by fetching anything.
   */
  async inspect(request: PeerInspect, now: Date = new Date()): Promise<PeerInspection> {
    const observed = await this.verifier.inspect(request);
    const endpoint = observed.endpoint;
    const hardwareBound = endpoint?.signerBinding.hardwareBound === true;
    const refusal = observed.refusal;
    /* The check one refusal belongs to, and only that one.
       A verification stops at its first failure, so when it stopped there is one
       check to colour and the rest never ran — and a check that never ran is
       neutral, never red, and never green either. Mapping every refusal onto
       `evidence` would have told an officer that the bundle is stale when what
       actually failed was the signer binding, and a `chain` computed from a
       verified endpoint could never be `fail` at all, because a signer that is
       not bound to measured hardware never produces one. */
    const failed = refusal === undefined ? undefined : checkOf(refusal.reason);

    /* An endpoint beside a refusal is the identity step having failed, which is
       not one of the four: `identity.json` is this application's own document
       rather than anything the platform vouches for. The three platform checks
       then say truthfully what *was* observed and the refusal travels beside
       them, which is what lets a screen explain a missing document without
       colouring a check it is not about. */
    const stopped = endpoint === undefined ? failed : undefined;
    const checks: PeerCheck[] = [
      ...(['evidence', 'chain', 'digest'] as const).map((id) => {
        if (stopped === id) {
          return check(id, 'fail', { reason: refusal?.reason ?? '', detail: refusal?.detail ?? '' });
        }
        if (endpoint === undefined) return check(id, 'pending');
        // The endpoint verified, so the two platform checks did: its evidence was
        // fresh and chained to a pinned root, and its signer was required by this
        // path to be bound to measured hardware.
        if (id !== 'digest') return check(id, 'pass');
        return observed.digestApproved
          ? check('digest', 'pass')
          : check('digest', 'fail', {
              reason: 'digest.not-approved',
              detail: `${observed.hostname} attests to ${endpoint.evidenceDigest}, which this organization has not approved for cloud build ${observed.cloudBuild}`,
            });
      }),
      // Never answered by a fetch, and never shown as green because of it.
      check('boundary', 'pending'),
    ];

    const approval = this.config.trust.approvals.find(
      (entry) => entry.hostname === observed.hostname && entry.digest === endpoint?.evidenceDigest,
    );
    return peerInspectionSchema.parse({
      version: '1',
      observedAt: now.toISOString(),
      hostname: observed.hostname,
      // Absent rather than empty where nothing named a cloud: a host that is not a
      // peer and whose body named none has no cloud this organization could have
      // checked it against, and `''` is not a cloud.
      ...(observed.cloud === '' ? {} : { cloud: observed.cloud }),
      ...(observed.cloudBuild === '' ? {} : { cloudBuild: observed.cloudBuild }),
      approved: observed.approved,
      approvedDigests: [...observed.approvedDigests],
      checks,
      ...(endpoint === undefined
        ? {}
        : {
            observedDigest: endpoint.evidenceDigest,
            tlsFingerprint: endpoint.tlsFingerprint,
            rootName: endpoint.rootName,
            rootFingerprint: endpoint.rootFingerprint,
            hardwareBound,
            bundleIssuedAt: endpoint.bundleIssuedAt,
          }),
      ...(observed.identity === undefined ? {} : { identity: observed.identity }),
      ...(approval === undefined ? {} : { listingVersion: approval.listingVersion }),
      // Only where the platform's half verified: below that the refusal is already
      // on the check it stopped at, and saying it twice would read as two failures.
      ...(endpoint !== undefined && refusal !== undefined
        ? { refusal: { reason: refusal.reason, detail: refusal.detail.slice(0, 500) } }
        : {}),
      /* No `satisfies` here, and not for want of a type: `identity` is an
         `IdentityDocument` and the schema's field is a loose object, which infers
         an index signature an interface does not satisfy. The structural check is
         the `parse` this line is inside — which is the check that runs in
         production too, rather than only in the compiler. */
    });
  }

  /**
   * The officer's authorized change to who may ask, applied.
   *
   * Serialised by {@link AppliedTrustService.change}, which is the chain's own
   * queue rather than this service's: a root import writes the same chain, so a
   * lock per service would let the two race past one compare-and-swap onto one
   * generation number.
   */
  async apply(args: { request: PeersApply; actor: ConsoleActor; token?: string }): Promise<PeersApplied> {
    return await this.applied.change(() => this.#apply(args));
  }

  async #apply(args: { request: PeersApply; actor: ConsoleActor; token?: string }): Promise<PeersApplied> {
    const { request, actor } = args;
    if (!this.applied.durable) throw new ApplyUnavailable('no-identity-provider');
    const change = {
      ...optional('add', request.add),
      ...optional('approve', request.approve),
      ...optional('revoke', request.revoke),
    };

    /* A retried request, not a second change. A client whose first attempt timed
       out after the generation landed sends the same body with the same token,
       and the base it names has moved because that attempt succeeded — so this is
       answered with what it did rather than with the 409 a genuinely stale screen
       gets (ADR-010 §6, replay). Answered before the compare-and-swap, for the
       same reason the boundary's is. */
    const duplicate = this.applied.alreadyApplied({ tokenJti: actor.jti, change });
    if (duplicate !== undefined) {
      const { previousHash, receiptSpanId } = duplicate.record;
      if (previousHash === undefined || receiptSpanId === undefined) {
        // Unreachable: only generation 0 has no previous hash and no receipt, and
        // generation 0 is never produced by an apply.
        throw new Error(
          `trust generation ${duplicate.record.generation} was recorded without a link to the section before it`,
        );
      }
      return peersAppliedSchema.parse({
        generation: duplicate.record.generation,
        trustHash: duplicate.record.trustHash,
        previousHash,
        receiptSpanId,
        closed: { agreements: 0, sessions: 0 },
      } satisfies PeersApplied);
    }

    const inForce = this.applied.inForce;
    if (request.baseGeneration !== inForce.generation) {
      throw new StaleTrust(inForce.generation, inForce.trustHash);
    }

    const next = this.#validate(inForce.trust, request);
    const reasonHash = await sha256OfText(request.reason);

    const { generation } = await this.applied.append({
      trust: next,
      change,
      record: {
        name: SPAN.peersApplied,
        at: new Date().toISOString(),
        actor: changeActorOf(actor),
        reasonHash,
      },
      reason: request.reason,
      ...(args.token === undefined ? {} : { token: args.token }),
    });

    /* The section this node verifies against, put in force **before** anything is
       published about it and with no `await` between it and the append.
       `append` has already moved what `GET /internal/trust/applied` serves, so
       the gate can read the new generation from the next millisecond on; a
       verifier replaced three awaits later would leave a window in which the gate
       holds the narrower list and this node's own outbound check still holds the
       wider one. `replace` cannot fail here — `#validate` built this section from
       the one in force, so its roots are the roots that were already checked —
       and a failure would leave a generation on the claim that the next start
       loads, which is the boundary apply's rule and the right thing to lose. */
    await this.config.trust.replace(next);
    /* And the engine's derived agents with it, in the same breath and for the same
       reason (SUP-1428). One `Cohort::Agent` per approved `(hostname, digest)` is
       synthesized from this section, so an approval that reached the verifier and
       not the engine is a peer that passes the digest check and is then refused at
       the pre-check as a principal nobody described — which is SUP-1417, reached
       from the console instead of from a re-pin. A revoke is the same fact
       backwards: the agent goes, and the next handshake is BLOCKED at the digest
       step on both sides. Nothing about the boundary moved, so no `policy.loaded`
       is written and the meaning hash a peer sees is where it was. */
    await this.boundary.reviseApprovals();

    // Only now: the generation is on the claim and in force, so this receipt is a
    // receipt of a section that **is** in force. The record is then re-sealed
    // naming the span, so a reader of the chain can find the very receipt.
    const spanId = this.ledger.emit({
      name: SPAN.peersApplied,
      attributes: {
        'trust.previous_hash': inForce.trustHash,
        'trust.hash': this.applied.inForce.trustHash,
        'trust.signer_kid': this.applied.inForce.signerKid,
        'change.generation': generation,
        'change.reason_hash': reasonHash,
        'peer.hostname': hostnameOf(request),
        'peer.changes': changesOf(request),
        ...(request.approve === undefined ? {} : { 'peer.approved_digest': request.approve.digest }),
        ...(request.revoke?.digest === undefined ? {} : { 'peer.revoked_digest': request.revoke.digest }),
        ...attributesOf(actor),
      },
    });
    await this.applied.attachReceipt(generation, spanId);
    // The display name, for this organization's own history screen and for
    // nothing else. After the section is in force, because it is a convenience and
    // the trust is not.
    await this.state.rememberActor(actor.subjectHash, actor.displayName);

    const closed = await this.#close(request, generation, inForce.trustHash);
    await this.ledger.flush();
    // The `session.closed` spans of the closures above are session receipts and
    // not ledger records (§4.2), and a change that answers 200 should answer with
    // its receipts written rather than enqueued.
    await this.receipts.flush();
    this.#log.log(
      `trust generation ${generation} of ${this.config.organization} applied: ${inForce.trustHash} -> ${this.applied.inForce.trustHash}, closing ${closed.agreements} agreement(s)`,
    );

    return peersAppliedSchema.parse({
      generation,
      trustHash: this.applied.inForce.trustHash,
      previousHash: inForce.trustHash,
      receiptSpanId: spanId,
      closed,
    } satisfies PeersApplied);
  }

  /**
   * Close what was agreed under the approval this apply withdrew (§4.2).
   *
   * This node's own agreements go at once — an agreement is not revoked, it stops
   * existing, which a later message meets as "no agreement matching the message"
   * and which makes the peer re-handshake. The gate's sessions are **named**
   * rather than dropped: the gate binds `0.0.0.0` as the Ingress target, so a
   * close endpoint on it would be a public primitive for dropping another peer's
   * sessions, and the closures therefore travel in the document the gate pulls.
   *
   * The pinned channel and the cached verdict for that peer go too: a verdict
   * reached up to thirty seconds ago under an approval that has since been
   * withdrawn must not satisfy the next handshake.
   */
  async #close(
    request: PeersApply,
    generation: number,
    previousHash: string,
  ): Promise<{ agreements: number; sessions: number }> {
    const hostname = request.revoke?.hostname;
    if (hostname === undefined) return { agreements: 0, sessions: 0 };

    const closed = this.admitted.closeForPeer(hostname);
    /* **The hostname-wide closure, on every revoke**, and the per-agreement ones
       beside it.
       The per-agreement entries are what lets the gate drop exactly the session
       an agreement was being driven from; the hostname-wide one is what makes the
       revoke complete. The gate can hold a session this node has no agreement
       for, and that state is ordinary rather than exotic: §4a item 5 is that a
       boundary change closes the node's agreements and deliberately leaves the
       gate's sessions standing, so a peer that re-handshook across one holds a
       session with an agreement and a session without. Naming only the agreements
       would drop the first and leave the second at the door for up to a session
       lifetime — nothing could pass it, because the node answers `not-admitted`,
       but a revoked peer holding a credential the gate still accepts is the state
       this whole path exists to end. */
    const entries: ClosedAgreement[] = [
      { hostname, reason: 'approval.revoked' as const, sinceGeneration: generation },
      ...closed.map((agreement) => ({
        hostname,
        exchangeHash: agreement.exchangeHash,
        reason: 'approval.revoked' as const,
        sinceGeneration: generation,
      })),
    ];
    this.applied.noteClosed(entries);

    for (const agreement of closed) {
      /* Into the session stream, where §4.2 puts it: the rail a reader watches is
         the Session Room's receipt stream, and the ledger carries the
         organization-level records §3.8 enumerates — of which `session.closed`,
         being about one agreement of one session, is not one. */
      this.receipts.emit({
        name: SPAN.sessionClosed,
        attributes: {
          reason: 'approval.revoked',
          'exchange.hash': agreement.exchangeHash,
          'peer.hostname': agreement.callerHost,
          'peer.evidence_digest': agreement.callerDigest,
          'trust.previous_hash': previousHash,
          'trust.hash': this.applied.inForce.trustHash,
          'change.generation': generation,
        },
      });
    }
    await this.verifier.discard(hostname);
    return { agreements: closed.length, sessions: sessionsOf(closed) };
  }

  /**
   * The section this change produces, or the field that makes it uncheckable
   * (422).
   *
   * Everything refused here is refused because the **signed trust section** makes
   * it uncheckable, and nothing is refused on this node's own opinion: a digest
   * is approved for a peer on a cloud build, so a digest approved for a build the
   * peer does not run is an approval of nothing; a peer is on a cloud, so a peer
   * on a cloud with no pinned root is a peer nothing could ever verify. What is
   * *wise* to approve is the officer's judgement and no check here makes it for
   * them.
   */
  #validate(trust: PackTrust, request: PeersApply): PackTrust {
    const peers = [...trust.peers];
    if (request.add !== undefined) {
      const { add } = request;
      if (peers.some((peer) => peer.hostname === add.hostname)) {
        throw new UncheckableChange('add.hostname', `${add.hostname} is already a peer of the trust in force`);
      }
      if (this.config.trust.rootsFor(add.cloud).length === 0) {
        throw new UncheckableChange(
          'add.cloud',
          `this organization pins no attestation root for ${add.cloud}, so nothing served by ${add.hostname} could be verified; import a root for that cloud first`,
        );
      }
      /* A peer whose organization the officer never signed (SUP-1428). Every agent
         derived for an approved version is a child of the `Cohort::Organization`
         entry of its trust domain, so a host with no entry gets no principal:
         nothing served by it could ever be admitted, and the next restart would
         refuse to start on an approved host the store does not describe. Refused
         here for the reason everything else in this method is — the **signed**
         documents make it uncheckable — and the answer is the same shape as for a
         missing root: a re-signed entity store naming the organization, which is
         this organization's own statement about who a peer is and never a value an
         operator types (SUP-1352). */
      if (organizationOf(this.state.inForce.entities, add.hostname) === undefined) {
        throw new UncheckableChange(
          'add.hostname',
          `the signed entity store of ${this.config.organization} names no organization for ${add.hostname}, so nothing it runs could be a Cedar principal; the officer has to name that trust domain, with the role they give it, in a re-signed entity store first`,
        );
      }
      peers.push(add);
    }

    let approvedDigests = [...trust.approvedDigests];
    const revoked = new Set(trust.revoked ?? []);

    if (request.approve !== undefined) {
      const { approve } = request;
      if (
        request.revoke !== undefined &&
        request.revoke.hostname === approve.hostname &&
        (request.revoke.digest === undefined || request.revoke.digest === approve.digest)
      ) {
        throw new UncheckableChange(
          'approve.digest',
          `this change approves ${approve.digest} for ${approve.hostname} and revokes it in the same request; apply one of the two`,
        );
      }
      const peer = peers.find((candidate) => candidate.hostname === approve.hostname);
      if (peer === undefined) {
        throw new UncheckableChange(
          'approve.hostname',
          `${approve.hostname} is not a peer of the trust in force and this change does not add it`,
        );
      }
      if (peer.cloudBuild !== approve.cloudBuild) {
        throw new UncheckableChange(
          'approve.cloudBuild',
          `${approve.hostname} is approved on cloud build ${peer.cloudBuild} and this change approves a digest for ${approve.cloudBuild}; a digest is only comparable on the build that collected it`,
        );
      }
      /* Replaced on the whole key — host, build and digest — and not on host and
         digest alone: one digest may be approved for two collecting-cloud builds
         (a pack written across a build move has to say so), and dropping the
         entry for the *other* build would withdraw an approval this change never
         named. What a re-approval of the same key does replace is its
         `listingVersion`, which is the point of re-approving it. */
      approvedDigests = [
        ...approvedDigests.filter(
          (entry) =>
            !(
              entry.hostname === approve.hostname &&
              entry.cloudBuild === approve.cloudBuild &&
              entry.digest === approve.digest.toLowerCase()
            ),
        ),
        { ...approve, digest: approve.digest.toLowerCase() },
      ];
      revoked.delete(approve.hostname);
    }

    if (request.revoke !== undefined) {
      const { hostname, digest } = request.revoke;
      if (!peers.some((peer) => peer.hostname === hostname)) {
        throw new UncheckableChange('revoke.hostname', `${hostname} is not a peer of the trust in force`);
      }
      const withdrawn = approvedDigests.filter(
        (entry) => entry.hostname === hostname && (digest === undefined || entry.digest === digest.toLowerCase()),
      );
      if (withdrawn.length === 0) {
        throw new UncheckableChange(
          digest === undefined ? 'revoke.hostname' : 'revoke.digest',
          digest === undefined
            ? `this organization approves no version of ${hostname}, so there is nothing to revoke`
            : `${digest} is not a version this organization approves for ${hostname}`,
        );
      }
      approvedDigests = approvedDigests.filter((entry) => !withdrawn.includes(entry));
      /* A peer left with no approved version is *revoked*, and the section says
         so. Without that, the next handshake would meet the pre-check's "the pack
         approves no digest for this peer", which is an ERROR about a misconfigured
         deployment — and a revoke is a decision about the peer, which ADR-010 §4.2
         fixes as BLOCKED at the digest stage. */
      if (approvedDigests.some((entry) => entry.hostname === hostname)) revoked.delete(hostname);
      else revoked.add(hostname);
    }

    // `revoked` is deleted rather than set to an empty array where nothing is
    // revoked, so that the canonical form of a section nobody has ever revoked
    // from is the pack's own — which is what makes a revoke-then-approve round
    // trip hash back to where it started.
    const next: PackTrust = { ...trust, peers, approvedDigests };
    if (revoked.size === 0) delete next.revoked;
    else next.revoked = [...revoked].sort();
    return next;
  }
}

/** One check of an inspection, with the stable reason behind a failure. */
function check(
  id: PeerCheck['id'],
  outcome: PeerCheck['outcome'],
  refusal?: { reason: string; detail: string },
): PeerCheck {
  if (refusal === undefined || refusal.reason === '') return { id, outcome };
  // The schema bounds the prose a human reads; the reason beside it is the stable
  // code, and it is what the copy file and a reader of a log go by.
  return { id, outcome, reason: refusal.reason, detail: refusal.detail.slice(0, 500) };
}

/**
 * Which of the four checks a refusal belongs to.
 *
 * `chain` is "a genuine confidential cloud, chaining to a root an officer
 * pinned", so an untrusted root, an unpinned cloud and a signer that is not bound
 * to measured hardware all belong to it — the platform verifier reports the last
 * of those at its own `evidence` stage, which is a different vocabulary from the
 * four a reader sees. Everything else about fetching and reading the bundle is
 * `evidence`.
 */
function checkOf(reason: string): PeerCheck['id'] {
  const chain: readonly string[] = [
    'pack.no-root-for-cloud',
    // A host nobody pinned a root for and a host nobody named a cloud for are the
    // same fact from two directions, and both are "nothing here chains anywhere".
    'pack.peer-not-in-pack',
    'evidence.untrusted-root',
    'evidence.cert-chain',
    'evidence.signer-not-hardware-bound',
  ];
  if (chain.includes(reason)) return 'chain';
  if (reason === 'digest.malformed' || reason === 'digest.not-approved') return 'digest';
  return 'evidence';
}

/** Which peer a change is about. One hostname: `add`, `approve` and `revoke` each name one. */
function hostnameOf(request: PeersApply): string {
  return request.add?.hostname ?? request.approve?.hostname ?? request.revoke?.hostname ?? '';
}

function changesOf(request: PeersApply): string[] {
  return [
    ...(request.add === undefined ? [] : ['add']),
    ...(request.approve === undefined ? [] : ['approve']),
    ...(request.revoke === undefined ? [] : ['revoke']),
  ];
}

/**
 * How many gate sessions the closed agreements were being driven from.
 *
 * An agreement binds a gate session on its first message, so an agreement nobody
 * has sent a message on closes no session — which is the difference the
 * confirmation screen states between "this closes two agreements" and "this stops
 * one run half-way".
 */
function sessionsOf(closed: readonly { sessionId?: string }[]): number {
  return new Set(closed.map((entry) => entry.sessionId).filter((id) => id !== undefined)).size;
}

/** A field is present or absent, never present and undefined. */
function optional<K extends string, V>(key: K, value: V | null | undefined): Record<K, V> | Record<string, never> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}
