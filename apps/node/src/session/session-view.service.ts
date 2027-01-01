import { peerRoleOf } from '@cohort-agent/boundary';
import { type ObservedPeer, type PackPeer, PeerVerifier, verdictOf } from '@cohort-agent/peer-attestation';
import { PSI_PROTOCOL, PSI_ROUNDS } from '@cohort-agent/psi';
import {
  type AgentAssessmentView,
  type ApprovedPeer,
  type CedarRuleView,
  type CohortResultView,
  type FeasibilityVerdictView,
  type HandshakeOutcome,
  type HandshakeView,
  type NodeIdentityView,
  type NodePolicyView,
  type NodeSessionState,
  nodeSessionSchema,
  type PeerVerdictView,
  type PerimeterNodeView,
  type PsiView,
  type PublicNodeStatus,
  publicNodeStatusSchema,
  type SchemaName,
  type SessionList,
  type SessionReceipt,
  type SessionReceiptStream,
  type SessionSummary,
  sessionListSchema,
  sessionReceiptStreamSchema,
} from '@cohort-agent/schemas';
import { Inject, Injectable } from '@nestjs/common';
import type { CohortAssessment } from '../agent/contracts.js';
import { type CrossedCohortResult, SessionStateService } from '../agent/session-state.service.js';
import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { type AdmittedExchange, AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { type SessionReceipts, SessionRecorders } from '../receipts/session-recorders.service.js';
import { type ObservedReceipt, SessionProjection } from './session-projection.service.js';

export class NoSessionYet extends Error {
  constructor() {
    super('this node has written no receipt yet, so it has no session to report');
    this.name = 'NoSessionYet';
  }
}

/**
 * The two session documents a node serves (SUP-1249).
 *
 * Composed at request time from three sources and no others: the officer-signed
 * pack, the signed policy set the node loaded, and {@link SessionProjection},
 * which is built from this node's own receipts. Nothing is cached and nothing is
 * remembered across a request, so a value disappears from the document when the
 * state behind it disappears — the dashboard's rule that absence renders as
 * absence only holds if the document it reads is honest about absence too.
 *
 * The public document is the reduced one. The difference is the perimeter: what
 * the agent read, how much of it there was and what it concluded stay inside,
 * and `GET /internal/session` — localhost, the dashboard container of this Pod —
 * is the only place they are served.
 */
@Injectable()
export class SessionViewService {
  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    // Every session this node holds a store for (ADR-010 §5.1). The sessions list
    // is a row per store, `/public/status` lists the open ones, and the two
    // documents below are about the session in force — see {@link live}.
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
    @Inject(PeerVerifier) private readonly verifier: PeerVerifier,
    // The agent's own session state. The perimeter's conclusion, assessment and verdict are the
    // node telling its screen what it decided, which no receipt carries (SUP-1248).
    @Inject(SessionStateService) private readonly agent: SessionStateService,
    // What is open under each session, for the row a stop is confirmed from
    // (ADR-010 §5.1). The same store the stop empties, so the count an operator
    // reads and the agreements the stop closes cannot disagree.
    @Inject(AdmittedExchangeStore) private readonly admitted: AdmittedExchangeStore,
  ) {}

  /**
   * The session this node's own two documents are about: the newest one it has
   * written a receipt in (ADR-010 §5.1).
   *
   * One node now holds several sessions, and `/public/status` and
   * `/internal/session` are each **one** document — a board draws a card per
   * organization, not per session. The newest is the one a reader is asking
   * about: on the sponsor it is the session its operator just started, on a
   * responder it is the session whose hello most recently arrived, and on a
   * deployment whose console nobody has touched it is the bootstrap session,
   * which is the only store that exists there. Which sessions there are at all is
   * `sessions` on this document and the console's own list.
   *
   * The newest **published** session with a receipt in it. Both qualifications are
   * load-bearing: a store is opened when a caller's prove names an id and before
   * anything is written, so "with a receipt" is what keeps the board from blanking
   * for the instant between; and "published" is what keeps a peer from moving this
   * node's own board onto a session it opened and never agreed anything on
   * (`SessionRecorders.published`, CTO review of SUP-1403).
   */
  get live(): SessionReceipts {
    return this.recorders.published.find((session) => session.projection.startedAt !== null) ?? this.recorders.default;
  }

  /** The receipts of the session in force, which is what both documents are built from. */
  private get projection(): SessionProjection {
    return this.live.projection;
  }

  /**
   * What this node's gate may publish.
   *
   * @throws {NoSessionYet} before the first receipt, because a session that has
   *   not started is not a session with empty fields.
   */
  publicStatus(now: Date = new Date()): PublicNodeStatus {
    const startedAt = this.projection.startedAt;
    if (startedAt === null) throw new NoSessionYet();

    return publicNodeStatusSchema.parse({
      version: '1',
      sessionId: this.live.sessionId,
      startedAt: startedAt.toISOString(),
      observedAt: now.toISOString(),
      identity: this.#identity(),
      ...optional('policy', this.policyView()),
      approvedPeers: this.config.trust.peers.map((peer) => this.#approvedPeer(peer)),
      peerVerdicts: this.projection.peers.map((peer) => this.#verdict(peer)),
      handshakes: this.#handshakes(),
      crossings: [...this.projection.crossings],
      ...optional('psi', this.#psi()),
      /* Every session this node currently holds a store for, newest first
         (ADR-010 §5.1). The two fields above are the bootstrap session's, because
         a node outlives a session now: an operator starts one from the console and
         a responder files under the requester's id. Ids and windows only — what a
         session reached and what it produced are read out of its published bundle,
         not out of a peer's status page. */
      sessions: this.recorders.published.map((session) => ({
        id: session.sessionId,
        startedAt: session.startedAt.toISOString(),
        ...optional('stoppedAt', session.stoppedAt?.toISOString()),
      })),
    });
  }

  /** The public document plus the inside of the perimeter. Localhost only. */
  session(now: Date = new Date()): NodeSessionState {
    return nodeSessionSchema.parse({
      ...this.publicStatus(now),
      ...optional('perimeter', this.#perimeter()),
    });
  }

  /**
   * Every receipt of this session, for the Session Room to animate (SUP-1313).
   *
   * A projection and nothing more: one entry per receipt the node wrote, the span
   * name verbatim, and the typed attributes a sentence template may interpolate.
   * No sentence is composed here and none can be — the glossary that turns a span
   * name into English is `apps/dashboard/src/copy/product.ts`, and keeping it
   * there is what lets a wording change ship without moving the node image's
   * digest (SUP-1292).
   *
   * Served whether or not the session has anything else to say, and unlike the two
   * documents above it does **not** refuse before the first receipt: a stream of
   * no receipts is the honest answer to "what has happened", and the rail renders
   * the acts still ahead from it. A node with no session has no receipts, so the
   * two answers coincide without this having to raise.
   */
  receiptStream(now: Date = new Date()): SessionReceiptStream {
    return sessionReceiptStreamSchema.parse({
      version: '1',
      sessionId: this.live.sessionId,
      observedAt: now.toISOString(),
      receipts: this.projection.receipts.map((receipt) => this.#receipt(receipt)),
    });
  }

  /**
   * The sessions this node holds — the page a person lands on.
   *
   * One today, because one process is one session (`COHORT_SESSION_ID`), and a
   * list anyway: the receipt store is keyed by session and a surface built around
   * a single row would have to be rebuilt the first time a node outlives one.
   *
   * A node that has written no receipt reports no session rather than a session
   * with nothing in it, which is the same distinction `publicStatus` makes with a
   * status code: the console's empty state says what will put a row here, and a row
   * of zeroes would be a different claim.
   */
  sessions(now: Date = new Date()): SessionList {
    return sessionListSchema.parse({
      version: '1',
      observedAt: now.toISOString(),
      // A row per store this node holds, newest first, and none for a session
      // nothing has been written under yet: a session with no receipt is a store
      // that exists and an act that has not begun, and a row of zeroes would be a
      // different claim from an absent row (the same distinction `publicStatus`
      // makes with a status code).
      /* The agreements are read once for the whole list rather than once per row:
         this document is on the product surface's own poll (250 ms on a stand),
         and `live` builds an array each time it is asked. */
      sessions: (() => {
        const live = this.admitted.live(now.getTime());
        return this.recorders.sessions
          .filter((session) => session.projection.startedAt !== null)
          .map((session) => this.#summary(session, live));
      })(),
    });
  }

  /** One receipt, with the peer named as the officer-signed pack names it. */
  #receipt(receipt: ObservedReceipt): SessionReceipt {
    const peer = this.config.trust.peers.find((candidate) => candidate.hostname === receipt.hostname);
    return {
      spanId: receipt.spanId,
      name: receipt.name,
      at: receipt.at.toISOString(),
      // Absent for a hostname the pack does not approve: this organization has no
      // name for it, and the hostname is not one — identifiers are secondary on
      // this surface, and a row with a bare host in it would read as the content.
      ...optional('peer', peer?.displayName),
      ...optional('outcome', outcomeOf(receipt.outcome)),
      // Verbatim, in whichever spelling the span carried it: the reader
      // normalises `digest` and `attestation.digest` to the one stage, and a
      // stage this node does not publish a word for is still a stage a reader
      // can line up against the bundle (SUP-1363).
      ...optional('stage', receipt.stage),
      ...optional('schema', receipt.schema),
      ...optional('direction', receipt.direction),
    };
  }

  /**
   * This session, as a row of the sessions list.
   *
   * `end` is what the session produced and the counts are how its handshakes went,
   * which are two different facts: a session with three laboratories has three
   * outcomes and one result (CTO, 2026-12-29). The result is read off the message
   * that crossed, in the framing the egress gateway produced it in — a `range` or a
   * suppression marker — so nothing here re-bounds anything.
   *
   * The window is `startedAt` / `endedAt`, both read off receipts. How long the
   * session has been running is `observedAt - startedAt`, which the reader of this
   * document already has, so no duration is served.
   */
  #summary(session: SessionReceipts, live: readonly AdmittedExchange[]): SessionSummary {
    const { projection } = session;
    const outcomes = { admitted: 0, declined: 0, blocked: 0 };
    for (const outcome of projection.outcomes) {
      if (outcome.outcome === 'ADMITTED') outcomes.admitted += 1;
      else if (outcome.outcome === 'DECLINED') outcomes.declined += 1;
      else if (outcome.outcome === 'BLOCKED') outcomes.blocked += 1;
      // ERROR is deliberately in no bucket: a configuration fault is not a privacy
      // decision, and a column of three decisions must not report one (ADR-003).
    }
    return {
      id: session.sessionId,
      participants: this.#participants(projection),
      end: this.#endOf(session),
      outcomes,
      startedAt: (projection.startedAt ?? session.startedAt).toISOString(),
      ...optional('endedAt', this.#endedAt(projection)),
      ...optional('parametersHash', session.parametersHash),
      ...optional('stoppedAt', session.stoppedAt?.toISOString()),
      open: this.#openUnder(session.sessionId, live),
      /* The one row a stop is refused on, answered here rather than left for the
         409: the console draws the control where this says it would be carried
         out (ADR-010 §5.1). */
      stoppable: session.sessionId !== this.config.sessionId,
    };
  }

  /**
   * The agreements this node holds under one session, and how many runs they are
   * driving.
   *
   * The same join the stop performs (`ConsoleSessionsService.stop`): an agreement
   * is bound to a session by the id its caller announced in the hello, and the
   * registry says which store an exchange files in. Counted here rather than on
   * screen so that the confirmation an operator reads is the store the stop will
   * empty — and zero on a stopped session, because a stop closed them.
   */
  #openUnder(sessionId: string, live: readonly AdmittedExchange[]): { agreements: number; gateSessions: number } {
    const open = live.filter((agreement) => this.recorders.forExchange(agreement.exchangeHash).sessionId === sessionId);
    return {
      agreements: open.length,
      /* An agreement binds a gate session on its first message, so one nobody has
         sent a message on stops no run: the two numbers are the pair
         `SessionStopped.closed` reports and are counted the same way. */
      gateSessions: new Set(open.map((agreement) => agreement.sessionId).filter((id) => id !== undefined)).size,
    };
  }

  /**
   * What one session produced, in the framing it crossed in.
   *
   * Read off the `egress.message` receipt that carried the result out — the very
   * receipt {@link #endedAt} times — and not out of the results the agent holds:
   * that list is this process's own, so a node read after a restart reported
   * `none` for every session an earlier lifetime ran, beside a duration off the
   * receipts that was right (SUP-1451). The receipt carries the framing as
   * `egress.suppressed`, which is the gateway's own answer to whether the message
   * left as a band or as a suppression marker, so nothing here re-derives one.
   *
   * The agent's state is still the answer on the side that **received** a result:
   * a receipt is written when something leaves, so the sponsor's node has none
   * for the result that arrived, which is the same asymmetry `endedAt` has. A
   * received result belongs to the session its **exchange** belongs to, which is
   * the join `SessionRecorders` already answers. The last such result is the
   * session's end, because one exchange produces one result and a session that
   * produced two would be two rows a reader has to choose between.
   */
  #endOf(session: SessionReceipts): SessionSummary['end'] {
    const released = session.projection.receipts
      .filter((receipt) => receipt.name === 'egress.message' && receipt.schema === COHORT_RESULT)
      .at(-1);
    if (released !== undefined) return released.suppressed === true ? 'suppressed' : 'range';
    const received = this.#receivedBy(session.sessionId);
    return received === null ? 'none' : received.result.cohortSize.kind;
  }

  /** The last result this node took delivery of under one session, or `null`. */
  #receivedBy(sessionId: string): CrossedCohortResult | null {
    return (
      [...this.agent.results]
        .reverse()
        .find(
          (crossed) =>
            crossed.direction === 'in' &&
            this.recorders.forExchange(crossed.result.exchangeHash).sessionId === sessionId,
        ) ?? null
    );
  }

  /**
   * When this session reached its end: the `at` of the `egress.message` receipt
   * that carried the result out.
   *
   * Read off the receipt log rather than timed, like everything else on this
   * surface. Absent on a session that has produced no result, and absent on the
   * side that **received** one — a receipt is written when something leaves, so
   * the sponsor's node has nothing that times the arrival. The alternative, its
   * own last receipt, would be a window this node measured instead of observed.
   */
  #endedAt(projection: SessionProjection): string | undefined {
    return projection.receipts
      .filter((receipt) => receipt.name === 'egress.message' && receipt.schema === COHORT_RESULT)
      .at(-1)
      ?.at.toISOString();
  }

  /**
   * Who took part: this organization, and every peer a handshake of this session
   * reached — in the order the signed pack lists them.
   *
   * Not the approved peers: a pack approves organizations this session never
   * contacted, and a row that named them would say a laboratory took part in a
   * collaboration it was never asked about.
   */
  #participants(projection: SessionProjection): string[] {
    const contacted = new Set(projection.outcomes.map((outcome) => outcome.hostname));
    return [
      this.config.boundary.displayName,
      ...this.config.trust.peers.filter((peer) => contacted.has(peer.hostname)).map((peer) => peer.displayName),
    ];
  }

  /**
   * One peer the officer approved, before anything has been verified about it.
   *
   * The pack's own three facts — who the peer is, where it is and which cloud
   * build its evidence comes from — plus the role the officer's `entities.json`
   * gives that trust domain's agent. Both documents travel under this
   * organization's own signature (the entity set is one of the files the policy
   * set manifest hashes), so nothing here is a peer's word about itself, which
   * is exactly why it can be served at start-up: the Session Room draws the
   * laboratories a session is about to involve before a single handshake
   * (SUP-1352).
   *
   * What stays off it is everything a verification produces — the observed
   * digest, the signer binding, evidence freshness, a channel. Those are
   * `peerVerdicts`, where the node that actually checked them says so.
   */
  #approvedPeer(peer: PackPeer): ApprovedPeer {
    return {
      organization: peer.organization,
      displayName: peer.displayName,
      hostname: peer.hostname,
      cloudBuild: peer.cloudBuild,
      ...optional('role', peerRoleOf(this.boundary.engine.entityStore, peer.hostname)),
    };
  }

  #identity(): NodeIdentityView {
    const { boundary } = this.config;
    return {
      organization: this.config.organization,
      displayName: boundary.displayName,
      role: boundary.role,
      hostname: this.config.hostname,
      evidenceDigest: boundary.evidenceDigest,
      cloudBuild: boundary.cloudBuild,
      spiffeId: this.identity.spiffeId,
      dataset: boundary.datasetId === null ? null : { id: boundary.datasetId, synthetic: true },
    };
  }

  /**
   * The boundary, from the signed set the engine holds.
   *
   * Public because the Organization Console serves the same document on its
   * boundary page (SUP-1313): one reading of "which set is loaded" for the board
   * and the console, so the two cannot disagree about the meaning hash a peer
   * sees in the handshake.
   *
   * The rules are the `@summary` annotations the privacy officer signed, read off
   * the policies themselves, so the line on screen and the rule it describes
   * travel under one meaning hash. A policy with no annotation does not load, so
   * there is no case where a rule is on screen without one.
   */
  policyView(): NodePolicyView | undefined {
    /* The boundary in force is a fact about the **node**, not about one session:
       `policy.loaded` is written once at start-up, into the store that exists
       then, and a session opened later is not a session that loaded another set.
       So this reads the bootstrap projection whichever session is in force — the
       alternative was a console-started session reporting no boundary at all, and
       a boundary page that raised `no-policy` the moment an operator started
       something. */
    const observed = this.recorders.default.projection.policy;
    if (observed === null) return undefined;
    const set = this.boundary.engine.policySet;
    const rules: CedarRuleView[] = set.policies.map((policy) => ({
      id: policy.id,
      text: policy.summary,
      effect: policy.effect,
    }));
    return {
      hash: observed.hash,
      version: observed.version,
      signerKid: observed.signerKid,
      approvedBy: set.manifest.approvedBy,
      cedarLangVersion: observed.cedarLangVersion,
      rules,
    };
  }

  /**
   * What this node verified about one peer.
   *
   * Every attestation claim is this node's own observation of somebody else —
   * which is why it may be published, and why no node on the filmed board states
   * its own attestation: the card for an organization is filled from the verdict
   * another organization reached about it.
   */
  #verdict(peer: ObservedPeer): PeerVerdictView {
    const organization = this.config.trust.peers.find(
      (candidate) => candidate.hostname === peer.hostname,
    )?.organization;
    return {
      hostname: peer.hostname,
      ...optional('organization', organization),
      // The node's own verifier runs before it sends; a caller's verification is
      // the gate's, and the gate publishes its own half (SUP-1249).
      direction: 'outbound',
      ...optional('outcome', verdictOf(peer)),
      ...optional('stage', peer.stage),
      ...optional('reason', peer.reason),
      ...optional('tlsFingerprint', peer.tlsFingerprint),
      ...optional('observedDigest', peer.observedDigest),
      ...optional('approvedDigests', peer.approvedDigests),
      ...optional('cloudBuild', peer.cloudBuild),
      ...optional('signerHardwareBound', peer.signerHardwareBound),
      ...optional('bundleIssuedAt', peer.bundleIssuedAt),
      ...optional('evidenceFresh', peer.evidenceFresh),
      ...optional('identityHash', peer.identityHash),
      ...optional('policyHash', peer.policyHash),
      // Asked of the verifier rather than remembered: a channel that was
      // discarded is a channel this node no longer has, and the card says so.
      channelEstablished: this.verifier.channelFor(peer.hostname) !== null,
      at: peer.at.toISOString(),
    };
  }

  /**
   * The handshakes of this session.
   *
   * The Cedar half is joined to the outcome on `exchange.hash`, which both spans
   * carry, rather than on the order they were written in: the node contacts
   * several laboratories in one session and their evaluations interleave.
   */
  #handshakes(): HandshakeView[] {
    return this.projection.outcomes.map((outcome) => {
      const evaluations = this.projection.evaluationsFor(outcome.exchangeHash);
      // The decision of this side, not a probe: a probe is the counter-proposal
      // search asking what the boundary would require (ADR-003 item 4).
      const decisive = [...evaluations].reverse().find((evaluation) => evaluation.side !== 'responder-probe');
      return {
        peerHostname: outcome.hostname,
        // The requester's half is outbound, the responder's is inbound. The
        // dashboard's handshake panel is the peers this node contacted; a peer
        // that contacted it is on an organization card instead.
        direction: outcome.side === 'responder' ? ('inbound' as const) : ('outbound' as const),
        outcome: outcome.outcome as HandshakeView['outcome'],
        stage: outcome.stage,
        reason: outcome.reason,
        exchangeHash: outcome.exchangeHash,
        spanId: outcome.spanId,
        ...optional('cedar', decisive),
        // The policy that refused the offer is the determining policy of the
        // evaluation that refused it; with no determining policy there is nothing
        // to attribute the refusal to, and the offer is left off the screen
        // rather than attributed to the engine in general.
        ...optional(
          'counterProposal',
          outcome.counter === undefined || decisive?.policyIds[0] === undefined
            ? undefined
            : { ...outcome.counter, refusedBy: decisive.policyIds[0] },
        ),
        at: outcome.at.toISOString(),
      };
    });
  }

  /**
   * The private set intersection, from the receipts of the run and of the rounds
   * that crossed.
   *
   * A `psi.run` receipt is written when a run is over, so it is the `done`
   * state; before it, the `PsiRound` messages that crossed are what a side can
   * report, and they are `running`. How many rounds the protocol has comes from
   * the package the node runs, not from a number this file knows.
   *
   * A failed run is absent rather than rendered: the panel reports an exchange
   * and its result, and the design has no state for a run that stopped — the
   * receipt still records it, and `verify` is where that is read.
   */
  #assessment(): AgentAssessmentView | undefined {
    const assessment = this.agent.assessments.at(-1);
    return assessment === undefined ? undefined : assessmentViewOf(assessment);
  }

  /**
   * The cohort result of this session, as it crossed (SUP-1284).
   *
   * The bucket the gateway produced, on the side that released it and on the side that received
   * it. Copied out of the message and not recomputed: the exact count is bounded once, by the
   * gateway, and this is a view of what that produced.
   */
  #cohortResult(): CohortResultView | undefined {
    const crossed = this.agent.latestCohortResult();
    if (crossed === null) return undefined;
    const { result } = crossed;
    return {
      direction: crossed.direction,
      cohortSize: { ...result.cohortSize },
      dropoutFactor: result.dropoutFactor.map((entry) => ({
        criterionId: entry.criterionId,
        share: { ...entry.share },
      })),
      provenance: {
        policyHash: result.provenance.policyHash,
        ...optional('psiResultHash', result.provenance.psiResultHash),
        receiptSpanIds: [...result.provenance.receiptSpanIds],
      },
    };
  }

  #feasibility(): FeasibilityVerdictView | undefined {
    const verdict = this.agent.verdicts.at(-1);
    if (verdict === undefined) return undefined;
    return {
      studyId: verdict.studyId,
      verdict: verdict.verdict,
      ...optional('cohortSize', verdict.cohortSize),
      ...optional('suppressedBelow', verdict.suppressedBelow),
      dropout: verdict.dropout.map((entry) => ({ ...entry })),
    };
  }

  #psi(): PsiView | undefined {
    const run = this.projection.psi;
    const crossed = this.projection.crossings.filter((crossing) => crossing.schema === PSI_ROUND).length;
    if (run === null) {
      if (crossed === 0) return undefined;
      return {
        status: 'running',
        protocol: PSI_PROTOCOL,
        rounds: { completed: Math.min(crossed, PSI_ROUNDS), total: PSI_ROUNDS },
      };
    }
    if (run.failed) return undefined;
    return {
      status: 'done',
      protocol: run.protocol === '' ? PSI_PROTOCOL : run.protocol,
      ...optional('libraryVersion', run.libraryVersion),
      ...optional('side', run.side),
      // The run wrote its receipt, so every message of the exchange crossed.
      rounds: { completed: PSI_ROUNDS, total: PSI_ROUNDS },
      ...optional('selfSizeBucket', run.selfSizeBucket),
      ...optional('resultHash', run.resultHash),
    };
  }

  /**
   * The inside of the perimeter.
   *
   * Absent until the node has something inside it to report: the counts come from
   * its own spans and the conclusion, the assessment and the verdict from
   * `SessionStateService`, and none of them is invented while the agent has not run.
   *
   * One source for the agent's own state, not two. The conclusion is derived from the assessment
   * rather than stored beside it, so the line on screen cannot say something the decision does
   * not (SUP-1248).
   */
  #perimeter(): PerimeterNodeView | undefined {
    const inside = [...this.projection.inside.entries()]
      .filter(([, count]) => count > 0)
      .map(([kind, count]) => ({ kind, label: INSIDE_LABEL[kind], count }));
    const assessment = this.#assessment();
    const feasibility = this.#feasibility();
    const cohortResult = this.#cohortResult();
    const conclusion = this.agent.latestConclusionLine();
    const calls = this.projection.modelCalls;
    const matches = this.projection.psiMatches;
    if (
      inside.length === 0 &&
      conclusion === null &&
      matches === null &&
      feasibility === undefined &&
      cohortResult === undefined
    ) {
      return undefined;
    }
    return {
      inside,
      ...optional('agentConclusion', conclusion),
      ...optional('assessment', assessment),
      ...optional('feasibility', feasibility),
      // The answer the session produced, as the gateway let it out or as it arrived.
      ...optional('cohortResult', cohortResult),
      // The cardinality the intersection returned, which no receipt carries.
      ...optional('psiMatches', matches),
      // The model endpoint is reached over a verified confidential channel, and
      // its evidence signer is not hardware-bound. The screen says so, because
      // ADR-008 does not let that claim be rounded up.
      ...optional('modelCall', calls > 0 ? { calls, signerHardwareBound: false as const } : undefined),
    };
  }
}

