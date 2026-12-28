import { type ObservedPeer, PeerVerifier, verdictOf } from '@cohort-agent/peer-attestation';
import { PSI_PROTOCOL, PSI_ROUNDS } from '@cohort-agent/psi';
import {
  type AgentAssessmentView,
  type CedarRuleView,
  type CohortResultView,
  type FeasibilityVerdictView,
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
} from '@cohort-agent/schemas';
import { Inject, Injectable } from '@nestjs/common';
import type { CohortAssessment } from '../agent/contracts.js';
import { SessionStateService } from '../agent/session-state.service.js';
import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { SessionProjection } from './session-projection.service.js';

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
    @Inject(SessionProjection) private readonly projection: SessionProjection,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
    @Inject(PeerVerifier) private readonly verifier: PeerVerifier,
    // The agent's own session state. The perimeter's conclusion, assessment and verdict are the
    // node telling its screen what it decided, which no receipt carries (SUP-1248).
    @Inject(SessionStateService) private readonly agent: SessionStateService,
  ) {}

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
      sessionId: this.config.sessionId,
      startedAt: startedAt.toISOString(),
      observedAt: now.toISOString(),
      identity: this.#identity(),
      ...optional('policy', this.#policy()),
      approvedPeers: this.config.peers.map((peer) => ({
        organization: peer.organization,
        displayName: peer.displayName,
        hostname: peer.hostname,
        cloudBuild: peer.cloudBuild,
      })),
      peerVerdicts: this.projection.peers.map((peer) => this.#verdict(peer)),
      handshakes: this.#handshakes(),
      crossings: [...this.projection.crossings],
      ...optional('psi', this.#psi()),
    });
  }

  /** The public document plus the inside of the perimeter. Localhost only. */
  session(now: Date = new Date()): NodeSessionState {
    return nodeSessionSchema.parse({
      ...this.publicStatus(now),
      ...optional('perimeter', this.#perimeter()),
    });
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
   * The rules are the `@summary` annotations the privacy officer signed, read off
   * the policies themselves, so the line on screen and the rule it describes
   * travel under one meaning hash. A policy with no annotation does not load, so
   * there is no case where a rule is on screen without one.
   */
  #policy(): NodePolicyView | undefined {
    const observed = this.projection.policy;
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
    const organization = this.config.peers.find((candidate) => candidate.hostname === peer.hostname)?.organization;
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

const INSIDE_LABEL = {
  note: 'Clinical notes read',
  'model-call': 'Model calls',
  'candidate-table': 'Candidate tables',
  'psi-round': 'PSI rounds',
} as const;

/** A field is present or absent. `exactOptionalPropertyTypes` is off, so this is explicit. */
function optional<K extends string, V>(key: K, value: V | null | undefined): Record<K, V> | Record<string, never> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}
