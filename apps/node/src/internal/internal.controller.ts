import type { IdentityDocument } from '@cohort-agent/peer-attestation';
import type { AppliedTrust, CohortCriteria, CohortResult, LabRequest, SchemaName } from '@cohort-agent/schemas';
import {
  type HandshakeDecision,
  inspectEnvelope,
  internalInitiateSchema,
  type NodeSessionState,
  type PublicNodeStatus,
  SCHEMA_NAMES,
  type SessionReceiptStream,
  sharedValidator,
} from '@cohort-agent/schemas';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Post,
} from '@nestjs/common';

import { CohortDriverService } from '../agent/cohort-driver.service.js';
import { PharmaAgentService } from '../agent/pharma-agent.service.js';
import { SessionStateService } from '../agent/session-state.service.js';
import { RequiresRole } from '../auth/require-role.decorator.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { admittedSessionOf } from '../egress/admitted-session.js';
import { cohortHandleFor } from '../egress/cohort-handle.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { InboundHandshakeService } from '../handshake/inbound-handshake.service.js';
import { OutboundHandshakeService } from '../handshake/outbound-handshake.service.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { NoIdentifierSetError, PsiSessionService } from '../psi/psi-session.service.js';
import { NoSessionYet, SessionViewService } from '../session/session-view.service.js';
import { AppliedTrustService } from '../state/applied-trust.service.js';

/**
 * Why a refusal is an enum.
 *
 * The gate relays whatever this returns straight back to the caller, so an answer from
 * `/internal/a2a` crosses the boundary just as surely as a message does. It is not an application
 * message — the typed answer to a `CohortCriteria` is a later `CohortResult` through the egress
 * gateway — so it carries nothing but the exchange it is about, the schema it accepted, and, when
 * it refused, one of these reasons. There is no field here a sentence could go in.
 *
 * `not-admitted` is deliberately one reason for every way of not matching an agreement: an
 * exchange nobody admitted, one admitted for another peer, and one on another session are three
 * different facts about this node, and three texts would let any admitted organization probe
 * which exchanges are live here (the same reasoning as `PsiSessionService`'s single binding
 * refusal). The log says which it was.
 *
 * `not-accepted-by-this-role` is the other kind of answer and is **only** that kind: a statement
 * about what this organization is, not about the message. It is reached once the message has been
 * held to an agreement and the answer is that this organization holds notes rather than
 * identifiers, or no study brief — nothing a caller learns from it is about which exchanges or
 * cohorts are live here. Every refusal that is a binding failure is `not-admitted`, including the
 * ones a role would be a false answer to (SUP-1409).
 */
export const A2A_REFUSALS = [
  'envelope-data-parts-only',
  'unknown-message-type',
  'schema-validation',
  'not-admitted',
  'not-accepted-by-this-role',
  'no-dataset',
  'agent-error',
] as const;
export type A2aRefusal = (typeof A2A_REFUSALS)[number];

export type A2aAcknowledgement =
  | { accepted: true; exchangeHash: string; schema: SchemaName }
  | { accepted: false; exchangeHash: string; reason: A2aRefusal };

/** What the gate establishes about a caller before it forwards anything. */
interface GateSession {
  readonly id?: string;
  readonly callerHost?: string;
}

/**
 * The node's localhost surface. Only the gate, which shares the Pod, can reach
 * it: `node` binds 127.0.0.1 and the Ingress points at `gate`
 * (architecture 1.1).
 *
 * Everything here therefore assumes the caller has already been attested; the
 * gate is the component whose one job is to make that true. The one exception is
 * `GET /internal/identity`, which is how the gate obtains the document it
 * publishes — the keys that document names live in this process and nowhere else.
 */
