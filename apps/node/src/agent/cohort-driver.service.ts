import type { AdmittedSession, DraftCohortResult } from '@cohort-agent/egress';
import {
  hexDigest,
  IDENTITY_PATH,
  isEnvironmentReason,
  type PackPeer,
  PeerVerifier,
  PinnedChannel,
  type PinnedChannelOptions,
} from '@cohort-agent/peer-attestation';
import type { CohortCriteria, ExchangeProposal, HandshakeDecision, SessionParameters } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { admittedSessionOf } from '../egress/admitted-session.js';
import { cohortHandleFor } from '../egress/cohort-handle.js';
import { EgressService } from '../egress/egress.service.js';
import { type InitiateArgs, OutboundHandshakeService } from '../handshake/outbound-handshake.service.js';
import { PsiRunGate } from '../psi/psi-run.gate.js';
import { type PsiRun, PsiSessionService } from '../psi/psi-session.service.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';
import { CHANNEL_OPTIONS, type ChannelOptionsFactory } from '../trust/trust.module.js';
import { ClinicAgentService } from './clinic-agent.service.js';
import type { CohortAssessment } from './contracts.js';
import { PharmaAgentService } from './pharma-agent.service.js';
import { SessionStateService } from './session-state.service.js';

/**
 * What drives a session on a real deployment (SUP-1269 decision, 2026-12-27).
 *
 * Measured on `cohort-dev`: nothing outside a Pod can reach `/internal/*` on a published cluster
 * space, and an unpublished space's hostname is not routable in-cluster. So the only thing that
 * can begin the first act is a decision the node makes itself — an officer-signed trigger in the
 * pack would put a runbook step inside a signed trust document, and an operator endpoint on the
 * gate would reopen the surface the gate exists to close.
 *
 * The mandate is the one the pack already carries, with no new parameter: a node that holds a
 * study brief is the requester, the peers it may talk to are the pack's peers, and where they are
 * and which digests are approved for them stay the pack's answer. On start the node waits until its
 * own gate and the peer's gate serve `/.well-known/cohort-agent/identity.json` — a deployment that
 * is not serving yet is a retry, not a failure — then initiates, and asks again for as long as the
 * window lasts while the refusal is the environment's rather than the peer's. Nothing about the
 * handshake is relaxed by being started here: the peer is attested first and the node evaluates its
 * own proposal against its own boundary before anything is sent.
 *
 * It is also where a cohort answer is carried back. The Clinic acknowledges a `CohortCriteria` at
 * once and reads its notes off the request (`InternalController`), so by the time there is
 * something to say the caller holds no open request — the answer therefore travels as a message of
 * its own, over a session the Clinic opens in the other direction, which is the same path it uses
 * to reach a laboratory.
 */
