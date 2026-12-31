import {
  applyCounterProposal,
  BoundaryError,
  type BoundaryEvaluation,
  type EvaluatedBoundary,
  evaluatedBoundaryOf,
  exchangeHash,
  parseExchangeRequest,
} from '@cohort-agent/boundary';
import { hexDigest, PeerVerifier, type PinnedChannel, svidOf } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import {
  type CounterProposal,
  type ExchangeProposal,
  type ExchangeRequest,
  type HandshakeDecision,
  type HandshakeStage,
  handshakeDecisionSchema,
  type PassportChain,
} from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { type PassportPlan, PassportService } from '../passport/passport.service.js';
import { type SessionReceipts, SessionRecorders } from '../receipts/session-recorders.service.js';

export interface InitiateArgs {
  /** The organization to talk to; the pack says where it is and what to expect. */
  readonly peerOrganization: string;
  /** The dataset the exchange is about. */
  readonly datasetId: string;
  /** What the requester proposes. The passport scope is not its to choose. */
  readonly proposal: ExchangeProposal;
  /**
   * The task to continue, when this node was itself admitted under a passport
   * and is now bringing in a third party (ADR-005 item 3).
   *
   * With it, the scope comes from that passport and the new link is a child of
   * it. Without it, this is an originating request and the node issues the root
   * of a fresh chain under the bounds its own officer signed.
   */
  readonly taskId?: string;
  /**
   * The session this handshake is part of (ADR-010 §5.1).
   *
   * The console-started act names the id it minted, so it reaches the responder in
   * the hello and both sides file under it. A **mid-arc** leg — the Clinic
   * delegating to a laboratory while it answers a sponsor — names the session it
   * is answering, which it reads off the agreement; that is why this is an
   * argument and not a field on this service, because one Clinic serves two
   * sponsors and a field would be the last one's.
   *
   * Absent is the bootstrap act and every `0.1.8` caller: the hello carries no id
   * and both sides file under their own `COHORT_SESSION_ID`, as before.
   */
  readonly requesterSessionId?: string;
}

/** What a peer's gate answers a `HandshakeHello` with (SUP-1242's contract). */
interface Challenge {
  readonly nonce: string;
  readonly calleeHost: string;
  readonly expiresAt: string;
}

/**
 * The caller's half of the handshake (architecture 2.3 and 2.4).
 *
 * The order is the whole point:
 *
 * 1. The peer is attested first, by `PeerVerifier` over the pinned channel. A
 *    refusal is BLOCKED and **no A2A message is sent at all** — not even the
 *    hello, so the peer never learns there was a request.
 * 2. The requester evaluates its own proposal against its own boundary: "would I
 *    accept this under my policy?". A refusal here is DECLINED and still nothing
 *    has crossed.
 * 3. Only then the `HandshakeHello`, which carries the *hash* of the exchange
 *    request and not its body, so a callee that blocks the caller has seen no
 *    request (architecture 2.5). The body travels with the `HandshakeProve`,
 *    pinned to that hash by the signature.
 * 4. A responder may answer with one counter-proposal. **The requester bounds the
 *    loop**: it evaluates a counter-proposal once and follows it at most once,
 *    whatever the peer sends back the second time. That is deliberately
 *    requester-side — the side that controls the loop — so a hostile or buggy
 *    responder cannot make a handshake run forever (ADR-003 item 4).
 */
@Injectable()
export class OutboundHandshakeService {
  readonly #logger = new Logger(OutboundHandshakeService.name);
  /**
   * What this node put to a peer, by the **hex** spelling of the exchange hash — the spelling an
   * A2A message names, so a caller asks with the one it has (`admitted-session.ts`) — **and the
   * peer it was put to**.
   *
   * The peer is half the key because one exchange is one question and a pass puts it to every
   * laboratory the pack names: the proposal is built once and carries nothing peer-specific
   * (`CohortDriverService.#laboratoryProposal`), so every handshake of a pass has the same hash.
   * Keyed on the hash alone, each handshake overwrote the one before it and the pass left one
   * entry — the last peer's — which every peer's lookup then answered with (SUP-1399). What is
   * presented is not the same for two peers, though: the passport is addressed to the workload
   * this node just attested, so a chain answered for the wrong peer is a credential issued to
   * somebody else.
   */
  readonly #presented = new Map<string, PresentedExchange>();

