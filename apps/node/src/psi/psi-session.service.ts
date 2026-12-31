import { randomBytes } from 'node:crypto';

import type { AdmittedSession, BudgetState, DraftCohortResult, EgressSendResult } from '@cohort-agent/egress';
import { declaredChainRefusal, type PassportRefusal, refusedAttributes } from '@cohort-agent/passport';
import {
  createPsiClient,
  createPsiServer,
  inputSizeBucket,
  PSI_PROTOCOL,
  type PsiServerParty,
  type PsiSessionFacts,
} from '@cohort-agent/psi';
import { jcs, SPAN, sha256Hex } from '@cohort-agent/receipts';
import type { LabRequest } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { admittedSessionOf } from '../egress/admitted-session.js';

import { EgressService } from '../egress/egress.service.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';
import { IdentifierSetProvider } from './identifier-set.provider.js';
import { dataEnvelope, payloadOf, psiRoundMessage, readPsiRound } from './psi-round.js';
import { PsiRunGate } from './psi-run.gate.js';

/**
 * A PSI session between two admitted nodes (architecture 5.4, ADR-004).
 *
 * Both protocol messages cross as `PsiRound` and therefore both go through the egress gateway —
 * the requester's round 1 as a request over its pinned channel, the responder's round 2 as the
 * answer through its own gate — so each side holds its own `egress.message` receipt for the
 * traffic it emitted, and neither side's bytes reach the network any other way.
 *
 * The requester is the PSI client and is the side that learns the cardinality; the responder is
 * the PSI server and learns nothing. That assignment follows from the transport: the admitted
 * caller is the only side that can open a request, round 1 is the client's set by definition, and
 * the storyboard's result is the requester's to report onward ("the result reaches Pharma only
 * through the egress gateway"), which the CTO accepted on 2026-12-27.
 *
 * A `LabRequest` is what puts the responder's half up before round 1 arrives (`answerLabRequest`),
 * so the setup message — the expensive step — is computed while the Clinic is still blinding its
 * own set rather than on the round trip.
 *
 * What this service does **not** do is choose what to run over: the criteria, the cohort handle and
 * the identifiers come from the local agent over MCP (SUP-1248). It is handed an admitted session
 * and a set of hashed identifiers, and it is the only thing in the node that touches the protocol.
 *
 * Whether a run may happen at all is `PsiRunGate`'s answer, not this service's: a session reaches
 * the library only once this organization's own Cedar engine has permitted `RunPsi` on the
 * admitted exchange, which is what put `psi-cardinality` into its scope (SUP-1274).
 */
@Injectable()
export class PsiSessionService implements OnModuleDestroy {
  readonly #logger = new Logger(PsiSessionService.name);
  /** Responder parties, by cohort handle: the setup message is computed when one is prepared. */
  readonly #prepared = new Map<string, PreparedResponder>();
  /** Handles a prepare is still computing a setup message for. */
  readonly #preparing = new Set<string>();

  constructor(
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
    @Inject(EgressService) private readonly egress: EgressService,
    @Inject(AdmittedExchangeStore) private readonly admitted: AdmittedExchangeStore,
    @Inject(IdentifierSetProvider) private readonly identifiers: IdentifierSetProvider,
    @Inject(PsiRunGate) private readonly runGate: PsiRunGate,
  ) {}