@Injectable()
export class CohortDriverService implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly #logger = new Logger(CohortDriverService.name);
  #opening: Promise<void> | null = null;
  #acting = false;
  #stopped = false;
  #readinessAttempts = 0;
  #handshakeAttempts = 0;

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(CHANNEL_OPTIONS) private readonly channelOptions: ChannelOptionsFactory,
    @Inject(PeerVerifier) private readonly verifier: PeerVerifier,
    @Inject(OutboundHandshakeService) private readonly handshake: OutboundHandshakeService,
    @Inject(EgressService) private readonly egress: EgressService,
    @Inject(ClinicAgentService) private readonly clinic: ClinicAgentService,
    @Inject(PsiSessionService) private readonly psi: PsiSessionService,
    @Inject(PsiRunGate) private readonly psiRunGate: PsiRunGate,
    @Inject(PharmaAgentService) private readonly pharma: PharmaAgentService,
    @Inject(SessionStateService) private readonly sessions: SessionStateService,
    // The registry and not a `SessionProjection`: every number this driver states about a run
    // belongs to the projection of the session that run's exchange is bound to, and an injected
    // projection can only ever be the bootstrap one (SUP-1434).
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
  ) {}

  /**
   * Start the opening act, if this node is the one that asks.
   *
   * Not awaited: a Pod must become ready whether or not its peers are published yet, and the
   * readiness probe answers on `/healthz` while this is still retrying. The promise is kept so
   * `openingAct` can be awaited by a suite and so shutdown can stop waiting on it.
   */
  onApplicationBootstrap(): void {
    if (!this.pharma.hasBrief) return;
    if (this.config.driver.autostart === false) return;
    void this.startOpeningAct();
  }

  /**
   * Start the opening act and keep the promise where shutdown can wait for it.
   *
   * The one way an act is started, so that every act is one shutdown waits on.
   * The console starts one too (SUP-1313), and a promise it held itself would be
   * a session abandoned mid-handshake when the Pod goes down — with the last
   * receipts of it never reaching the signed bundle, which is the one failure a
   * reader of that bundle could not account for.
   *
   * `run` is what an operator started: the id this node minted and the parameters
   * the session was signed with (ADR-010 §5.1). Without it this is the bootstrap
   * act — the signed brief, filed under `COHORT_SESSION_ID` — which is what a
   * deployment whose console nobody touches still runs.
   *
   * Overwriting the previous promise is safe because {@link acting} is what a
   * caller checks first: an act is in flight or it is not, and the settled one it
   * replaces has nothing left to wait for.
   */
  startOpeningAct(run?: SessionRun): Promise<void> {
    this.#opening = this.openingAct(run).then(
      () => undefined,
      (cause: unknown) => {
        this.#logger.error(`the opening act did not complete: ${messageOf(cause)}`);
      },
    );
    return this.#opening;
  }

  async onApplicationShutdown(): Promise<void> {
    this.#stopped = true;
    await this.#opening;
  }

  /** The act in flight, whoever started it; what shutdown waits on. */
  get opening(): Promise<void> | null {
    return this.#opening;
  }

  /**
   * How many times a readiness probe has asked an identity endpoint.
   *
   * A peer that is not serving yet is a retry rather than a failure, and "it retried" is not
   * something a log assertion should have to stand in for.
   */
  get readinessAttempts(): number {
    return this.#readinessAttempts;
  }

  /**
   * How many handshakes this driver has started, retries included — the opening act's and the
   * mid-arc ones alike.
   *
   * The same reason as above, for the other half of the wait: a refusal the environment produced is
   * asked again, and a suite has to be able to say so without reading logs (SUP-1279, SUP-1285).
   * One counter for both because a node is on one side of this or the other: the organization that
   * holds a study brief opens the act, and the one that answers it only ever handshakes mid-arc.
   */
  get handshakeAttempts(): number {
    return this.#handshakeAttempts;
  }

  /**
   * Put the study brief to each organization it names, one after another.
   *
   * The brief says whom it is addressed to and the pack says where those organizations are; a
   * driver that fanned out to every peer in the pack instead would put a question about the
   * Clinic's dataset to three laboratories that do not hold it, and would wait for each of them to
   * be published first.
   *
   * Sequential on purpose: each peer is a separate handshake over its own pinned channel, and the
   * first ADMITTED between two real nodes is what this issue is accepted on — a failure against
   * one peer must not stop the others, and each one's outcome is logged under its own name.
   */
  async openingAct(run?: SessionRun): Promise<readonly OpeningOutcome[]> {
    this.#acting = true;
    try {
      const outcomes: OpeningOutcome[] = [];
      // Whom this session asks: the operator's parameters where there are any, and
      // the signed brief's own otherwise (ADR-010 §5.1). Both lists are of peers
      // the pack names — the console refuses one that is not with a 422, and the
      // brief's are checked against the pack as they are used.
      const parameters = run?.parameters ?? this.pharma.parameters;
      for (const organization of parameters.peerOrganizations) {
        if (this.#stopped) break;
        /* An operator who stops a session stops the run (ADR-010 §5.1). Checked
           per peer rather than once, because a stop lands while this loop is on
           laboratory two: asking laboratory three afterwards would open a *new*
           exchange under a session whose rail already has its one end, which is
           what the stop closes. The tail of a step already running still files
           where it was bound, and that is the rule's own limit rather than a hole
           in it (CTO review of SUP-1403). */
        if (this.recorders.stopped(run?.sessionId)) {
          this.#logger.log(`${String(run?.sessionId)} was stopped by an operator; ${organization} is not asked`);
          break;
        }
        try {
          outcomes.push(await this.open(organization, run));
        } catch (cause) {
          this.#logger.error(`the opening act for ${organization} failed: ${messageOf(cause)}`);
          outcomes.push({ organization, stage: 'error', detail: messageOf(cause) });
        }
      }
      return outcomes;
    } finally {
      this.#acting = false;
    }
  }

  /**
   * Whether an opening act is running right now.
   *
   * One flag for both ways in — the bootstrap's and the console's (SUP-1313) — so
   * a console that offers "start a session" refuses a second act over the top of a
   * running one instead of driving the same brief against the same laboratories
   * twice. Read rather than derived from {@link opening}: a promise does not
   * report whether it has settled, and a caller that attached a handler to find
   * out would be told "running" for a tick after it had finished.
   */
  get acting(): boolean {
    return this.#acting;
  }

  /** Wait for the pair to be serving, handshake, and on ADMITTED send the criteria. */
  async open(peerOrganization: string, run?: SessionRun): Promise<OpeningOutcome> {
    const hostname = this.config.trust.peers.find((peer) => peer.organization === peerOrganization)?.hostname;
    if (hostname === undefined) {
      return { organization: peerOrganization, stage: 'error', detail: 'not a peer in this organization’s pack' };
    }

    // One window for the whole opening act against this peer. Waiting for a deployment to appear
    // and asking again after a refusal that says it is not there yet are the same wait, measured
    // from the same moment: a probe that passed on a host whose application was still booting has
    // spent none of it (SUP-1279).
    const deadline = Date.now() + this.config.driver.readinessTimeoutMs;

    const waitingOn = await this.#waitForIdentity([this.config.hostname, hostname], deadline);
    if (waitingOn !== null) {
      return {
        organization: peerOrganization,
        stage: 'readiness',
        detail: `no identity document became readable: ${waitingOn}`,
      };
    }

    const parameters = run?.parameters ?? this.pharma.parameters;
    const proposal = this.pharma.proposal(parameters);
    const decision = await this.#handshakeWithin(
      {
        peerOrganization,
        datasetId: this.pharma.brief.datasetId,
        proposal,
        /* The session this act is running, which reaches the responder in the
           hello so it files its half of this exchange under the same id
           (ADR-010 §5.1). Absent on the bootstrap act, whose id is
           `COHORT_SESSION_ID` and is not an id this node minted. */
        ...(run === undefined ? {} : { requesterSessionId: run.sessionId }),
      },
      hostname,
      deadline,
    );
    if (decision.outcome !== 'ADMITTED') {
      this.#logger.log(`${peerOrganization}: ${decision.outcome} at ${decision.stage}`);
      return { organization: peerOrganization, stage: 'handshake', decision };
    }

    const ownPolicyHash = this.#requesterPolicyHash(decision, { hostname, organization: peerOrganization });
    if (ownPolicyHash === undefined) {
      return { organization: peerOrganization, stage: 'handshake', decision };
    }

    const session = admittedSessionOf({
      decision,
      proposal,
      // The peer's own id, out of the identity document the verifier read during the handshake a
      // moment ago. Asked for rather than synthesised: the digest segment of a SPIFFE id is the
      // peer's deployment digest, and a placeholder there would be a value on a session that looks
      // like a fact and is not. The verdict is inside its cache window, so this costs no network.
      peerSpiffeId: await this.#spiffeIdOf(hostname),
      cohortHandle: cohortHandleFor(hexDigest(decision.exchangeHash)),
      // The hash this node's own engine evaluated **this exchange** under, not the
      // one the peer's decision answered with and not the one in force now: an
      // apply can land between the evaluation and here, and a session carrying the
      // new hash for a decision taken under the old one would let the gateway pass
      // a message the officer has since narrowed the boundary under (ADR-010 §4.2).
      policyHash: ownPolicyHash,
    });

    const criteria = this.pharma.criteriaFor(session.exchangeHash, parameters);
    const sent = await this.egress.sendToPeer({
      hostname,
      // The crossing belongs to the session this act is running (ADR-010 §5.1).
      receipts: this.recorders.forExchange(session.exchangeHash).receipts,
      request: {
        schema: 'CohortCriteria',
        envelope: dataEnvelope(`criteria-${session.exchangeHash}`, criteria),
        session,
      },
      // The purpose and the criterion ids are the requester's to declare: they are what opens the
      // exchange, and the responder's vocabulary for a later result is drawn from them (SUP-1244).
      vocabulary: {
        purposes: [criteria.purpose],
        criterionIds: criteria.criteria.map((criterion) => criterion.id),
        criterionValues: criterionValuesOf(criteria),
      },
    });
    if (sent.decision === 'reject') {
      return { organization: peerOrganization, stage: 'egress', detail: `${sent.rule}: ${sent.reason}`, decision };
    }
    this.#logger.log(`${peerOrganization}: ADMITTED, criteria sent for ${session.exchangeHash}`);
    return { organization: peerOrganization, stage: 'criteria-sent', decision, session, response: sent.response };
  }

  /**
   * Read the Clinic's notes for an admitted exchange and, when the Clinic can answer on its own,
   * carry the result back.
   *
   * Called off the request by `InternalController`, so nothing here is on a caller's clock. When
   * the agent concludes that a laboratory is needed the result is not this node's to send yet: the
   * cohort still depends on a PSI run with a laboratory (SUP-1246), and a result sent now would
   * answer a narrower question than the one that was asked.
   */
  async respondToCriteria(args: { criteria: CohortCriteria; session: AdmittedSession }): Promise<CohortAssessment> {
    try {
      return await this.#respond(args);
    } finally {
      // Whatever happened — answered, declined, no laboratory, a throw — the cohort's identifiers
      // are derived from the Clinic's own record references and do not outlive the run that needed
      // them. Only the PSI party ever saw them, and it is done.
      this.clinic.forgetCohort(args.criteria.exchangeHash);
    }
  }

  async #respond(args: { criteria: CohortCriteria; session: AdmittedSession }): Promise<CohortAssessment> {
    const assessment = await this.clinic.assess(args.criteria);
    this.sessions.recordAssessment(assessment);
    // How many notes stayed inside, for the perimeter frame of the node's own screen (SUP-1249).
    // No span counts them: `agent.tool.call` names a tool and two hashes, so the number is the
    // node's to state. Filed in the projection of the session this exchange belongs to, like every
    // span of the arc around it (ADR-010 §5.1): on a session an operator started from the console
    // the bootstrap projection is somebody else's frame, and the count would be missing from the
    // one holding the receipts it belongs to (SUP-1434).
    this.recorders.forExchange(args.session.exchangeHash).projection.countInside('note', assessment.notesRead);
    if (assessment.decision === 'needs-lab') {
      await this.#withLaboratory(args.session, assessment);
      return assessment;
    }
    if (assessment.decision !== 'answerable') {
      this.#logger.log(`${args.criteria.exchangeHash}: ${assessment.decision}; nothing is reported`);
      return assessment;
    }
    await this.#reportCohortResult(args.session, assessment, {
      count: assessment.matchingCount,
      citing: [],
    });
    return assessment;
  }

  /**
   * The laboratory leg: intersect this node's cohort with a laboratory's assay set (SUP-1246).
   *
   * The Clinic's records answer every criterion but one — the attribute class no note reports —
   * and a laboratory holds pseudonymous identifiers of the patients it has assayed for exactly
   * that. The cohort size Pharma asked for is therefore the size of the intersection, and private
   * set intersection is how it is computed without either side handing the other a list.
   *
   * The Clinic is the PSI client, so it is the side that learns the cardinality and the side that
   * reports it onward. Each round crosses as a `PsiRound` through the egress gateway, and the
   * result goes out as a `CohortResult` the gateway buckets or withholds — the intersection count
   * never leaves this node unbounded.
   *
   * A laboratory that declines or blocks is not a failure of the exchange: the Clinic goes on to
   * the next one the pack names. One that could not be reached is asked again first, while the
   * refusal is the environment's answer rather than its own (SUP-1285). What the Clinic does
   * **not** do, either way, is answer Pharma from its own records instead — that would answer a
   * narrower question than the one that was asked, which is the whole reason the decision was
   * `needs-lab`.
   *
   * **Every** laboratory the pack names is handshaked, in pack order, and not only the ones before
   * the first that answers (SUP-1282). The handshake is what the session is a record of: its
   * outcome and the reason for it are what the three storyboard scenes of architecture section 9
   * are — Lab A ADMITTED, Lab B DECLINED at the counter-proposal, Lab C BLOCKED at the digest —
   * and `verify` step 10 asserts all three are present with their reasons. A driver that stopped at
   * the first ADMITTED left Lab B and Lab C uncontacted, so those two scenes would have had to be
   * driven by hand during the recording.
   *
   * The **data** leg is still one laboratory's. The `LabRequest` and the two rounds go to the first
   * laboratory that is ADMITTED and completes a run, and no further: the cohort is the one thing in
   * this run derived from the Clinic's own record references, and handing a blinded copy of it to a
   * second laboratory that cannot change the answer would be an exchange with no question behind it.
   * So a second ADMITTED laboratory is handshaked, gets its outcome receipt, and is sent nothing —
   * its admitted session is left to expire. Exactly one `CohortResult` reaches Pharma, which is what
   * the session budget and a sponsor's one-verdict expectation both assume.
   *
   * Sequential, one handshake at a time (architecture 5.2b): each peer is a separate handshake over
   * its own pinned channel, the recording wants them to appear in the pack's order, and a failure
   * against one peer must not stop the others.
   *
   * **Every handshake first, then the data leg** (SUP-1277). The two passes below are one decision:
   * the storyboard's order is handshakes → exchange → result, and the board's act is derived from
   * what the session has done, so a run started between the first laboratory's outcome and the
   * second's would move the screen off the three outcomes before two of them exist. The cohort size
   * does not depend on the order — the leg still goes to the first laboratory that is ADMITTED and
   * completes a run — and an admitted session lives 15 minutes (`SESSION_LIFETIME_MS`), which three
   * handshakes do not come close to spending.
   */
  async #withLaboratory(inbound: AdmittedSession, assessment: CohortAssessment): Promise<void> {
    const identifiers = this.clinic.cohortIdentifiers(assessment.exchangeHash);
    if (identifiers === undefined || identifiers.length === 0) {
      this.#logger.warn(`${assessment.exchangeHash}: no cohort to intersect; nothing is reported`);
      return;
    }

    const proposal = this.#laboratoryProposal(inbound, assessment);
    const requester = trustDomainOf(inbound.peerSpiffeId);
    /* The session this arc is answering, which the laboratory legs below announce
       and which an operator of **this** organization may have stopped. A stopped
       session admits nothing new, so the pass stops with it (§5.1). */
    const sessionId = this.recorders.forExchange(inbound.exchangeHash).sessionId;

    // One: ask every laboratory, and send none of them anything. Each outcome receipt is written by
    // the handshake itself, with this peer's hostname and this exchange's hash on it, which is what
    // the session reports it by.
    const admitted: { peer: PackPeer; decision: HandshakeDecision }[] = [];
    for (const peer of this.config.trust.peers) {
      if (this.#stopped) break;
      // The laboratories are the peers that are not the organization that asked. True of every
      // pack in this demonstration; a deployment whose peers are of more than two kinds wants the
      // role in the pack rather than this rule, and `PackPeer` has no role field today.
      if (peer.hostname === requester || peer.hostname === this.config.hostname) continue;

      // A refusal the environment produced is asked again here too, on the opening act's terms and
      // inside the mid-arc window (SUP-1285). **Every** handshake of this pass gets that window,
      // and not only the ones before a laboratory has answered: once the pass runs ahead of the
      // data leg (SUP-1277) there is no result yet for a retry to delay — nothing is reported until
      // every laboratory has been asked — and each outcome here is both a scene the storyboard
      // films and a candidate for the leg, which falls to the next ADMITTED laboratory when the
      // first does not complete its run. A transient allowed to stand as one peer's answer would
      // cost either of those. The pass is bounded by one window per peer, which is what the opening
      // act spends on a pack of the same size.
      if (this.recorders.stopped(sessionId)) {
        this.#logger.log(`${sessionId} was stopped by an operator; ${peer.organization} is not asked`);
        break;
      }
      const deadline = Date.now() + this.config.driver.exchangeTimeoutMs;
      const decision = await this.#handshakeWithin(
        {
          peerOrganization: peer.organization,
          datasetId: assessment.datasetId,
          proposal,
          // The session this leg is part of: the one this node is **answering**,
          // read off the exchange the sponsor opened (ADR-010 §5.1). A laboratory
          // brought in mid-arc files its half under the requester's id, which is
          // what puts every participant of one session in one bundle. The default
          // resolves to `COHORT_SESSION_ID`, which `exchange()` leaves out of the
          // hello — so a bootstrap arc announces nothing, as before.
          requesterSessionId: sessionId,
        },
        peer.hostname,
        deadline,
      );
      if (decision.outcome !== 'ADMITTED') {
        this.#logger.log(`${peer.organization}: ${decision.outcome} at ${decision.stage} for the laboratory leg`);
        continue;
      }
      admitted.push({ peer, decision });
    }

    // Two: the data leg, to the first of them that answers. The chain each handshake presented is
    // still held — `presentedChain` keeps 64 entries, one per exchange *and peer*, and a pass of
    // this pack spends at most one per laboratory asked — and it is read back by peer as well as
    // by exchange, so the `LabRequest` carries the chain its own responder admitted. The proposal
    // is one document for all of them, so the hash is one value for all of them too: asked by hash
    // alone, every laboratory of this pass was answered with the last one's chain (SUP-1399).
    //
    // No window of its own: nothing here is a handshake, so there is no refusal of the kind
    // `#handshakeWithin` asks again about. A `LabRequest` or a `PsiRound` that does not get through
    // over an already admitted session comes back as `null`, and what that says is "this laboratory
    // did not answer" — which the loop already acts on by offering the leg to the next ADMITTED one,
    // over a session admitted a moment ago and good for 15 minutes (SUP-1285).
    let answered: PsiRun | null = null;
    for (const { peer, decision } of admitted) {
      if (this.#stopped) break;
      if (answered !== null) {
        this.#logger.log(
          `${peer.organization}: ADMITTED, and this exchange has its intersection; no lab request is sent`,
        );
        continue;
      }

      answered = await this.#intersectOver({ peer, decision, proposal, assessment, identifiers });
      if (answered !== null) this.#logger.log(`${assessment.exchangeHash}: ${peer.organization} answered the PSI run`);
    }

    if (answered === null) {
      this.#logger.warn(`${assessment.exchangeHash}: no laboratory completed a PSI run; nothing is reported`);
      return;
    }
    // The cardinality the intersection returned, for this node's own screen. No receipt carries
    // it — `psi.run` records its hash, because the number is what the egress gateway rounds and
    // thresholds before anything may carry it out (architecture 5.4) — so the side the protocol
    // gives it to is the side that has to state it (SUP-1284).
    // Same session as the arc it is part of, read off the exchange rather than the injected
    // bootstrap projection (SUP-1434): `sessionId` above is already that session.
    this.recorders.forSession(sessionId).projection.psiMatched(answered.cardinality);
    await this.#reportCohortResult(inbound, assessment, {
      count: answered.cardinality,
      psiResultHash: answered.resultHash,
      citing: [answered.receiptSpanId],
    });
  }

  /**
   * The one proposal every laboratory of this exchange is put, built once.
   *
   * The same proposal to each of them on purpose: the three outcomes of the storyboard are three
   * boundaries answering one question, and a proposal that differed per peer would make them three
   * different questions instead.
   */
  #laboratoryProposal(inbound: AdmittedSession, assessment: CohortAssessment): ExchangeProposal {
    return {
      // `range`, not `psi-cardinality`: an exchange's output kind is the kind of the *result*, and
      // the reference policies permit `aggregate` or `range` for one. The kind of the run is a
      // second decision over the same exchange — Cedar's `RunPsi`, taken by `PsiRunGate` in
      // `#intersectOver` — and an ALLOW on it is what puts `psi-cardinality` into the session the
      // gateway reads before it passes a `LabRequest` or a `PsiRound` (SUP-1274).
      outputKind: 'range',
      // The bounds the Clinic was itself held to. A laboratory leg that proposed a looser `k` than
      // the exchange it serves would be the Clinic asking for more room than it was given.
      minSampleSize: inbound.scope.minSampleSize,
      roundingWidth: inbound.scope.roundingWidth,
      attributeClasses: [assessment.labRequest?.attributeClass ?? ''],
      rawRecords: false,
      freeText: false,
      purpose: 'cohort-feasibility',
    };
  }

  /**
   * The data leg over one admitted laboratory session: put the `LabRequest` to it, run the protocol.
   *
   * `null` for every way this laboratory did not answer after admitting the exchange, because the
   * caller's next move is the same for all of them — offer the leg to the next ADMITTED laboratory.
   * Which way it was goes to the log.
   */
  async #intersectOver(args: {
    peer: { organization: string; hostname: string };
    decision: HandshakeDecision;
    proposal: ExchangeProposal;
    assessment: CohortAssessment;
    identifiers: readonly string[];
  }): Promise<PsiRun | null> {
    const { assessment, decision, identifiers, proposal } = args;
    const { hostname, organization } = args.peer;

    const chain = this.handshake.presentedChain(decision.exchangeHash, hostname);
    if (chain === undefined) {
      // Unreachable for a handshake this node just completed; a `LabRequest` without the chain the
      // responder admitted is refused by the gateway, so it is not sent at all.
      this.#logger.warn(`${organization}: the chain presented to it for this exchange is no longer held`);
      return null;
    }
    // The same entry the chain came out of, so this cannot be absent while the
    // chain is present: it is here because the value is needed and TypeScript
    // narrows one lookup at a time, not because it is a second condition.
    const ownPolicyHash = this.#requesterPolicyHash(decision, { hostname, organization });
    if (ownPolicyHash === undefined) return null;

    const admitted = admittedSessionOf({
      decision,
      proposal,
      peerSpiffeId: await this.#spiffeIdOf(hostname),
      cohortHandle: cohortHandleFor(hexDigest(decision.exchangeHash)),
      // The hash this node's own engine evaluated **this exchange** under, not the
      // one the peer's decision answered with and not the one in force now: an
      // apply can land between the evaluation and here, and a session carrying the
      // new hash for a decision taken under the old one would let the gateway pass
      // a message the officer has since narrowed the boundary under (ADR-010 §4.2).
      policyHash: ownPolicyHash,
      // The chain the laboratory admitted a moment ago, which is what its gateway compares the
      // `LabRequest`'s against.
      passportChain: chain,
    });

    // The Clinic's own boundary decides the run before the `LabRequest` leaves, because that
    // message exists only to stand a responder up for it. A DECLINED is this organization refusing
    // itself, so the laboratory is never contacted and the Clinic tries the next one.
    const run = await this.psiRunGate.admit({ session: admitted, side: 'requester' });
    if (run.outcome !== 'ADMITTED') {
      this.#logger.warn(`${organization}: this node's boundary does not permit a PSI run: ${run.reason}`);
      return null;
    }
    const session = run.session;

    const request = this.clinic.labRequestFor(assessment, {
      exchangeHash: session.exchangeHash,
      cohortHandle: session.cohortHandle ?? cohortHandleFor(session.exchangeHash),
      passportChain: chain,
    });
    const sent = await this.egress.sendToPeer({
      hostname,
      receipts: this.recorders.forExchange(admitted.exchangeHash).receipts,
      request: {
        schema: 'LabRequest',
        envelope: dataEnvelope(`lab-${session.exchangeHash}`, request),
        session,
      },
      vocabulary: { attributeClasses: [request.attributeClass] },
    });
    if (sent.decision === 'reject') {
      this.#logger.warn(`${organization}: the gateway refused the lab request: ${sent.rule} — ${sent.reason}`);
      return null;
    }
    if (!accepted(sent.response)) {
      this.#logger.log(`${organization}: the lab request was not accepted; no responder stands up`);
      return null;
    }

    try {
      // No `peerSetSize`: a laboratory's set size is not something the Clinic is told, and passing
      // its own in that slot would hide the larger side of the session from the SUP-1239 guard
      // rather than inform it.
      return await this.psi.run({ hostname, session, identifiers });
    } catch (cause) {
      this.#logger.warn(`${organization}: the PSI run did not complete: ${messageOf(cause)}`);
      return null;
    }
  }

  /**
   * The Clinic's own answer, as a message of its own.
   *
   * It goes out over a session the Clinic opens to the requester's organization, because the
   * request the criteria arrived on was acknowledged long before there was anything to say. The
   * exact count goes in as a draft and the egress gateway is what turns it into a bucket of the
   * admitted width or a suppression marker below the admitted `k` — the node does not round it
   * first, or a second place could get it wrong and the gateway's receipt would describe a number
   * it did not produce.
   */
  async #reportCohortResult(
    inbound: AdmittedSession,
    assessment: CohortAssessment,
    cohort: { count: number; psiResultHash?: string; citing: readonly string[] },
  ): Promise<void> {
    const organization = this.config.trust.peers.find(
      (peer) => peer.hostname === trustDomainOf(inbound.peerSpiffeId),
    )?.organization;
    const hostname = trustDomainOf(inbound.peerSpiffeId);
    if (organization === undefined) {
      this.#logger.warn(`no peer of this pack answers on ${hostname}; the result has nowhere to go`);
      return;
    }
    /* And not into a session an operator ended here: the crossing would be an
       `egress.message` after `session.stopped` (§5.1). The sponsor refuses the
       handshake for it anyway — a responder will not open a stopped session — so
       this is the same answer reached one round earlier and without a receipt. */
    if (this.recorders.stopped(this.recorders.forExchange(inbound.exchangeHash).sessionId)) {
      this.#logger.log(`the session of ${inbound.exchangeHash} was stopped by an operator; the result is not sent`);
      return;
    }

    const proposal: ExchangeProposal = {
      outputKind: 'range',
      minSampleSize: inbound.scope.minSampleSize,
      roundingWidth: inbound.scope.roundingWidth,
      attributeClasses: [...inbound.scope.attributeClasses],
      rawRecords: false,
      freeText: false,
      purpose: 'cohort-feasibility',
    };
    // The last leg of the arc, and the one the whole run is addressed to: the conclusion is reached,
    // the receipts are written, and this is what carries it to the screen that asked. So a refusal
    // the environment produced is asked again inside the mid-arc window rather than taken as the
    // end of the exchange — on `cohort-dev` a `pin.transport` here left the Clinic holding a result
    // it never delivered, and the only thing that moved it was restarting the sponsor (SUP-1285).
    const decision = await this.#handshakeWithin(
      {
        peerOrganization: organization,
        datasetId: assessment.datasetId,
        proposal,
        // The result travels back inside the session it answers, so the sponsor
        // files the crossing it receives under the id it asked under
        // (ADR-010 §5.1). Read off the inbound exchange, like the laboratory leg.
        requesterSessionId: this.recorders.forExchange(inbound.exchangeHash).sessionId,
      },
      hostname,
      Date.now() + this.config.driver.exchangeTimeoutMs,
    );
    if (decision.outcome !== 'ADMITTED') {
      this.#logger.warn(`${organization} answered ${decision.outcome} to the result's own handshake`);
      return;
    }
    const ownPolicyHash = this.#requesterPolicyHash(decision, { hostname, organization });
    if (ownPolicyHash === undefined) return;

    const outbound = admittedSessionOf({
      decision,
      proposal,
      peerSpiffeId: inbound.peerSpiffeId,
      cohortHandle: inbound.cohortHandle ?? cohortHandleFor(inbound.exchangeHash),
      // The hash this node's own engine evaluated **this exchange** under, not the
      // one the peer's decision answered with and not the one in force now: an
      // apply can land between the evaluation and here, and a session carrying the
      // new hash for a decision taken under the old one would let the gateway pass
      // a message the officer has since narrowed the boundary under (ADR-010 §4.2).
      policyHash: ownPolicyHash,
    });
    const draft: DraftCohortResult = {
      messageType: 'CohortResult',
      exchangeHash: outbound.exchangeHash,
      cohortHandle: outbound.cohortHandle ?? cohortHandleFor(outbound.exchangeHash),
      cohortSize: { kind: 'count', n: cohort.count },
      dropoutFactor: assessment.dropout.map((entry) => ({
        criterionId: entry.criterionId,
        share: { kind: 'exact', value: entry.share },
      })),
      // The steps the number came out of: `agent.conclusion` always, and `psi.run` as well when a
      // laboratory supplied the attribute class the Clinic's own records did not — which is what a
      // reader checking this result is pointed at (ADR-006 verify steps 7 and 8).
      provenance: {
        ...(cohort.psiResultHash === undefined ? {} : { psiResultHash: cohort.psiResultHash }),
        policyHash: outbound.policyHash,
        receiptSpanIds: [assessment.conclusionSpanId, ...cohort.citing],
      },
    };
    const sent = await this.egress.sendToPeer({
      hostname,
      receipts: this.recorders.forExchange(outbound.exchangeHash).receipts,
      request: {
        schema: 'CohortResult',
        envelope: dataEnvelope(`result-${outbound.exchangeHash}`, draft),
        session: outbound,
        // One result per exchange, which is what this path sends: the Clinic answers an exchange
        // once and then the session is spent. It is **not** the session budget of ADR-004 item 7 —
        // three results per passport chain and ten per requester and day (Q13) — which has no
        // counter in `apps/node` yet and is where this argument will come from.
        budget: { remainingForChain: 1, remainingForDay: 1 },
      },
      vocabulary: { criterionIds: assessment.dropout.map((entry) => entry.criterionId) },
    });
    if (sent.decision === 'reject') {
      this.#logger.warn(`the egress gateway refused the cohort result: ${sent.rule} — ${sent.reason}`);
      return;
    }
    // What actually crossed, which is the gateway's payload and not the draft above: the bucket of
    // the admitted width, or the suppression marker below the admitted `k`. Kept so this node's
    // own screen can show the answer it released (SUP-1284).
    if (sent.payload.messageType === 'CohortResult') {
      this.sessions.recordCohortResult('out', sent.payload);
    }
  }

  /**
   * Wait until every host serves its identity document.
   *
   * **Not** `/.well-known/swarm-evidence`, which is where this probe started and what SUP-1279 was
   * filed on: that path is answered by the platform ingress in front of the application, so it
   * keeps answering while the cluster space is unpublished and while the application behind it is
   * not serving at all. It was therefore true almost immediately and said nothing about whether a
   * handshake could succeed — measured on `cohort-dev`, where a peer answered evidence with 200 and
   * `identity.json` with 404 in the same second.
   *
   * `/.well-known/cohort-agent/identity.json` is this application's own document, served by the
   * node's own gate out of keys that never leave `node`, so it cannot be answered by anything in
   * front of it: the gate 503s until `node` has published one and the ingress 404s until the gate
   * is there. That is the fact "this host can be handshaked with", and it is the one the verifier
   * fetches a moment later anyway.
   *
   * Only readability, not verification: `PeerVerifier` is what checks a document, inside the
   * handshake. What this answers is "is the deployment serving yet", and a host that is not is a
   * retry rather than a refusal.
   */
  async #waitForIdentity(hostnames: readonly string[], deadline: number): Promise<string | null> {
    const pending = new Map(hostnames.map((hostname) => [hostname, 'not asked yet']));
    while (pending.size > 0) {
      if (this.#stopped) return 'the node is shutting down';
      for (const hostname of [...pending.keys()]) {
        const seen = await this.#identityReadable(hostname);
        if (seen === null) pending.delete(hostname);
        else pending.set(hostname, seen);
      }
      if (pending.size === 0) break;
      const waitingOn = [...pending].map(([hostname, seen]) => `${hostname} (${seen})`).join(', ');
      if (Date.now() >= deadline) {
        this.#logger.warn(`no identity document within the readiness window: ${waitingOn}`);
        return waitingOn;
      }
      this.#logger.log(`waiting for an identity document on ${waitingOn}`);
      await sleep(this.config.driver.readinessIntervalMs);
    }
    return null;
  }

  /**
   * Initiate, and ask again while the refusal is the environment's answer rather than the peer's.
   *
   * A readiness probe can only be true of a moment, and a pair of deployments on a real cloud comes
   * up in whatever order the platform publishes them. Without this, a node that lost that race was
   * idle for the life of its Pod: `openingAct` walks the brief's peers once, `open` returns the
   * BLOCKED decision, and nothing re-arms it — and on a published cluster space there is no way to
   * restart that Pod short of a marketplace round trip that re-rolls the same dice (SUP-1279).
   *
   * What is asked again is exactly `ENVIRONMENT_REASONS`: a refusal a cloud produces around a
   * deployment that is coming up and does not produce a few seconds later — a connection that was
   * refused, a well-known path that is not being served, or evidence the platform has not re-signed
   * since the cluster space was published again. None of those is a statement about the peer, and
   * every run SUP-1279 and SUP-1281 measured ended on one of them. A DECLINED from either boundary
   * engine, a digest the officer has not approved, an identity document that does not verify, a
   * rotated TLS leaf and evidence dated in the future are the opposite — they are the peer's own
   * answer, they are what this handshake exists to produce, and they stay final however much window
   * is left.
   *
   * The channel is discarded between attempts, so each one restarts from the TLS step. A peer whose
   * Pod came up between two attempts terminates TLS on a leaf of its own, and a retry that kept the
   * pin from before would read that as `pin.leaf-changed` — a refusal about the peer — rather than
   * as the deployment it was waiting for.
   *
   * Every handshake this node makes goes through here, not only the opening act's: a `LabRequest`
   * leg and the session a `CohortResult` travels back over are refused by the same cloud for the
   * same reasons, and a node that took one of those as final sat on a conclusion it could not
   * deliver until the sponsor was restarted (SUP-1285). The *window* is the caller's — `deadline` —
   * because what waits on each of them differs; what may be asked again does not.
   *
   * The first attempt is always made: a `deadline` already passed means exactly one, which is how a
   * caller says "take whatever this comes back with".
   */
  async #handshakeWithin(args: InitiateArgs, hostname: string, deadline: number): Promise<HandshakeDecision> {
    this.#handshakeAttempts += 1;
    let decision = await this.handshake.initiate(args);
    while (decision.outcome !== 'ADMITTED' && isEnvironmentReason(decision.reason)) {
      if (this.#stopped || Date.now() >= deadline) break;
      this.#logger.log(
        `${args.peerOrganization}: ${decision.outcome} at ${decision.stage} — ${decision.reason}; asking again`,
      );
      await sleep(this.config.driver.readinessIntervalMs);
      if (this.#stopped) break;
      await this.verifier.discard(hostname);
      this.#handshakeAttempts += 1;
      decision = await this.handshake.initiate(args);
    }
    return decision;
  }

  /**
   * The meaning hash this node's own engine evaluated an exchange under
   * (ADR-010 §4.2), or `undefined`.
   *
   * **No fallback**, and that is the decision. The key is `decision.exchangeHash`,
   * which is a value the *responder* echoed back and which nothing compares with
   * the digest this node computed; falling back to the hash in force would mean a
   * peer that echoed any other well-formed digest got a session whose boundary can
   * never have changed, and the egress rule this exists for could never refuse a
   * thing. A miss is therefore a session this node will not build — the same
   * direction `presentedChain` already fails in, which is keyed on the same entry.
   *
   * **The peer is part of the key** (SUP-1399): one pass puts the same exchange to
   * every laboratory the pack names, so the hash alone identifies the exchange and
   * not the leg. Asking with the hostname is what makes this the hash *this* leg
   * was evaluated under, and it is the same lookup `presentedChain` makes a line
   * or two above wherever both are used.
   *
   * Reachable in normal running only for an exchange this node did not put to this
   * peer, and every session this driver builds is built in the lines after the
   * handshake that produced it.
   */
  #requesterPolicyHash(
    decision: HandshakeDecision,
    peer: { readonly hostname: string; readonly organization: string },
  ): string | undefined {
    const own = this.handshake.requesterPolicyHash(decision.exchangeHash, peer.hostname);
    if (own === undefined) {
      this.#logger.warn(
        `${peer.organization}: no boundary of this node's own is held for the exchange its answer names on ${peer.hostname}, so no session is opened on it`,
      );
    }
    return own;
  }

  /**
   * The SPIFFE id in a peer's identity document, as this node's verifier observed it.
   *
   * Falls back to the trust domain alone when the verdict is not to hand — which is what the
   * session actually compares (`PsiSessionService` reads the trust domain out of it, and the trust
   * domain *is* the evidence hostname, architecture 1.2) — rather than inventing a digest.
   */
  async #spiffeIdOf(hostname: string): Promise<string> {
    const verdict = await this.verifier.verifyPeer(hostname);
    if (verdict.outcome === 'VERIFIED') return verdict.peer.identity.spiffeId;
    this.#logger.warn(`${hostname} has no verified identity document to take a SPIFFE id from`);
    return `spiffe://${hostname}/cohort-agent/node/${'0'.repeat(12)}`;
  }

  /**
   * One probe: `null` when the document is being served, and what was seen instead when it is not.
   *
   * What was seen is carried rather than dropped because this probe now gates the whole opening
   * act. A 403 or a redirect on this path is an auth proxy in front of a document that is meant to
   * be unauthenticated — measured on `cohort-dev` and the reason the chart excludes it
   * (`IdentityController`) — and it will not resolve itself, so an operator reading a node that is
   * waiting has to be able to tell it from a peer that is simply not published yet.
   */
  async #identityReadable(hostname: string): Promise<string | null> {
    this.#readinessAttempts += 1;
    const channel = new PinnedChannel({ hostname, ...this.channelOptions(hostname) } as PinnedChannelOptions);
    try {
      const response = await channel.fetch(`${channel.origin}${IDENTITY_PATH}`, {
        headers: { accept: 'application/json' },
      });
      return response.ok ? null : `answered ${response.status}`;
    } catch (cause) {
      return messageOf(cause);
    } finally {
      await channel.close();
    }
  }
}