  // Every dependency is named explicitly rather than inferred from its type, the
  // same way the gate does it (SUP-1242): a container that resolves differently
  // under a test transform than in the image is not worth the brevity.
  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(PeerVerifier) private readonly verifier: PeerVerifier,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
    @Inject(PassportService) private readonly passports: PassportService,
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
  ) {}

  async initiate(args: InitiateArgs): Promise<HandshakeDecision> {
    /* The store decided once, before anything is written, like the responder's
       half decides it (ADR-010 §5.1, shape 2).

       Opened and not merely looked up, which makes this the complete path: the id
       is one *this* node minted — the console mints it and so does a mid-arc leg,
       carrying the session it is answering — so a handshake named as part of a
       session is a session this node is running, whether or not anything has
       written a receipt under it yet. `open` is idempotent and memoised on the
       promise, so the second leg of an act finds the store the first opened. */
    const session =
      args.requesterSessionId === undefined
        ? this.recorders.default
        : await this.recorders.open(args.requesterSessionId);

    const hostname = this.hostnameOf(args.peerOrganization);
    if (hostname === undefined) {
      return this.error(
        session,
        'error.protocol',
        `the pack of ${this.config.organization} knows no peer "${args.peerOrganization}"`,
        UNKNOWN_HASH,
      );
    }

    // The scope first: it decides three fields of the request, so it cannot be
    // chosen after the request has been hashed.
    const plan = this.passports.plan({ proposal: args.proposal, taskId: args.taskId });
    if ('error' in plan) {
      return this.error(session, 'error.pre-check', plan.error, UNKNOWN_HASH, hostname);
    }

    let request: ExchangeRequest;
    let hash: string;
    try {
      request = this.buildRequest(args, plan);
      hash = await exchangeHash(request);
    } catch (cause) {
      return this.errorFrom(session, cause, UNKNOWN_HASH, hostname);
    }

    // 1. Attestation. `PeerVerifier` emits the per-step spans itself.
    const verdict = await this.verifier.verifyPeer(hostname);
    if (verdict.outcome !== 'VERIFIED') {
      return this.finish(
        session,
        {
          outcome: verdict.outcome === 'ERROR' ? 'ERROR' : 'BLOCKED',
          stage: `attestation.${verdict.stage}` as HandshakeStage,
          reason: `${verdict.reason}: ${verdict.detail}`,
          exchangeHash: hash,
        },
        hostname,
      );
    }

    // What the verification actually saw, archived for the bundle: the evidence bundle as it was
    // fetched on the pinned channel, the leaf it was pinned to, and the document served on it
    // (ADR-006 decision 5). A second fetch at export time would be a second observation.
    await session.bundle.recordPeer(verdict.peer);

    const channel = this.verifier.channelFor(hostname);
    if (channel === null) {
      return this.error(
        session,
        'error.protocol',
        `the channel to ${hostname} was discarded after it verified`,
        hash,
        hostname,
      );
    }

    // The passport is addressed to the workload this node just attested, by the
    // SVID that peer's own identity document publishes.
    const audience = svidOf(verdict.peer.identity);

    /* 2. The requester evaluates its own proposal first, against the engine this
          round reads **once** and keeps to its archive below.

          Kept rather than read again because the decision and the entity set a
          reader replays it against are one fact about one set. An apply landing
          between the two swaps the engine (ADR-010 §2.2), and the classes slot
          moves the entity set without moving the meaning hash — so a second read
          would archive, for this exchange, facts the decision was never taken
          against. `verify` rebuilds the store from that file and compares its
          hash to the one this evaluation's receipt names (`steps/cedar.ts`), so
          an honest session would fail its Cedar step (SUP-1408). */
    const engine = this.boundary.engine;
    let requesterEvaluation: BoundaryEvaluation;
    try {
      requesterEvaluation = await engine.evaluate({
        request,
        side: 'requester',
        round: 0,
        receipts: session.receipts,
      });
    } catch (cause) {
      return this.errorFrom(session, cause, hash, hostname);
    }
    await session.bundle.recordExchange({
      exchangeHash: hash,
      request,
      entities: engine.entityStore.entities,
    });

    if (requesterEvaluation.decision === 'deny') {
      return this.finish(
        session,
        {
          outcome: 'DECLINED',
          stage: 'boundary.requester',
          reason: requesterEvaluation.authzen.context.reason_user.en,
          exchangeHash: hash,
          policyHash: requesterEvaluation.policyHash,
          evaluation: requesterEvaluation.authzen,
        },
        hostname,
      );
    }

    // 3. The hash crosses the boundary, then the body and the passport chain.
    const leg: Leg = { channel, hostname, audience, plan, session };
    const decision = await this.exchange(leg, request, hash, evaluatedBoundaryOf(requesterEvaluation));
    if (decision.outcome !== 'DECLINED' || decision.counterProposal === undefined) {
      return this.finish(session, decision, hostname);
    }

    // 4. One counter-proposal, evaluated once. What it moved is recorded with the
    //    outcome: the offer is in the response body and in no span, so without it
    //    a reader of the receipts sees a refusal with no trace of what was
    //    refused (SUP-1249).
    return this.finish(
      session,
      await this.followCounterProposal(leg, request, decision, decision.counterProposal),
      hostname,
      {
        field: 'minSampleSize',
        from: request.context.minSampleSize,
        to: decision.counterProposal.minSampleSize,
      },
    );
  }

  private async followCounterProposal(
    leg: Leg,
    request: ExchangeRequest,
    declined: HandshakeDecision,
    counterProposal: CounterProposal,
  ): Promise<HandshakeDecision> {
    let raised: ExchangeRequest;
    let raisedHash: string;
    try {
      raised = applyCounterProposal(request, counterProposal);
      raisedHash = await exchangeHash(raised);
    } catch (cause) {
      return this.errorFrom(leg.session, cause, declined.exchangeHash, leg.hostname);
    }

    // Round 1 reads the engine once and keeps it to its own archive, for the
    // reason round 0 does (SUP-1408). Its own read: this round is a second
    // decision over a second request, and an apply that landed between the two
    // rounds decides it.
    const engine = this.boundary.engine;
    let evaluation: BoundaryEvaluation;
    try {
      evaluation = await engine.evaluate({
        request: raised,
        side: 'requester',
        round: 1,
        receipts: leg.session.receipts,
      });
    } catch (cause) {
      return this.errorFrom(leg.session, cause, raisedHash, leg.hostname);
    }

    await leg.session.bundle.recordExchange({
      exchangeHash: raisedHash,
      request: raised,
      entities: engine.entityStore.entities,
      counterProposal,
    });

    if (evaluation.decision === 'deny') {
      return {
        outcome: 'DECLINED',
        stage: 'boundary.counter-proposal',
        reason: `counter-proposal of ${counterProposal.minSampleSize}: ${evaluation.authzen.context.reason_user.en}`,
        exchangeHash: raisedHash,
        policyHash: evaluation.policyHash,
        evaluation: evaluation.authzen,
        counterProposal,
      };
    }

    // The requester accepts, so the raised request is put to the responder once.
    // Whatever comes back, this is the last round: a second counter-proposal is
    // not followed, so the protocol's length never depends on the peer.
    const answer = await this.exchange(leg, raised, raisedHash, evaluatedBoundaryOf(evaluation));
    if (answer.outcome === 'DECLINED' && answer.counterProposal !== undefined) {
      const { counterProposal: _ignored, ...final } = answer;
      return {
        ...final,
        stage: 'boundary.counter-proposal',
        reason: `${answer.reason} (a second counter-proposal was offered and not followed)`,
      };
    }
    return answer;
  }

  /**
   * The passport chain this node presented for an exchange, for the one message that has to carry
   * it again: `LabRequest` names the chain the responder admitted and the gateway compares it
   * against the session's (`request-basis`).
   *
   * `undefined` for an exchange this node did not initiate, one it did not put to *this* peer, or
   * one whose chain has been evicted — all of which make a `LabRequest` unsendable rather than
   * sendable with a chain nobody agreed to, which is the fail-closed direction.
   */
  presentedChain(exchangeHash: string, peerHostname: string): PassportChain | undefined {
    return this.#presented.get(keyOf(exchangeHash, peerHostname))?.chain;
  }

  /**
   * The exchange request this node put to a peer, for the decision that comes after the handshake:
   * a PSI run is a Cedar `RunPsi` on the exchange that was admitted, and the request is the
   * document that evaluation is taken over (`PsiRunGate`, SUP-1274).
   *
   * Kept rather than rebuilt because three of its context fields are the passport scope this node
   * held for the leg, which is the plan's to state and not the caller's (ADR-003 item 5): a
   * requester that rebuilt the document from a proposal would be stating a scope again, and a
   * second statement of a scope is a second thing that can be wrong.
   *
   * `undefined` for an exchange this node did not initiate, one it did not put to *this* peer, or
   * one whose entry has been evicted, which makes the run undecidable rather than decidable
   * against a document nobody agreed to.
   */
  presentedRequest(exchangeHash: string, peerHostname: string): ExchangeRequest | undefined {
    return this.#presented.get(keyOf(exchangeHash, peerHostname))?.request;
  }

  /**
   * The meaning hash **this node's own** engine evaluated an exchange under
   * (ADR-010 §4.2).
   *
   * Kept per exchange rather than read when the session is built, because an apply
   * can land in between — §2.2 swaps the engine — and a session that carried the
   * new hash for a decision taken under the old one would let the egress gateway
   * pass a message under a boundary the officer has already narrowed. The
   * evaluation is the fact; the engine's current hash is a guess about it that is
   * wrong exactly when it matters.
   *
   * In the **same entry** as the presented chain, so the two have one lifetime —
   * and since SUP-1399 that entry is per (exchange, peer), which makes the
   * reasoning stronger rather than weaker: two bounded maps would have evicted at
   * different moments, and the one that matters here is the one whose absence
   * fails *open*, while a missing chain fails closed. One entry makes "this node
   * put that exchange to that peer" one answer rather than two.
   */
  requesterPolicyHash(exchangeHash: string, peerHostname: string): string | undefined {
    return this.#presented.get(keyOf(exchangeHash, peerHostname))?.policyHash;
  }

  /**
   * Keep what was presented to one peer for one round, bounded.
   *
   * A node runs a handful of exchanges at a time and presents one chain per handshake round, so
   * the cap is simply what stops a long-lived process from holding entries it will never use
   * again. Insertion order is eviction order; a re-admission of the same exchange **to the same
   * peer** replaces its entry rather than adding one, and a second peer on the same exchange is a
   * second entry — the bound is per entry, so a pass of three laboratories spends three of it.
   */
  #remember(exchangeHash: string, peerHostname: string, entry: PresentedExchange): void {
    const key = keyOf(exchangeHash, peerHostname);
    this.#presented.delete(key);
    this.#presented.set(key, entry);
    while (this.#presented.size > PRESENTED_CHAIN_LIMIT) {
      const oldest = this.#presented.keys().next();
      if (oldest.done === true) break;
      this.#presented.delete(oldest.value);
    }
  }

  /**
   * One hello/prove round against a peer's gate, over the pinned channel.
   *
   * The passport is issued for *this* round, before the hello: it is bound to the
   * exchange hash, so a counter-proposal — a different request with a different
   * hash — gets its own link under the same task rather than one that no longer
   * binds. Issuing first keeps the ordering of 2.3: a node that cannot issue a
   * lawful passport for this leg sends nothing at all, not even a hello.
   */
  private async exchange(
    leg: Leg,
    request: ExchangeRequest,
    hash: string,
    /** The boundary this node's own engine evaluated this request under. */
    boundary: EvaluatedBoundary,
  ): Promise<HandshakeDecision> {
    const { channel, hostname } = leg;
    let passportChain: PassportChain;
    try {
      const presented = await this.passports.present({
        plan: leg.plan,
        audience: leg.audience,
        exchangeHash: hash,
        purpose: request.context.purpose,
        // The boundary of the evaluation above, and never the one the engine holds
        // the instant this signs: a passport is this node's signed statement about
        // which boundary it decided this exchange under, so inside the window an
        // apply opens (ADR-010 §2.2) it has to name the set that decided and not
        // the set that replaced it (SUP-1402).
        policy: boundary,
      });
      passportChain = presented.chain;
      await leg.session.bundle.recordPassports(passportChain);
      // Kept because the caller needs both again: a `LabRequest` carries the chain the responder
      // admitted (architecture 5.1) and the gateway compares it against the session's, and a PSI
      // run is a second Cedar decision over this very request (`PsiRunGate`). Neither is put on
      // the decision — the decision is the *responder's* document and echoing a caller's own
      // request and tokens back into it would add a copy and no fact (`handshakeDecisionSchema`).
      this.#remember(hash, hostname, { chain: passportChain, request, policyHash: boundary.hash });
      /* And the interior of this arc files where the handshake does (ADR-010 §5.1,
         shape 2). The responder binds the exchange when it admits one; this is the
         same bind on the requester's side, beside the one other thing this node
         remembers about its own exchange. Without it the criteria this act is
         about to send, the PSI rounds and the result that comes back all resolve
         through `forExchange` to the **default** store, while the handshake that
         opened them is filed under the session's — the split arc shape 3 was
         rejected for, on the side that minted the id.

         Bound before the hello and not after the decision: everything downstream
         resolves by this hash, and a bind that waited for an outcome would be a
         bind that an early return could skip. An exchange that is then DECLINED
         has no interior, so the entry is simply never read. */
      this.recorders.bindExchange(hash, leg.session.sessionId);
    } catch (cause) {
      return this.errorFrom(leg.session, cause, hash);
    }

    let answer: unknown;
    try {
      answer = await this.post(channel, hostname, '/a2a/handshake/hello', {
        callerHost: this.config.hostname,
        callerKeyId: this.identity.identityKid,
        // The hash this node **evaluated this request under**, not the one in
        // force the instant the hello goes out. They differ for exactly the window
        // ADR-010 §2.2 creates: an apply between the evaluation and here swaps the
        // engine, and announcing the new hash for a decision taken under the old
        // one would put two different boundaries on the two sides' receipts for
        // one exchange — the responder records this on `handshake.peer.proof` and
        // on its `AdmittedCaller` envelope, so it is the caller's own statement
        // about which boundary it decided under and it has to be true.
        callerPolicyHash: boundary.hash,
        /* The signer of the set this node **evaluated under**, not the pack's
           officer (ADR-010 §2.5). The officer kid for generation 0 and the
           organization signing kid after an apply: a hello that announced the
           officer's key for a set the officer did not sign would make the one
           claim §2.6 forbids, and the callee's `verify` accepts either the
           anchor's officer kid or a signing kid that `identity/<org>.json`
           lists. It travels with the hash of the same evaluation rather than
           being read off the engine, so the pair a responder records is one
           set's and not two (SUP-1402). */
        callerPolicySigner: boundary.signer,
        exchangeHash: hash,
        /* The session this node is running, so the responder files its half of
           this exchange under the same id and `verify --from` merges the two
           without five deployments having been configured with one
           `COHORT_SESSION_ID` (ADR-010 §5.1).

           Absent where this leg is the bootstrap act's: the default session's id
           is `COHORT_SESSION_ID`, which is not an id this node minted and is not
           the shape a responder accepts, so sending it would be sending a value
           the other side would drop. A `0.1.8` responder drops the field either
           way, which is the compatibility case and is tested. */
        ...(leg.session.sessionId === this.config.sessionId ? {} : { requesterSessionId: leg.session.sessionId }),
      });
    } catch (cause) {
      return this.error(
        leg.session,
        'error.protocol',
        transportReason(`the hello to ${hostname} failed`, cause),
        hash,
        hostname,
      );
    }

    const refusal = this.refusalOf(leg.session, answer, hash, hostname);
    if (refusal !== undefined) return refusal;

    const challenge = challengeOf(answer);
    if (challenge === undefined) {
      return this.error(
        leg.session,
        'error.protocol',
        `${hostname} answered the hello with neither a challenge nor a refusal`,
        hash,
        hostname,
      );
    }

    let proved: unknown;
    try {
      const jws = await this.identity.signProof({
        nonce: challenge.nonce,
        calleeHost: challenge.calleeHost,
        callerHost: this.config.hostname,
        exchangeHash: hash,
      });
      await leg.session.bundle.recordProof(hostname, jws);
      proved = await this.post(channel, hostname, '/a2a/handshake/prove', {
        nonce: challenge.nonce,
        jws,
        exchangeRequest: request,
        passportChain,
      });
    } catch (cause) {
      return this.error(
        leg.session,
        'error.protocol',
        transportReason(`the proof to ${hostname} failed`, cause),
        hash,
        hostname,
      );
    }

    // A node-side refusal — a passport this peer would not accept — comes back as
    // the node's own decision under the gate's BLOCKED, so the decision is read
    // first and the attestation-shaped refusal only when there is none.
    if (!hasDecision(proved)) {
      const proveRefusal = this.refusalOf(leg.session, proved, hash, hostname);
      if (proveRefusal !== undefined) return proveRefusal;
    }

    return this.decisionOf(leg.session, proved, hash, hostname);
  }

  /**
   * A `HandshakeRefusal` from the callee's gate: the callee refused *us*, which
   * is BLOCKED on its side and BLOCKED on ours. Its stage and reason are
   * `AttestationStage` and `AttestationReason`, so the two sides' receipts name
   * the same step.
   */
  private refusalOf(
    session: SessionReceipts,
    answer: unknown,
    hash: string,
    hostname: string,
  ): HandshakeDecision | undefined {
    if (answer === null || typeof answer !== 'object') return undefined;
    const value = answer as Record<string, unknown>;
    if (value.outcome !== 'BLOCKED' && value.outcome !== 'ERROR') return undefined;
    return this.finish(
      session,
      {
        outcome: value.outcome,
        stage: `attestation.${String(value.stage)}` as HandshakeStage,
        reason: `${String(value.reason)}: ${String(value.detail ?? '')}`.trim(),
        exchangeHash: hash,
      },
      hostname,
    );
  }

  /** The node's own decision, as the callee's node produced it and its gate relayed it. */
  private decisionOf(session: SessionReceipts, answer: unknown, hash: string, hostname: string): HandshakeDecision {
    const value = (answer ?? {}) as Record<string, unknown>;
    const parsed = handshakeDecisionSchema.safeParse(value.decision);
    if (!parsed.success) {
      return this.error(
        session,
        'error.protocol',
        `${hostname} answered with a decision that does not match the published schema: ${parsed.error.issues
          .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
          .join('; ')}`,
        hash,
        hostname,
      );
    }
    const decision = parsed.data;
    const sessionId = typeof value.sessionId === 'string' ? value.sessionId : undefined;
    this.#logger.log(`${hostname}: ${decision.outcome} at ${decision.stage}`);
    return sessionId === undefined ? decision : { ...decision, sessionId };
  }

  private async post(channel: PinnedChannel, hostname: string, path: string, body: unknown): Promise<unknown> {
    // `channel.origin`, not the hostname: the channel refuses a request it is not
    // pinned to, which is how "the connection we checked is the connection we
    // use" is enforced rather than assumed.
    const response = await channel.fetch(new URL(path, channel.origin), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    });
    // 403 and 502 are how the gate returns BLOCKED and ERROR; both carry a body.
    if (!response.ok && response.status !== 403 && response.status !== 502) {
      throw new Error(`${hostname} answered ${response.status} for ${path}`);
    }
    return await response.json();
  }

  private hostnameOf(organization: string): string | undefined {
    return this.config.trust.peers.find((peer) => peer.organization === organization)?.hostname;
  }

  /**
   * The AuthZEN request, with the three passport fields taken from the plan.
   *
   * They are not the proposal's and not the caller's: they are the scope this
   * node holds for this task, and the responder checks them against the chain it
   * is presented with (ADR-003 item 5, ADR-005 item 4).
   */
  private buildRequest(args: InitiateArgs, plan: PassportPlan): ExchangeRequest {
    return parseExchangeRequest({
      subject: {
        type: 'agent',
        id: this.identity.spiffeId,
        properties: { instance: this.config.instance },
      },
      action: { name: 'exchange' },
      resource: { type: 'dataset', id: args.datasetId },
      context: {
        ...args.proposal,
        ...PassportService.contextOf(plan),
      },
    });
  }

  private errorFrom(session: SessionReceipts, cause: unknown, hash: string, hostname?: string): HandshakeDecision {
    const stage: HandshakeStage =
      cause instanceof BoundaryError && cause.stage === 'engine' ? 'error.engine' : 'error.pre-check';
    return this.error(session, stage, messageOf(cause), hash, hostname);
  }

  /**
   * An ERROR is never rendered as a decision (ADR-001 item 5, ADR-003). It gets a
   * receipt like everything else, and the caller of this service has to tell the
   * two apart, which is why the outcome is a separate value and not a DECLINED
   * with a different reason.
   */
  private error(
    session: SessionReceipts,
    stage: HandshakeStage,
    reason: string,
    hash: string,
    hostname?: string,
  ): HandshakeDecision {
    this.#logger.error(`handshake ERROR at ${stage}: ${reason}`);
    return this.finish(session, { outcome: 'ERROR', stage, reason, exchangeHash: hash }, hostname);
  }

  /**
   * The closing receipt of one handshake.
   *
   * `peer.hostname` and `exchange.hash` are on it because a reader has to be able
   * to tell *whose* outcome this is: a session contacts several laboratories, the
   * peer verifier writes `handshake.outcome` with a hostname of its own, and the
   * session view joins the Cedar evaluation to its outcome on the exchange hash
   * (SUP-1249). Without them the three outcomes of the storyboard are three spans
   * that cannot be told apart. `counter.*` is what the single counter-proposal
   * moved: the offer travelled in a response body and in no span at all.
   */
  private finish(
    session: SessionReceipts,
    decision: HandshakeDecision,
    hostname?: string,
    counter?: CounterMove,
  ): HandshakeDecision {
    session.receipts.emit({
      name: SPAN.handshakeOutcome,
      attributes: {
        outcome: decision.outcome,
        stage: decision.stage,
        reason: decision.reason,
        'exchange.hash': decision.exchangeHash,
        // Which half of the handshake this outcome is, in the vocabulary
        // `handshake.policy.evaluate` already uses: a node decides inbound
        // requests and makes outbound ones in the same session.
        side: 'requester',
        ...(hostname === undefined ? {} : { 'peer.hostname': hostname }),
        ...(counter === undefined
          ? {}
          : { 'counter.field': counter.field, 'counter.from': counter.from, 'counter.to': counter.to }),
      },
      status: decision.outcome === 'ERROR' ? 'error' : 'ok',
    });
    return decision;
  }
}