  /**
   * A `LabRequest` from an admitted caller: stand the responder half up for the cohort it names.
   *
   * This is the message architecture 5.1 puts between the Clinic's decision that a laboratory is
   * needed and the protocol itself, and standing the party up here is what makes the setup message
   * precomputed rather than paid for on the round trip (architecture 5.4).
   *
   * The authority is the agreement this node made itself, not the message: `AdmittedExchangeStore`
   * is asked whether *this* caller on *this* gate session holds an admitted exchange with this
   * hash, and the scope comes out of the proposal this node's own Cedar engine permitted. A
   * cohort handle and an exchange hash are both in the published session bundle, so neither is a
   * capability (SUP-1248's store, written for the same reason).
   *
   * The message's own `passportChain` is then held to that agreement rather than passed through.
   * It declares the credential the data leg runs under, and a declared binding nothing compares is
   * a fail-open on the message's integrity even where authorization is untouched: before SUP-1401
   * a `LabRequest` carrying another laboratory's passport reached a laboratory whose caller,
   * exchange and session were all legitimately its own, and the one wrong field was the one
   * nobody read (SUP-1399 is how that message came to be built).
   */
  async answerLabRequest(args: LabRequestArgs): Promise<PsiSessionFacts> {
    const request = args.labRequest;
    const admitted = this.admitted.find(request.exchangeHash, args.callerHost, args.sessionId);
    if (admitted === null) {
      throw new PsiSessionError(BINDING_REFUSAL, 'no admitted exchange matches this lab request');
    }

    // The credential before the scope, the order the handshake itself checks them in: until the
    // chain is the one this node admitted, what the message says about its scope is a claim the
    // caller made about itself (`InboundHandshakeService`, ADR-005 item 4).
    const unadmitted = declaredChainRefusal(request.passportChain, admitted.passportChain);
    if (unadmitted !== undefined) {
      this.#refuseChain(unadmitted, admitted);
    }

    if (!admitted.proposal.attributeClasses.includes(request.attributeClass)) {
      this.#logger.warn(`a lab request named an attribute class outside the admitted scope`);
      throw new PsiSessionError(BINDING_REFUSAL, 'the attribute class is outside the admitted scope');
    }

    const set = this.identifiers.set;
    if (set === null) {
      // A role statement, not a refusal of the caller: this organization holds notes rather than
      // identifiers, so there is nothing here to intersect. Said plainly, because a Clinic that
      // received a lab request is a misconfigured pack and not an attack.
      throw new NoIdentifierSetError();
    }

    const session = admittedSessionOf({
      // The gate issues its session id after this node's decision, so the agreement cannot carry
      // it and the envelope is where it comes from (`AdmittedExchangeStore`). The same splice
      // `InternalController` makes for an inbound `CohortCriteria`.
      decision: { ...admitted.decision, sessionId: args.sessionId },
      proposal: admitted.proposal,
      peerSpiffeId: admitted.callerSpiffeId,
      cohortHandle: request.cohortHandle,
      policyHash: admitted.decision.policyHash ?? '',
      // The chain this node admitted, never the one the message declared — the two are equal by
      // the refusal above, and taking it from the agreement is what keeps that true. It puts the
      // responder's half of the leg on the same footing as the requester's: both sides' egress
      // gateways now hold a session whose chain came from their own handshake (`request-basis`).
      passportChain: admitted.passportChain,
    });

    // The responder's own boundary decides the run before its half stands up, because standing it
    // up is the step that reads this organization's whole identifier set into a PSI party. A
    // DECLINED here is a privacy decision and is said as one; nothing is prepared and no receipt
    // claims a run (SUP-1274).
    const run = await this.runGate.admit({ session, side: 'responder' });
    if (run.outcome === 'DECLINED') {
      throw new PsiRunDeclinedError(run.reason);
    }
    if (run.outcome !== 'ADMITTED') {
      throw new PsiSessionError('this node could not decide whether a PSI run is permitted', run.reason);
    }

    // No `peerSetSize`: the Clinic's set size is not in a `LabRequest` — `PsiRound` carries no
    // sizes either (architecture 5.1) — so the guard is given this node's own size and nothing
    // invented. With `DataStructure::Raw` the setup message is the same whatever client size it was
    // asked for, so there is nothing to declare it for.
    const facts = await this.prepareResponder({ session: run.session, identifiers: set.identifiers });
    this.#logger.log(`lab request for ${request.cohortHandle}: a responder is prepared`);
    return facts;
  }

  /**
   * Stand up the responder half for a cohort handle, which computes the setup message.
   *
   * Called when the exchange is agreed and before round 1 can arrive, because the setup message is
   * the expensive step and it depends on nothing the client sends (architecture 5.4).
   */
  async prepareResponder(args: PrepareResponderArgs): Promise<PsiSessionFacts> {
    const handle = args.session.cohortHandle;
    if (handle === undefined || handle === '') {
      throw new PsiSessionError('a responder cannot be prepared for a session with no cohort handle');
    }
    requireAdmittedRun(args.session);
    // The check and the reservation are one synchronous step on purpose. Computing the setup
    // message is the slow part of a prepare, so a check that only looked at `#prepared` would let
    // a second prepare for the same handle start during the first one's await, finish last and
    // replace a party whose key is already in use.
    if (this.#prepared.has(handle) || this.#preparing.has(handle)) {
      throw new PsiSessionError('a PSI session is already prepared for this cohort handle');
    }
    this.#preparing.add(handle);
    try {
      const party = await createPsiServer({
        inputs: args.identifiers,
        ...(args.peerSetSize === undefined ? {} : { peerSetSize: args.peerSetSize }),
      });
      this.#prepared.set(handle, { party, session: args.session, preparedAt: Date.now() });
      this.#evictStale();
      return party.facts;
    } finally {
      this.#preparing.delete(handle);
    }
  }

