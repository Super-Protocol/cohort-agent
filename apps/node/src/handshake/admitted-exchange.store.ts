import { hexDigest } from '@cohort-agent/peer-attestation';
import type { AdmittedCaller, ExchangeProposal, ExchangeRequest, HandshakeDecision } from '@cohort-agent/schemas';
import { Injectable, Logger } from '@nestjs/common';

/**
 * What this node admitted, on the responder's side.
 *
 * The responder answers a handshake and hands the decision back to its gate, which turns an
 * ADMITTED into a session and then forwards A2A traffic on it. Until SUP-1248 nothing on the node
 * remembered that decision, so a later message could only be checked against its own contents —
 * and a message's contents are not a credential. A cohort handle and an exchange hash are both in
 * the published session bundle, and an admitted session says "this peer may send", not "this peer
 * may send *this*".
 *
 * So the responder keeps what it agreed to: the caller the gate attested, the proposal its own
 * Cedar engine permitted, and the decision that carries the passport. An inbound `CohortCriteria`
 * is then bound to it the same way `PsiSessionService.answerRound1` binds a round — caller host,
 * gate session id and exchange hash, all three from the gate's envelope and the message, compared
 * against something this node decided itself.
 *
 * Entries expire with the gate's own session lifetime; nothing here is a capability a peer can
 * present, so there is no revocation path beyond that.
 */
export interface AdmittedExchange {
  /** 64 lower-case hex, as an A2A message writes a digest. The key. */
  readonly exchangeHash: string;
  /** The caller's evidence hostname, as the gate attested it. */
  readonly callerHost: string;
  /** SPIFFE id from the caller's identity document. */
  readonly callerSpiffeId: string;
  /** The proposal that was admitted: `k`, the width and the attribute classes come from it. */
  readonly proposal: ExchangeProposal;
  /**
   * The request this node's engine permitted, whole.
   *
   * The proposal above is the seven fields a session is built from; the request is also the three
   * passport fields the chain granted, and it is the document a later Cedar decision on the same
   * exchange is taken over — a PSI run is `RunPsi` on this request (`PsiRunGate`, SUP-1274). A
   * responder that rebuilt it from the proposal would have to state a passport scope again, and
   * the scope is the chain's to state.
   */
  readonly request: ExchangeRequest;
  /**
   * The gate session this exchange has been used on, once one has.
   *
   * The gate issues a session id *after* the node's decision, so it is not knowable when the
   * agreement is recorded — which is why the first message on an exchange is what binds it. From
   * the second message on it is compared, so one admitted exchange cannot be driven from two
   * sessions: a caller that handshakes again gets a new agreement, not a second way into this one.
   */
  readonly sessionId?: string;
  /** The decision itself, because the passport on it is what bounds the session's lifetime. */
  readonly decision: HandshakeDecision;
  readonly admittedAt: number;
}

/** The gate's default session TTL, which the node cannot read (`COHORT_SESSION_TTL_MS`). */
export const ADMITTED_EXCHANGE_TTL_MS = 15 * 60_000;

@Injectable()
export class AdmittedExchangeStore {
  readonly #logger = new Logger(AdmittedExchangeStore.name);
  readonly #admitted = new Map<string, AdmittedExchange>();
  #ttlMs = ADMITTED_EXCHANGE_TTL_MS;

  /** A shorter lifetime, for the suites that assert expiry. Not a runtime path. */
  withTtl(ttlMs: number): this {
    this.#ttlMs = ttlMs;
    return this;
  }

  /**
   * Record an ADMITTED decision. Called by the responder's half and by nothing else.
   *
   * Keyed by the hex spelling of the exchange hash, because that is the spelling a message names
   * (`admitted-session.ts` documents the two framings). A re-admission of the same exchange by the
   * same caller replaces the entry: a peer that handshakes twice has one current agreement, not
   * two.
   */
  record(args: {
    caller: AdmittedCaller;
    request: ExchangeRequest;
    decision: HandshakeDecision;
    now?: number;
  }): AdmittedExchange | null {
    if (args.decision.outcome !== 'ADMITTED') return null;
    const exchangeHash = hexDigest(args.decision.exchangeHash);
    if (!/^[a-f0-9]{64}$/.test(exchangeHash)) {
      // Unreachable through a validated decision; recording an unusable key would make the bind
      // below silently unsatisfiable instead of loudly absent.
      this.#logger.warn('an ADMITTED decision carried an exchange hash this node cannot re-spell');
      return null;
    }

    const { context } = args.request;
    const admitted: AdmittedExchange = {
      exchangeHash,
      callerHost: args.caller.hostname,
      callerSpiffeId: args.caller.spiffeId,
      proposal: {
        outputKind: context.outputKind,
        minSampleSize: context.minSampleSize,
        roundingWidth: context.roundingWidth,
        attributeClasses: [...context.attributeClasses],
        rawRecords: context.rawRecords,
        freeText: context.freeText,
        purpose: context.purpose,
      },
      request: args.request,
      decision: args.decision,
      admittedAt: args.now ?? Date.now(),
    };
    this.#admitted.set(exchangeHash, admitted);
    return admitted;
  }

  /**
   * The agreement a message can be held to, or `null`.
   *
   * One answer for every way of being wrong — an exchange nobody admitted, one admitted for
   * somebody else, and one already in use on another gate session — because the caller learns only
   * that this node has no agreement matching the message, which is what `PsiSessionService` settled
   * on for the same reason.
   *
   * `sessionId` binds on first use. The gate issues it after the node's decision, so the agreement
   * cannot carry it from the start; what it can do is refuse to be driven from two sessions at
   * once, and that is what this does.
   */
  find(exchangeHash: string, callerHost: string, sessionId: string, now = Date.now()): AdmittedExchange | null {
    const admitted = this.#admitted.get(exchangeHash);
    if (admitted === undefined) return null;
    if (now - admitted.admittedAt >= this.#ttlMs) {
      this.#admitted.delete(exchangeHash);
      return null;
    }
    if (admitted.callerHost !== callerHost) return null;
    if (sessionId === '') return null;
    if (admitted.sessionId === undefined) {
      const bound: AdmittedExchange = { ...admitted, sessionId };
      this.#admitted.set(exchangeHash, bound);
      return bound;
    }
    return admitted.sessionId === sessionId ? admitted : null;
  }

  /** Everything still current. The suites read it; the request path does not. */
  live(now = Date.now()): readonly AdmittedExchange[] {
    return [...this.#admitted.values()].filter((entry) => now - entry.admittedAt < this.#ttlMs);
  }

  forget(exchangeHash: string): void {
    this.#admitted.delete(exchangeHash);
  }
}