/**
 * The agent's conclusion as a typed document.
 *
 * The latest of this session: one exchange per session in the storyboard, and the screen shows
 * what the node most recently decided rather than a list it would have to choose from.
 */
function assessmentViewOf(assessment: CohortAssessment): AgentAssessmentView {
  return {
    datasetId: assessment.datasetId,
    decision: assessment.decision,
    notesConsidered: assessment.notesConsidered,
    notesRead: assessment.notesRead,
    notesRefused: assessment.notesRefused,
    truncated: assessment.truncated,
    matchingCount: assessment.matchingCount,
    missingAttributeClasses: [...assessment.missingAttributeClasses],
    ...optional('labRequest', assessment.labRequest),
  };
}

/** The A2A message that carries one round, as `message.schema` names it. */
const PSI_ROUND: SchemaName = 'PsiRound';

/** The A2A message a session's answer crosses in, which is what ends the session. */
const COHORT_RESULT: SchemaName = 'CohortResult';

const INSIDE_LABEL = {
  note: 'Clinical notes read',
  'model-call': 'Model calls',
  'candidate-table': 'Candidate tables',
  'psi-round': 'PSI rounds',
} as const;

/**
 * The outcome a `handshake.outcome` receipt carries, as the published vocabulary
 * spells it, or `undefined`.
 *
 * Checked rather than cast: the span attribute is a string, and a value the
 * handshake vocabulary does not name would otherwise reach a screen keyed on it
 * as if the protocol had produced it.
 */
function outcomeOf(value: string | undefined): HandshakeOutcome | undefined {
  return value !== undefined && (HANDSHAKE_OUTCOMES as readonly string[]).includes(value)
    ? (value as HandshakeOutcome)
    : undefined;
}

const HANDSHAKE_OUTCOMES = ['ADMITTED', 'DECLINED', 'BLOCKED', 'ERROR'] as const;

/** A field is present or absent. `exactOptionalPropertyTypes` is off, so this is explicit. */
function optional<K extends string, V>(key: K, value: V | null | undefined): Record<K, V> | Record<string, never> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}