  /**
   * Release responders that were prepared and never used, and bound how many are held at once.
   *
   * Called when one is prepared, which is the only moment the set grows: a node with no traffic has
   * nothing to clean up, and one with traffic cleans up on the next request rather than on a timer
   * nothing else needs.
   */
  #evictStale(now = Date.now()): void {
    for (const [handle, prepared] of [...this.#prepared]) {
      if (now - prepared.preparedAt >= PREPARED_RESPONDER_TTL_MS) {
        this.#logger.warn('a prepared PSI responder expired before its round arrived');
        this.release(handle);
      }
    }
    while (this.#prepared.size > PREPARED_RESPONDER_LIMIT) {
      const oldest = this.#prepared.keys().next();
      if (oldest.done === true) break;
      this.#logger.warn('a prepared PSI responder was dropped to stay within the limit');
      this.release(oldest.value);
    }
  }

  /** Forget a prepared responder and release its key. */
  release(cohortHandle: string): void {
    const prepared = this.#prepared.get(cohortHandle);
    if (prepared === undefined) return;
    this.#prepared.delete(cohortHandle);
    prepared.party.close();
  }

  /** Every prepared responder, released. A PSI key does not outlive the process that made it. */
  onModuleDestroy(): void {
    for (const handle of [...this.#prepared.keys()]) this.release(handle);
  }

  /**
   * The responder half of the protocol: answer a round 1 with a round 2.
   *
   * Returns the A2A envelope the gate hands back to the caller. The answer is produced by the
   * egress gateway and not by this method, so a round 2 that any rule refused is not something a
   * caller can be handed.
   */
  async answerRound1(args: AnswerArgs): Promise<unknown> {
    const round = readPsiRound(args.envelope, { round: 1 });
    const prepared = this.#prepared.get(round.cohortHandle);
    if (prepared === undefined) this.#refuseBinding('no PSI session is prepared for this cohort handle');

    // A cohort handle is an identifier, not a capability: it is in the published session bundle,
    // and an `exchangeHash` names a proposal rather than a peer. So the round is bound to the
    // session the gate admitted — the caller the gate attested and the session id it issued —
    // and not to anything the message carries. Without this, any organization with a session of
    // its own could answer, or be answered, for somebody else's cohort.
    if (args.callerHost !== trustDomainOf(prepared.session.peerSpiffeId)) {
      this.#refuseBinding('the session was prepared for another peer');
    }
    if (args.sessionId !== prepared.session.sessionId) {
      this.#refuseBinding('the round arrived on a session this cohort was not prepared on');
    }
    if (round.exchangeHash !== prepared.session.exchangeHash) {
      this.#refuseBinding('the round names an exchange this session was not admitted for');
    }

    const { facts, inputSize } = prepared.party;
    let round2: Uint8Array;
    try {
      round2 = prepared.party.createRound2(payloadOf(round));
    } catch (cause) {
      // The step failed, so the receipt says so; a refusal would be a normal outcome and this is
      // not one (ADR-006).
      this.#receipt({
        facts,
        exchangeHash: prepared.session.exchangeHash,
        inputSize,
        resultHash: '',
        side: 'server',
        status: 'error',
      });
      throw cause;
    } finally {
      // One request per session, so the key is spent either way — the library marks the party
      // answered before it runs. Releasing only on success would wedge the handle: it could
      // neither be answered again nor prepared again, and the key would live to process exit.
      this.release(round.cohortHandle);
    }

    this.#receipt({
      facts,
      exchangeHash: prepared.session.exchangeHash,
      inputSize,
      // The responder learns no cardinality in this mode, so it has no result to hash. The
      // attribute is present and empty rather than absent: a reader of the bundle is told that
      // this side holds no result, instead of having to infer it from a missing key.
      resultHash: '',
      side: 'server',
    });

    const sent = await this.egress.answerCaller({
      receipts: this.recorders.forExchange(prepared.session.exchangeHash).receipts,
      request: {
        schema: 'PsiRound',
        envelope: dataEnvelope(
          `psi-2-${round.cohortHandle}`,
          psiRoundMessage({
            exchangeHash: prepared.session.exchangeHash,
            cohortHandle: round.cohortHandle,
            round: 2,
            payload: round2,
          }),
        ),
        session: prepared.session,
      },
    });
    if (sent.decision === 'reject') {
      throw new PsiSessionError(`the egress gateway refused round 2: ${sent.rule} — ${sent.reason}`);
    }
    return sent.response;
  }

  /**
   * The requester half: round 1 out over the pinned channel, round 2 back, one cardinality.
   *
   * Nothing but the cardinality comes out of the protocol, and nothing but a hash of it goes into
   * a receipt.
   */
  async run(args: RunArgs): Promise<PsiRun> {
    const handle = args.session.cohortHandle;
    if (handle === undefined || handle === '') {
      throw new PsiSessionError('a PSI session needs a cohort handle');
    }
    requireAdmittedRun(args.session);
    const party = await createPsiClient({
      inputs: args.identifiers,
      ...(args.peerSetSize === undefined ? {} : { peerSetSize: args.peerSetSize }),
    });

    try {
      const sent = await this.egress.sendToPeer({
        hostname: args.hostname,
        receipts: this.recorders.forExchange(args.session.exchangeHash).receipts,
        request: {
          schema: 'PsiRound',
          envelope: dataEnvelope(
            `psi-1-${handle}`,
            psiRoundMessage({
              exchangeHash: args.session.exchangeHash,
              cohortHandle: handle,
              round: 1,
              payload: party.createRound1(),
            }),
          ),
          session: args.session,
        },
      });
      if (sent.decision === 'reject') {
        throw new PsiSessionError(`the egress gateway refused round 1: ${sent.rule} — ${sent.reason}`);
      }

      // A peer that cannot answer says so in the body with a 200, the way every other node
      // answer does (`/internal/a2a`). Reading that first is what turns "the answer carries no
      // parts" into the reason the peer actually gave.
      const refusal = refusalOf(sent.response);
      if (refusal !== undefined) {
        throw new PsiSessionError(`${args.hostname} refused the round: ${refusal}`);
      }

      const answer = readPsiRound(sent.response, { round: 2 });
      if (answer.exchangeHash !== args.session.exchangeHash || answer.cohortHandle !== handle) {
        throw new PsiSessionError('round 2 names a different exchange or cohort than round 1');
      }
      const cardinality = party.readCardinality(payloadOf(answer));
      const resultHash = psiResultHash({
        exchangeHash: args.session.exchangeHash,
        cohortHandle: handle,
        cardinality,
        salt: randomBytes(32).toString('hex'),
      });
      const receiptSpanId = this.#receipt({
        facts: party.facts,
        exchangeHash: args.session.exchangeHash,
        inputSize: party.inputSize,
        resultHash,
        side: 'client',
      });
      this.#logger.log(`psi ${PSI_PROTOCOL} over ${handle}: a cardinality was computed`);
      return { cardinality, resultHash, receiptSpanId, facts: party.facts };
    } finally {
      party.close();
    }
  }

  /**
   * Hand a PSI result to the egress gateway as a `CohortResult`.
   *
   * The exact count goes in as a draft and the gateway is what turns it into a bucket of the
   * admitted width or into a suppression marker below the admitted `k` (ADR-004 rules 4 and 5).
   * The node does not round it first: a second place that bounded a count would be a second place
   * that could get it wrong, and the gateway's receipt would then describe a number it did not
   * produce.
   */
  async reportCohortResult(args: ReportArgs): Promise<EgressSendResult> {
    const handle = args.session.cohortHandle;
    if (handle === undefined || handle === '') {
      throw new PsiSessionError('a cohort result needs the cohort handle of its session');
    }
    const draft: DraftCohortResult = {
      messageType: 'CohortResult',
      exchangeHash: args.session.exchangeHash,
      cohortHandle: handle,
      cohortSize: { kind: 'count', n: args.run.cardinality },
      dropoutFactor: [...(args.dropoutFactor ?? [])],
      provenance: {
        psiResultHash: args.run.resultHash,
        policyHash: args.session.policyHash,
        receiptSpanIds: [args.run.receiptSpanId, ...(args.alsoCites ?? [])],
      },
    };
    const vocabulary = { criterionIds: args.criterionIds ?? [] };
    return args.hostname === undefined
      ? await this.egress.answerCaller({
          receipts: this.recorders.forExchange(args.session.exchangeHash).receipts,
          request: {
            schema: 'CohortResult',
            envelope: dataEnvelope(`result-${handle}`, draft),
            session: args.session,
            budget: args.budget,
          },
          vocabulary,
        })
      : await this.egress.sendToPeer({
          hostname: args.hostname,
          receipts: this.recorders.forExchange(args.session.exchangeHash).receipts,
          request: {
            schema: 'CohortResult',
            envelope: dataEnvelope(`result-${handle}`, draft),
            session: args.session,
            budget: args.budget,
          },
          vocabulary,
        });
  }

  /**
   * A `LabRequest` whose declared chain is not the chain this node admitted: a receipt, then a
   * refusal. Never returns.
   *
   * A `passport.verify` span and not a binding refusal's silence, because this is the one outcome
   * SUP-1401 exists to make visible: the chain was declared, it was read, and it was not accepted
   * — which is exactly what `refusedAttributes` writes, down to `narrowing.ok: false`. A reader of
   * the bundle finds it where every other refused chain of this node is, keyed by the same
   * exchange hash as the `handshake.outcome` that admitted the agreement, so the two sit together.
   *
   * It also gets its own text rather than {@link BINDING_REFUSAL}. That constant is one sentence
   * for four facts because four texts would let an admitted peer probe which cohorts are prepared
   * here; this fact is not of that kind. The caller, the gate session and the exchange all matched
   * — so the refusal names no session the caller does not already hold — and the chain in question
   * is the caller's own credential, presented by it at prove time. The log and the suites get the
   * distinction; what crosses the boundary is `InternalController`'s enum either way.
   */
  #refuseChain(refusal: PassportRefusal, admitted: { exchangeHash: string; callerHost: string }): never {
    this.#logger.warn(`a LabRequest declared an unadmitted passport chain: ${refusal.detail}`);
    // Filed where this exchange files: a refused chain belongs to the session the
    // agreement it was presented against belongs to (ADR-010 §5.1), which is the
    // same store the `handshake.outcome` that admitted it is in.
    this.recorders.forExchange(admitted.exchangeHash).receipts.emit({
      name: SPAN.passportVerify,
      attributes: {
        ...refusedAttributes(refusal, admitted.exchangeHash),
        // Whose refusal it is. The handshake's own refusals are paired with a `handshake.outcome`
        // that names the peer; this one answers a message and has no such pair, so it carries the
        // caller itself or a reader cannot attribute it.
        'peer.hostname': admitted.callerHost,
      },
      // A refused message is a normal outcome, not a step that failed (ADR-006).
      status: 'ok',
    });
    throw new PsiSessionError(CHAIN_REFUSAL, refusal.detail);
  }

  /** One text out, the distinction in the log and on the error. Never returns. */
  #refuseBinding(detail: string): never {
    this.#logger.warn(`a PsiRound was refused: ${detail}`);
    throw new PsiSessionError(BINDING_REFUSAL, detail);
  }

  #receipt(args: {
    facts: PsiSessionFacts;
    /** The exchange this run was agreed under: which session it files under (§5.1). */
    exchangeHash: string;
    inputSize: number;
    resultHash: string;
    side: 'client' | 'server';
    status?: 'ok' | 'error';
  }): string {
    // The run belongs to the exchange it was agreed under, so its receipt is filed
    // where that exchange's handshake was (ADR-010 §5.1).
    return this.recorders.forExchange(args.exchangeHash).receipts.emit({
      name: SPAN.psiRun,
      ...(args.status === undefined ? {} : { status: args.status }),
      attributes: {
        'psi.protocol': args.facts.protocol,
        'psi.library_version': args.facts.libraryVersion,
        // Bucketed, never exact: sizes are public to the peer, and a receipt is published
        // (architecture 5.4, ADR-008).
        'psi.input_size_self_bucket': inputSizeBucket(args.inputSize),
        'psi.result_hash': args.resultHash,
        'psi.side': args.side,
      },
    });
  }
}