/**
 * How one presented round is addressed: the exchange, and the peer it was put to.
 *
 * `hexDigest` is idempotent over the hex spelling, so a caller may ask with either framing — the
 * `sha256/<base64url>` a decision carries or the 64 hex an A2A session carries. The hostname is
 * the evidence hostname, which is also the SPIFFE trust domain (architecture 1.2), so the two
 * callers that hold a SPIFFE id rather than a pack entry can name the same peer.
 */
function keyOf(exchangeHash: string, peerHostname: string): string {
  return `${hexDigest(exchangeHash)}@${peerHostname}`;
}

/** One round this node put to a peer: the scope it presented and the document it presented it for. */
interface PresentedExchange {
  readonly chain: PassportChain;
  readonly request: ExchangeRequest;
  /** The meaning hash this node's own engine evaluated the request under. */
  readonly policyHash: string;
}

/** What a counter-proposal moved, as the outcome receipt records it. */
interface CounterMove {
  readonly field: string;
  readonly from: number;
  readonly to: number;
}

/** What one leg of a task needs: where it goes, who it is addressed to, what scope it carries. */
interface Leg {
  readonly channel: PinnedChannel;
  readonly hostname: string;
  readonly audience: string;
  readonly plan: PassportPlan;
  /** The store every receipt of this leg is filed in (ADR-010 §5.1). */
  readonly session: SessionReceipts;
}