/**
 * A session an operator started, as the act runs it (ADR-010 §5.1).
 *
 * The id this node minted and signed `sessions/<id>.json` for, and the parameters
 * that document carries. Both travel together because both are load-bearing: the
 * id is what every participant files its receipts under, and the parameters are
 * what the act is actually run with — a run that took the id and the brief's
 * parameters would be a session whose signed document describes something else.
 */
export interface SessionRun {
  readonly sessionId: string;
  readonly parameters: SessionParameters;
}

/** What one peer's opening act came to. */
export interface OpeningOutcome {
  readonly organization: string;
  readonly stage: 'readiness' | 'handshake' | 'egress' | 'criteria-sent' | 'error';
  readonly decision?: HandshakeDecision;
  readonly session?: AdmittedSession;
  readonly response?: unknown;
  readonly detail?: string;
}

/** The A2A envelope a boundary message travels in: one DataPart, nothing else. */
export function dataEnvelope(messageId: string, payload: unknown): unknown {
  return { kind: 'message', messageId, role: 'agent', parts: [{ kind: 'data', data: payload }] };
}

function trustDomainOf(spiffeId: string): string {
  return /^spiffe:\/\/([^/]+)\//.exec(spiffeId)?.[1] ?? '';
}

/**
 * Every enum value the criteria name, so the string rule admits exactly those and nothing else.
 *
 * A criterion's value is the requester's declaration, like the criterion id itself; collecting it
 * here is what keeps the gateway's vocabulary the *admitted* one rather than a node-wide list.
 */
function criterionValuesOf(criteria: CohortCriteria): string[] {
  const values = new Set<string>();
  for (const criterion of criteria.criteria) {
    if (typeof criterion.value === 'string') values.add(criterion.value);
    else if (Array.isArray(criterion.value)) for (const value of criterion.value) values.add(value);
  }
  return [...values];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Whether a peer acknowledged a message rather than refusing it by role. */
function accepted(response: unknown): boolean {
  return response !== null && typeof response === 'object' && (response as { accepted?: unknown }).accepted === true;
}