/**
 * The reason a peer gave for not answering, if its answer was a refusal rather than a round.
 *
 * Two shapes, because two components answer with a 200 and an outcome in the body: the node's own
 * `{ status, reason }` and the gate's `{ outcome: 'BLOCKED' | 'ERROR', reason }` when it relays a
 * node it could not reach. Reading both is what keeps the peer's reason in the error instead of
 * losing it behind "the answer carries no parts".
 */
function refusalOf(answer: unknown): string | undefined {
  if (answer === null || typeof answer !== 'object') return undefined;
  const value = answer as { status?: unknown; outcome?: unknown; reason?: unknown; pending?: unknown };
  const head = typeof value.status === 'string' ? value.status : value.outcome;
  if (typeof head !== 'string') return undefined;
  const tail = [value.reason, value.pending].filter((part): part is string => typeof part === 'string');
  return [head, ...tail].join(': ');
}

/**
 * The evidence hostname inside a node's SPIFFE id. The trust domain *is* that hostname
 * (architecture 1.2), which is what makes it comparable with the caller host the gate attested.
 */
function trustDomainOf(spiffeId: string): string {
  const match = /^spiffe:\/\/([^/]+)\//.exec(spiffeId);
  return match?.[1] ?? '';
}

export class PsiSessionError extends Error {
  /**
   * What the node knows and the caller is not told.
   *
   * A refusal that crosses the boundary carries `message` and nothing else (`/internal/a2a`), so
   * a distinction that would tell a caller something about this node's state goes here, where the
   * log and the tests can read it.
   */
  readonly detail: string | undefined;