function hasDecision(answer: unknown): boolean {
  return answer !== null && typeof answer === 'object' && 'decision' in (answer as Record<string, unknown>);
}

function challengeOf(answer: unknown): Challenge | undefined {
  if (answer === null || typeof answer !== 'object') return undefined;
  const value = answer as Record<string, unknown>;
  if (value.outcome !== 'CHALLENGED') return undefined;
  const challenge = value.challenge as Record<string, unknown> | undefined;
  if (
    challenge === undefined ||
    typeof challenge.nonce !== 'string' ||
    typeof challenge.calleeHost !== 'string' ||
    typeof challenge.expiresAt !== 'string'
  ) {
    return undefined;
  }
  return { nonce: challenge.nonce, calleeHost: challenge.calleeHost, expiresAt: challenge.expiresAt };
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * A request the pinned channel could not carry, under the reason code that says so.
 *
 * `post` throws for exactly three things — the fetch rejected, the gate answered a status that is
 * neither a decision nor a refusal, the body was not JSON — and on a cloud all three are what a
 * gate that is not serving yet looks like from outside. The code is the one the attestation
 * pipeline uses for the same condition, so a caller that waits for a deployment to appear can tell
 * this refusal from one the peer produced about itself without reading prose (`isEnvironmentReason`,
 * SUP-1279). The stage stays `error.protocol`: an ERROR is never rendered as a decision, and this
 * one did not happen at a stage of the attestation pipeline.
 */
function transportReason(what: string, cause: unknown): string {
  return `pin.transport: ${what}: ${messageOf(cause)}`;
}

const UNKNOWN_HASH = `sha256/${'A'.repeat(43)}`;

/**
 * How many presented rounds one node keeps — one per exchange **and peer**, since that is what an
 * entry is. Exchanges are few and short-lived, and a pass asks every laboratory the pack names, so
 * the bound is spent a pack at a time rather than an exchange at a time.
 */
const PRESENTED_CHAIN_LIMIT = 64;