@Controller('internal')
export class InternalController {
  readonly #logger = new Logger(InternalController.name);

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(InboundHandshakeService) private readonly inbound: InboundHandshakeService,
    @Inject(OutboundHandshakeService) private readonly outbound: OutboundHandshakeService,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
    @Inject(PsiSessionService) private readonly psi: PsiSessionService,
    @Inject(AdmittedExchangeStore) private readonly admitted: AdmittedExchangeStore,
    @Inject(CohortDriverService) private readonly driver: CohortDriverService,
    @Inject(PharmaAgentService) private readonly pharma: PharmaAgentService,
    // The agent's own session state, which the view below reads for the perimeter.
    @Inject(SessionStateService) private readonly agentSessions: SessionStateService,
    @Inject(SessionViewService) private readonly sessions: SessionViewService,
    @Inject(AppliedTrustService) private readonly applied: AppliedTrustService,
  ) {}

  @Get('identity')
  identityDocument(): IdentityDocument {
    return this.identity.document;
  }

  /**
   * The applied trust section, for this Pod's own gate (ADR-010 §4.4).
   *
   * The gate verifies callers against the trust in force, and the trust in force
   * moves when an officer applies a change here. It is **pulled** rather than
   * pushed, on every hello and every `/a2a` request, cached for a second and
   * revalidated by `generation`: the gate binds `0.0.0.0` as the Ingress target,
   * so any route on it is public, and an endpoint there that took "replace your
   * trust" or "close these sessions" would be a public primitive for dropping
   * another peer's sessions. This direction is the one the gate already calls in.
   *
   * It carries **no token**, and that is deliberate rather than an oversight: it
   * is not under `/internal/console` or `/internal/session`, which are a person's
   * surfaces and are behind the login (§1.5). This one is the Pod's own, like
   * `/internal/identity` and `/internal/exchange` beside it — the gate holds no
   * human token and there is no role it could present. What keeps it off the
   * network is what keeps those off it: `node` binds 127.0.0.1, the Ingress
   * points at `gate`, and `console-endpoints.e2e.spec.ts` asserts the 404.
   *
   * 404 on a deployment whose pack names no identity provider: it applies nothing,
   * so there is no generation to serve, and the gate then keeps serving from the
   * mounted pack — which is generation 0 and therefore never wider than what was
   * applied.
   */
  @Get('trust/applied')
  @Header('cache-control', 'no-store')
  appliedTrust(): AppliedTrust {
    if (!this.applied.durable) {
      throw new HttpException(
        {
          status: 'no-applied-trust',
          reason: 'this organization pack names no trust.identityProvider, so this node applies no trust generation',
        },
        HttpStatus.NOT_FOUND,
      );
    }
    return this.applied.document();
  }

  /**
   * This node's whole session state, for the dashboard container of this Pod
   * (SUP-1249).
   *
   * Localhost, like everything else here, and deliberately so: it carries the
   * inside of the perimeter — what the agent read and what it concluded — which
   * is served to the organization's own screen and to nothing else. What a peer
   * may see is `GET /internal/public-status`, which the gate publishes.
   *
   * Behind the login since ADR-010 §1.5, `viewer` included: it is the Session
   * Room's own document, and the Session Room is on the board hostname. The gate
   * routes nothing here either way — the 404 is asserted end to end — so the role
   * is about who in the organization may open the screen, not about the network.
   */
  @Get('session')
  @RequiresRole('viewer')
  session(): NodeSessionState {
    return this.#orNoSession(() => this.sessions.session());
  }

  /**
   * Every receipt of this session, in one stable order (SUP-1313).
   *
   * What the Session Room animates. A pure projection of the receipts this node
   * wrote: the span name verbatim and the typed attributes a sentence template may
   * interpolate, ordered by receipt end time and then by span id so that two
   * receipts of the same millisecond keep one order across every read.
   *
   * No sentence is in it. The node serves receipts and the glossary serves
   * sentences (CTO, 2026-12-29), which is what keeps every word on that screen in
   * `apps/dashboard/src/copy/product.ts` and out of the measured node image, where
   * a copy edit would move the image digest and re-pin the listing (SUP-1292).
   *
   * Unlike the two documents around it this does not refuse before the first
   * receipt: an empty stream is the honest answer to "what has happened so far",
   * and the rail renders the acts still ahead from it.
   */
  @Get('session/receipts')
  @RequiresRole('viewer')
  @Header('cache-control', 'no-store')
  receipts(): SessionReceiptStream {
    return this.sessions.receiptStream();
  }

  /**
   * The reduced document the gate serves to anybody: identity, boundary, the
   * verdicts this node reached about its peers, the outcomes of its handshakes.
   * Nothing derived from a record is in it.
   */
  @Get('public-status')
  publicStatus(): PublicNodeStatus {
    return this.#orNoSession(() => this.sessions.publicStatus());
  }

  /**
   * A node that has written no receipt has no session, and says so with a status
   * code rather than with an empty document: the dashboard renders "waiting for
   * the node", and an empty document would have it render a session with nothing
   * in it, which is a different claim.
   */
  #orNoSession<T>(read: () => T): T {
    try {
      return read();
    } catch (cause) {
      if (cause instanceof NoSessionYet) {
        throw new HttpException({ status: 'no-session', reason: cause.message }, HttpStatus.SERVICE_UNAVAILABLE);
      }
      throw cause;
    }
  }

  /**
   * The exchange request of an attested caller. The gate calls this and nothing
   * else does; the answer is the node's boundary decision and the gate turns an
   * ADMITTED into a session.
   */
  @Post('exchange')
  @HttpCode(200)
  async exchange(@Body() body: unknown): Promise<HandshakeDecision> {
    return await this.inbound.decide(body);
  }

  /**
   * Start a handshake with a peer: the requester's half of architecture 2.3.
   *
   * The requester's half has to be driven by something, and that something is
   * the local agent (`CohortDriverService`, SUP-1248). Localhost-only, like
   * everything else here, so it is reachable from inside this Pod and from
   * nowhere on the network — which is why it needs no authentication of its own
   * and must never be routed through the Ingress. On a published cluster space
   * nothing outside the Pod can reach it at all, measured rather than assumed
   * (architecture 2.7).
   *
   * Nothing about the handshake is relaxed by being started this way: the peer
   * is still attested first, the node still evaluates its own proposal against
   * its own boundary before anything is sent, and the body here can name a peer
   * organization and a proposal and nothing else. Where that organization is,
   * what cloud it runs in and which digests are approved for it stay the signed
   * pack's answer.
   */
  @Post('handshake/initiate')
  @HttpCode(200)
  async initiate(@Body() body: unknown): Promise<HandshakeDecision> {
    const parsed = internalInitiateSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
      );
    }
    return await this.outbound.initiate(parsed.data);
  }

  /**
   * A2A traffic of a session the gate admitted.
   *
   * The inbound half of the boundary discipline, in this order and for this reason: DataPart only
   * (a property of the envelope, not of any payload), then the payload validates against the
   * schema it *names* — a payload naming no advertised schema is dropped without being matched
   * against any of them (ADR-004 item 1) — and only then does anything reach an agent.
   *
   * A `CohortCriteria` is acknowledged at once and the agent runs off the request. The typed
   * answer is a later `CohortResult` through the egress gateway, which is what this comment used
   * to promise and the code did not do: an assessment is one planning call plus a model call per
   * note, and the caller is waiting on a pinned channel whose headers timeout is 15 s.
   * A `PsiRound` is answered inline, because round 2 *is* the answer (SUP-1246).
   */
  // 200 with an outcome in the body, like `/internal/exchange`: the gate relays
  // a node answer and turns a non-2xx into an ERROR envelope of its own, so a
  // status code here would be read as the handshake having failed.
  @Post('a2a')
  @HttpCode(200)
  async a2a(@Body() body: { session?: GateSession; body?: unknown }): Promise<unknown> {
    const session: GateSession = body.session ?? {};
    const envelope = body.body ?? body;

    const inspection = inspectEnvelope(envelope);
    if (!inspection.ok || inspection.dataParts.length !== 1) {
      return refuse('', 'envelope-data-parts-only');
    }

    const payload = inspection.dataParts[0] as { messageType?: unknown; exchangeHash?: unknown };
    const schema = payload.messageType;
    const exchangeHash = typeof payload.exchangeHash === 'string' ? payload.exchangeHash : '';
    if (typeof schema !== 'string' || !isAdvertised(schema)) {
      return refuse(exchangeHash, 'unknown-message-type');
    }

    const validation = sharedValidator().validate(schema, payload);
    if (!validation.valid) {
      this.#logger.warn(`an inbound ${schema} did not validate: ${validation.errors.join('; ')}`);
      return refuse(exchangeHash, 'schema-validation');
    }

    switch (schema) {
      case 'CohortCriteria':
        return await this.#onCriteria(payload as unknown as CohortCriteria, session);
      case 'PsiRound':
        return await this.#onPsiRound(envelope, session);
      case 'CohortResult':
        return this.#onResult(payload as unknown as CohortResult, session);
      case 'LabRequest':
        return await this.#onLabRequest(payload as unknown as LabRequest, session);
    }
  }

  /**
   * Bind the criteria to what this node admitted, then acknowledge and run.
   *
   * The three checks are the ones `PsiSessionService.answerRound1` makes, for the same reason: an
   * exchange hash names a proposal, not a peer, so without them any admitted organization could
   * send criteria for an exchange this node's Cedar engine never permitted and drive 120 note
   * reads and a model call on each of them. The egress rules would still refuse the result, but by
   * then the reading and the model calls have happened.
   *
   * The session id binds on first use rather than being compared from the start: the gate issues it
   * after the node's decision, so the agreement cannot carry it (`AdmittedExchangeStore.find`).
   */
  async #onCriteria(criteria: CohortCriteria, session: GateSession): Promise<A2aAcknowledgement> {
    const callerHost = session.callerHost ?? '';
    const sessionId = session.id ?? '';
    const admitted = this.admitted.find(criteria.exchangeHash, callerHost, sessionId);
    if (admitted === null) {
      this.#logger.warn(
        `criteria from ${callerHost || '<no caller>'} on session ${sessionId || '<none>'} match no agreement of this node`,
      );
      return refuse(criteria.exchangeHash, 'not-admitted');
    }

    if (this.config.boundary.datasetId === null) {
      return refuse(criteria.exchangeHash, 'no-dataset');
    }

    let admittedSession: ReturnType<typeof admittedSessionOf>;
    try {
      admittedSession = admittedSessionOf({
        // The gate issues the session id after the node's decision, so it is folded in here; the
        // caller, the exchange and the proposal are the ones this node recorded itself.
        decision: { ...admitted.decision, sessionId },
        proposal: admitted.proposal,
        peerSpiffeId: admitted.callerSpiffeId,
        cohortHandle: cohortHandleFor(criteria.exchangeHash),
        policyHash: admitted.decision.policyHash ?? '',
      });
    } catch (cause) {
      this.#logger.error(`an admitted exchange did not yield a session: ${messageOf(cause)}`);
      return refuse(criteria.exchangeHash, 'agent-error');
    }

    // Acknowledged before the agent runs, and the run is tracked so a failure is not silent and a
    // suite can wait on it (`SessionStateService.settled`).
    this.agentSessions.begin(
      criteria.exchangeHash,
      this.driver.respondToCriteria({ criteria, session: admittedSession }),
    );
    return { accepted: true, exchangeHash: criteria.exchangeHash, schema: 'CohortCriteria' };
  }

  /**
   * A `LabRequest` stands the laboratory's half of a PSI run up (SUP-1246).
   *
   * Acknowledged rather than answered with a round: the protocol's first message is the Clinic's,
   * and the laboratory's work here is to have its setup message ready before that arrives. An
   * organization that holds notes instead of identifiers refuses by role, which is a decision.
   */
  async #onLabRequest(request: LabRequest, session: GateSession): Promise<A2aAcknowledgement> {
    try {
      await this.psi.answerLabRequest({
        sessionId: session.id ?? '',
        callerHost: session.callerHost ?? '',
        labRequest: request,
      });
      return { accepted: true, exchangeHash: request.exchangeHash, schema: 'LabRequest' };
    } catch (cause) {
      this.#logger.warn(`a LabRequest was refused: ${messageOf(cause)}`);
      // One refusal of a `LabRequest` is a statement about this organization's role — it holds
      // notes rather than identifiers, so there is nothing here to intersect — and it is the only
      // one. Everything else `answerLabRequest` raises is a fact about the message or about a
      // session this node is not running: no agreement matches it, the declared passport chain is
      // not the chain this node admitted (SUP-1401), the attribute class is outside the admitted
      // scope, this organization's boundary declined the run (SUP-1274). Those are what
      // `not-admitted` is deliberately one answer for, and answering any of them with the role
      // would tell the caller it reached the wrong kind of organization, which is a different and
      // false fact (SUP-1409).
      //
      // The internal failures land here too — "a PSI session is already prepared for this cohort
      // handle", "no PSI run is admitted on this session" — and they get `not-admitted` rather
      // than the `agent-error` an unreadable `CohortResult` gets, because each of them is a fact
      // about which cohorts are prepared on this node, which is exactly what one binding answer
      // exists not to reveal.
      return refuse(
        request.exchangeHash,
        cause instanceof NoIdentifierSetError ? 'not-accepted-by-this-role' : 'not-admitted',
      );
    }
  }

  async #onPsiRound(envelope: unknown, session: GateSession): Promise<unknown> {
    try {
      // The caller and the session come from the gate's envelope and never from the message:
      // the gate is the component that attested both, and a `PsiRound` names only a cohort
      // handle, which is in the published bundle (SUP-1246).
      return await this.psi.answerRound1({
        sessionId: session.id ?? '',
        callerHost: session.callerHost ?? '',
        envelope,
      });
    } catch (cause) {
      // The reason is this node's own; nothing about the session it is not running, and
      // nothing the library said (`@cohort-agent/psi` keeps that out of its messages).
      this.#logger.warn(`a PsiRound was refused: ${messageOf(cause)}`);
      return { status: 'refused', stage: 'psi', reason: messageOf(cause) };
    }
  }

  /**
   * A `CohortResult` pushed on a session this node admitted.
   *
   * The binding before the role, the order `#onLabRequest` reads them in and for the same reason
   * (SUP-1409): until the message is held to an agreement, "this organization holds no study
   * brief" is a fact about this node answered to a caller that has shown no agreement it may ask
   * about. An admitted peer still hears the role — it is the honest answer to a result pushed at
   * an organization that asked nothing — and anybody else hears the one binding answer.
   */
  #onResult(result: CohortResult, session: GateSession): A2aAcknowledgement {
    // Pharma is the requester, so the result arrives as the answer to its own request and not as
    // an inbound one; this path is for a result pushed on a session Pharma admitted. Bound the
    // same way as criteria are.
    const admitted = this.admitted.find(result.exchangeHash, session.callerHost ?? '', session.id ?? '');
    if (admitted === null) {
      return refuse(result.exchangeHash, 'not-admitted');
    }
    if (!this.pharma.hasBrief) {
      return refuse(result.exchangeHash, 'not-accepted-by-this-role');
    }
    try {
      this.agentSessions.recordVerdict(this.pharma.consume(result));
      // The message as it arrived, beside the verdict read off it: already bounded by the sender's
      // gateway, and the one place the cohort size reaches the requester's own screen (SUP-1284).
      this.agentSessions.recordCohortResult('in', result);
      return { accepted: true, exchangeHash: result.exchangeHash, schema: 'CohortResult' };
    } catch (cause) {
      this.#logger.error(`the result for ${result.exchangeHash} could not be read: ${messageOf(cause)}`);
      return refuse(result.exchangeHash, 'agent-error');
    }
  }
}

function refuse(exchangeHash: string, reason: A2aRefusal): A2aAcknowledgement {
  return { accepted: false, exchangeHash, reason };
}

function isAdvertised(schema: string): schema is SchemaName {
  return (SCHEMA_NAMES as readonly string[]).includes(schema);
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