  constructor(message: string, detail?: string) {
    super(message);
    this.name = 'PsiSessionError';
    this.detail = detail;
  }
}

/**
 * The boundary declined the run itself, as opposed to refusing the message that asked for it.
 *
 * Its own class because the gate's reason is worth keeping apart from a binding refusal's one
 * sentence in the log and in the suites: a binding refusal says only that this node has no
 * matching session, while a DECLINED is a policy decision this organization's own engine reached
 * (architecture 2.5). What crosses the boundary is the same `not-admitted` either way — nothing a
 * caller may be told distinguishes "no agreement of mine covers this" from "mine declined it".
 */
export class PsiRunDeclinedError extends PsiSessionError {
  constructor(reason: string) {
    super(reason);
    this.name = 'PsiRunDeclinedError';
  }
}

/**
 * This organization holds notes rather than identifiers, so there is nothing here to intersect
 * (SUP-1409).
 *
 * Its own class for the same reason {@link PsiRunDeclinedError} is: what crosses the boundary is
 * an enum, and this is the one refusal of a `LabRequest` that is a statement about **this
 * organization's role** rather than a fact about the message. Every other refusal on that path is
 * a binding failure — no agreement matches, the declared chain is not the admitted one, the
 * attribute class is outside the admitted scope — and those are what `not-admitted` is one answer
 * for. Before this class existed the `instanceof` ladder in `InternalController` had the split
 * the other way round and answered all of them `not-accepted-by-this-role`, telling a caller this
 * node is the wrong kind of organization when the truth was that its message matched nothing.
 *
 * A Clinic that received a lab request is a misconfigured pack rather than an attack, which is
 * why the role may be said at all: it is reached only after the binding checks have passed, so
 * the caller already holds the agreement the answer is about.
 */
