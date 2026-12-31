import { hexDigest } from '@cohort-agent/peer-attestation';
import type { AdmittedCaller, ExchangeProposal, ExchangeRequest, HandshakeDecision } from '@cohort-agent/schemas';
import { Injectable, Logger } from '@nestjs/common';

/**
 * The boundary one decision was taken under: the meaning hash of the policy set
 * **and** the hash of the entity set (ADR-010 §4.2).
 *
 * The pair and not the meaning hash alone, because the officer's sentence is
 * compiled into both files and the `classes` slot lands in `entities.json`
 * rather than in the policies. An apply that only narrows the catalogue
 * therefore moves the entity store and leaves the meaning hash exactly where it
 * was (`verify-entities-of-the-decision.e2e` asserts that), and a closure keyed
 * on the meaning hash closed nothing — so an exchange admitted under the three
 * classes stayed in force after the officer took one out of the catalogue, and a
 * later message on it was held to an agreement the boundary in force would
 * refuse today (SUP-1412).
 *
 * `BoundaryEvaluation` already names both, which is why this is a pair and not
 * the applied generation number: keying on the generation would close every
 * agreement on an apply that changed nothing material, a summary edit included.
 */
export interface AdmittedBoundary {
  /** The meaning hash of the policy set, in either framing. */
  readonly policyHash: string;
  /** The entity set's hash, as `EntityStore.hash` spells it. */
  readonly entitiesHash: string;
}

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
 * Cedar engine permitted, the decision that carries the passport, and the chain that passport was
 * presented on. An inbound `CohortCriteria` is then bound to it the same way
 * `PsiSessionService.answerRound1` binds a round — caller host, gate session id and exchange hash,
 * all three from the gate's envelope and the message, compared against something this node decided
 * itself — and a `LabRequest`'s declared chain against the chain above (SUP-1401).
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
   * The passport chain the caller presented with its `HandshakeProve`, root first — the chain
   * `PassportService.verify` admitted for this exchange, held as presented (SUP-1401).
   *
   * Kept because a `LabRequest` declares the chain its data leg is driven under, and the only
   * chain this exchange may be driven under is this one: without it the responder compared the
   * caller, the exchange and the session against something it decided itself and took the one
   * credential field on the message's word (`PsiSessionService.answerLabRequest`). It is also what
   * the responder's own session carries, so the egress gateway reads the same chain on both sides
   * of the leg (`admittedSessionOf`, `request-basis`).
   *
   * The tokens themselves, not their hashes: the comparison is against what a message declares,
   * and a message declares tokens. They are the caller's own credential and expire with the
   * agreement, so holding them adds no secret this node did not already receive.
   */
  readonly passportChain: readonly string[];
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
  /**
   * The meaning hash this node's engine evaluated the request with, 64 lower-case
   * hex (ADR-010 §4.2).
   *
   * Recorded because an applied boundary change **closes** every agreement that
   * was admitted under the set it replaced: a message that then arrives on a
   * closed agreement meets the path that already exists for "no agreement
   * matching the message", and the peer re-handshakes, where the normal stages
   * produce the normal outcome. Without it, "which agreements did this change
   * close?" would have to be answered from the gate's sessions, which this node
   * cannot read.
   *
   * It is half of what a closure is decided by; {@link AdmittedExchange.entitiesHash}
   * is the other half.
   */
  readonly policyHash: string;
  /**
   * The entity set that same evaluation ran against, 64 lower-case hex
   * (ADR-010 §4.2).
   *
   * Beside the meaning hash because the two are one fact about one boundary, and
   * only the pair answers "was this agreement reached under the set in force?".
   * Taken from the very evaluation that permitted the exchange rather than read
   * off the engine afterwards, for the reason `BoundaryService` states: an apply
   * can land between the decision and here, and the set in force then is not the
   * set that decided.
   *
   * See {@link AdmittedBoundary} for why the pair and not the meaning hash alone.
   */
  readonly entitiesHash: string;
  /**
   * The version the caller was attested to be running when this was admitted,
   * 64 lower-case hex (ADR-010 §4.2).
   *
   * Recorded so a `session.closed` receipt written by a revoke can name the
   * version the agreement was admitted under. The closure itself is **not**
   * decided by it: a revoke closes every agreement with that peer, whichever
   * version each was admitted under, because the alternative is leaving one
   * standing on an approval the officer has withdrawn.
   */
  readonly callerDigest: string;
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
    /** The boundary this node evaluated with, both hashes, in either framing. */
    boundary: AdmittedBoundary;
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
      passportChain: [...args.caller.passportChain],
      decision: args.decision,
      policyHash: hexDigest(args.boundary.policyHash),
      entitiesHash: hexDigest(args.boundary.entitiesHash),
      callerDigest: hexDigest(args.caller.evidenceDigest),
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

  /**
   * Drop every live agreement that was admitted under another boundary, and
   * answer what was dropped (ADR-010 §4.2).
   *
   * Called by the apply path inside the same critical section that swaps the
   * engine. An agreement is not revoked — there is no new outcome and no new
   * stage — it simply stops existing, which is the state a message meets as "no
   * agreement matching the message" and which makes the peer re-handshake.
   *
   * "Another boundary" is the **pair** — the meaning hash and the entity set's
   * hash — because the `classes` slot of the officer's sentence compiles into
   * `entities.json` and not into the policies. Keyed on the meaning hash alone,
   * an apply that only narrowed the catalogue closed nothing and the officer was
   * told so, which was true in the code and false in the meaning (SUP-1412).
   *
   * The dry run is what the preview screen's "this would close N agreements"
   * reads, so the number the officer is shown before applying is produced by the
   * very code that will do the closing.
   */
  closeOtherThan(
    boundary: AdmittedBoundary,
    options: { dryRun?: boolean; now?: number } = {},
  ): readonly AdmittedExchange[] {
    const policyHash = hexDigest(boundary.policyHash);
    const entitiesHash = hexDigest(boundary.entitiesHash);
    const closed = this.live(options.now).filter(
      (entry) => entry.policyHash !== policyHash || entry.entitiesHash !== entitiesHash,
    );
    if (options.dryRun !== true) {
      for (const entry of closed) this.#admitted.delete(entry.exchangeHash);
      if (closed.length > 0) {
        this.#logger.log(`${closed.length} agreement(s) admitted under another boundary were closed`);
      }
    }
    return closed;
  }

  /**
   * Drop every live agreement with one peer, and answer what was dropped
   * (ADR-010 §4.2).
   *
   * The revoke path's half of {@link closeOtherThan}, and the shape of the two is
   * deliberately the same: a dry run answers the "this would close N agreements"
   * the confirmation screen shows, produced by the very code that will do the
   * closing, so the officer is never shown a number a second implementation
   * arrived at.
   *
   * **Every agreement with that peer, whichever version it was admitted under.**
   * A revoke that named one digest could in principle spare an agreement admitted
   * under another, and sparing it would mean leaving a live agreement resting on
   * an approval the organization has withdrawn — a re-handshake costs one round
   * trip and tells the peer the truth, so this closes wide and fails closed.
   */
  closeForPeer(hostname: string, options: { dryRun?: boolean; now?: number } = {}): readonly AdmittedExchange[] {
    const closed = this.live(options.now).filter((entry) => entry.callerHost === hostname);
    if (options.dryRun !== true) {
      for (const entry of closed) this.#admitted.delete(entry.exchangeHash);
      if (closed.length > 0) {
        this.#logger.log(`${closed.length} agreement(s) with ${hostname} were closed: its approval was revoked`);
      }
    }
    return closed;
  }

  /**
   * What is open with one peer right now: the agreements, and how many runs they
   * are being driven from.
   *
   * What a revoke of that peer would close, counted by the store the revoke will
   * empty — so the confirmation an officer reads and the apply that follows it
   * cannot disagree. An agreement binds a gate session on its first message, so
   * an agreement nobody has sent a message on closes no session: that is the
   * difference between "this closes two agreements" and "this stops one run
   * half-way".
   */
  openFor(hostname: string, now = Date.now()): { agreements: number; sessions: number } {
    const open = this.live(now).filter((entry) => entry.callerHost === hostname);
    return {
      agreements: open.length,
      sessions: new Set(open.map((entry) => entry.sessionId).filter((id) => id !== undefined)).size,
    };
  }
}