export class NoIdentifierSetError extends PsiSessionError {
  constructor() {
    super('this organization holds no identifier set to intersect');
    this.name = 'NoIdentifierSetError';
  }
}

/**
 * A session the library may be opened on: one whose scope carries `psi-cardinality`.
 *
 * That kind is in a scope only because `PsiRunGate` put it there on a Cedar ALLOW for `RunPsi`
 * (SUP-1274), so this is how the gate is made non-bypassable from inside the node rather than by
 * discipline: a caller that skipped it reaches neither a PSI key nor a round, and the egress
 * gateway would refuse the round anyway (`request-basis`).
 */
function requireAdmittedRun(session: AdmittedSession): void {
  if (!session.scope.outputKinds.includes('psi-cardinality')) {
    throw new PsiSessionError('no PSI run is admitted on this session');
  }
}

/**
 * The one answer every binding failure gets.
 *
 * An unknown handle, a handle prepared for another peer, a round on another session and a round
 * naming another exchange are four different facts about this node, and four different texts would
 * let any admitted organization probe which cohorts are running here — cohort handles are in the
 * published session bundle, so learning that one is *currently prepared* is the part that is not
 * already public. The caller gets one sentence; the log gets which of the four it was.
 */
const BINDING_REFUSAL = 'no PSI session of this node matches this round';

/**
 * The answer to a `LabRequest` that declared a chain this node did not admit (SUP-1401).
 *
 * Its own sentence, for the reason `#refuseChain` gives: the caller, the gate session and the
 * exchange all matched, so naming the field that did not tells the caller nothing about this node
 * that it did not itself send.
 */
const CHAIN_REFUSAL = 'the passport chain is not the chain this node admitted for this exchange';

interface PreparedResponder {
  readonly party: PsiServerParty;
  readonly session: AdmittedSession;
  readonly preparedAt: number;
}

/**
 * How long a responder waits for the round 1 it was prepared for.
 *
 * A `LabRequest` stands a party up and round 1 follows within the same exchange, so the wait is
 * seconds; the bound is the gate's own session lifetime, after which the session the party belongs
 * to is gone anyway. Without it an admitted peer could ask for a responder it never uses — a fresh
 * cohort handle each time — and pin a PSI key and this organization's whole identifier set for the
 * life of the process.
 */
export const PREPARED_RESPONDER_TTL_MS = 15 * 60_000;

/** How many responders one node keeps at once, whatever their age. */
export const PREPARED_RESPONDER_LIMIT = 16;

export interface PrepareResponderArgs {
  readonly session: AdmittedSession;
  /** This node's hashed identifiers for the cohort; lower-case sha-256 hex, all distinct. */
  readonly identifiers: readonly string[];
  /** The peer's declared set size, if the exchange declared one. */
  readonly peerSetSize?: number;
}

/** A `LabRequest` and what the gate established about the caller that sent it. */
export interface LabRequestArgs {
  readonly sessionId: string;
  readonly callerHost: string;
  readonly labRequest: LabRequest;
}

/** What the gate establishes about a caller, and the envelope it forwarded. */
export interface AnswerArgs {
  /** The session id this node's gate issued when it admitted the caller. */
  readonly sessionId: string;
  /** The caller's evidence hostname, as the gate attested it. */
  readonly callerHost: string;
  readonly envelope: unknown;
}

export interface RunArgs extends PrepareResponderArgs {
  /** The peer's evidence hostname — the host its pinned channel was attested on. */
  readonly hostname: string;
}

export interface PsiRun {
  /** How many of this node's identifiers the peer also holds. */
  readonly cardinality: number;
  /** `psi.result_hash`, and what `CohortResult.provenance.psiResultHash` carries. */
  readonly resultHash: string;
  /** Span id of this run's `psi.run` receipt. */
  readonly receiptSpanId: string;
  readonly facts: PsiSessionFacts;
}

export interface ReportArgs {
  readonly session: AdmittedSession;
  readonly run: PsiRun;
  readonly budget: BudgetState;
  /** Where the result goes; omitted when it answers a request the caller is still holding. */
  readonly hostname?: string;
  readonly dropoutFactor?: DraftCohortResult['dropoutFactor'];
  /** Criterion ids the exchange declared; a result may name no others. */
  readonly criterionIds?: readonly string[];
  /** Further receipt spans this result rests on, beyond its own `psi.run`. */
  readonly alsoCites?: readonly string[];
}

/**
 * The commitment a `CohortResult` carries to the PSI run behind it (ADR-006 verify step 8).
 *
 * Salted, and the salt never leaves the node. A cardinality is a small integer and a session's
 * exchange hash and cohort handle are both in the published bundle, so an unsalted hash over them
 * would be a commitment anyone could invert by trying every count — which would hand a reader the
 * exact number the k-threshold and the rounding exist to withhold. With a 32-byte salt the hash
 * proves only what step 8 needs it to prove: that the span and the message describe one run.
 */
export function psiResultHash(input: {
  exchangeHash: string;
  cohortHandle: string;
  cardinality: number;
  salt: string;
}): string {
  return sha256Hex(
    jcs({
      protocol: PSI_PROTOCOL,
      exchangeHash: input.exchangeHash,
      cohortHandle: input.cohortHandle,
      cardinality: input.cardinality,
      salt: input.salt,
    }),
  );
}
