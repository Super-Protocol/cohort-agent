import { X509Certificate } from 'node:crypto';

import { BoundaryError, exchangeHash, proposeCounter } from '@cohort-agent/boundary';
import { type IdentityDocument, identityHashOf, sha256Of, svidOf } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type {
  AdmittedCaller,
  AdmittedPassport,
  ExchangeRequest,
  HandshakeDecision,
  HandshakeStage,
} from '@cohort-agent/schemas';
import { internalExchangeSchema } from '@cohort-agent/schemas';
import { Inject, Injectable } from '@nestjs/common';

import { BoundaryService } from '../boundary/boundary.service.js';
import { PassportService } from '../passport/passport.service.js';
import { type SessionReceipts, SessionRecorders } from '../receipts/session-recorders.service.js';
import { AdmittedExchangeStore } from './admitted-exchange.store.js';

/**
 * The responder's half (architecture 2.4).
 *
 * Reached only after the gate has verified the caller's Deployment Evidence over
 * a pinned channel and checked that the caller holds the key its identity
 * document lists. What arrives here is therefore a set of facts the gate
 * established itself, and the only thing this service adds is the boundary
 * decision — plus the passport check and, on a first refusal, at most one
 * counter-proposal derived from its own policies.
 *
 * An ADMITTED decision is also recorded in `AdmittedExchangeStore`: the responder has to remember
 * what it agreed to, or a later message on the session can only be checked against itself
 * (SUP-1248). The proposal it admitted is recorded in the session projection too, because that
 * store expires an agreement and the console reads what happened (SUP-1347).
 *
 * The order matters: the passport chain is checked **before** the engine. The
 * two `within-passport-*` policies decide on `context.passportKMin` and
 * `context.passportKMax`, so until the chain has been verified against those
 * numbers they are a claim the caller made about itself and the ceiling forbids
 * nothing a caller did not want forbidden (ADR-005 item 4, architecture 4.2).
 */
@Injectable()
export class InboundHandshakeService {
  constructor(
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(PassportService) private readonly passports: PassportService,
    @Inject(AdmittedExchangeStore) private readonly admitted: AdmittedExchangeStore,
  ) {}

  async decide(body: unknown): Promise<HandshakeDecision> {
    const parsed = internalExchangeSchema.safeParse(body);
    if (!parsed.success) {
      /* A body this node cannot read names no session either, so its refusal is
         filed under this deployment's own — which is what every receipt of a
         malformed exchange was filed under before ADR-010 §5.1 and still is. */
      return this.finish(this.recorders.default, {
        outcome: 'ERROR',
        stage: 'error.protocol',
        reason: `the gate's envelope does not match the published schema: ${parsed.error.issues
          .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
          .join('; ')}`,
        exchangeHash: UNKNOWN_HASH,
      });
    }

    const { caller, exchangeRequest } = parsed.data;
    /*
     * The store this exchange's receipts are filed in, decided **once**, here,
     * before a single span is written (ADR-010 §5.1, shape 2).
     *
     * The requester's id arrives in the hello and the gate forwards it; a caller
     * that named none — every `0.1.8` requester, and the bootstrap act — files
     * under this deployment's own `COHORT_SESSION_ID`, exactly as before. Opened
     * rather than looked up, because the responder has not seen this session
     * before: the id is the *caller's*, and this is the first thing on this node
     * that knows about it.
     */
    if (this.recorders.stopped(caller.requesterSessionId)) {
      /* A session an operator ended here admits nothing new (ADR-010 §5.1). A
         caller may well handshake again — the controller's own answer says a peer
         re-handshakes after a stop — but it gets a **new** session for it, because
         admitting this one would record an agreement, a crossing and a result
         under a session whose rail already has its one end.

         Filed under the default store, like every refusal about a session this
         node will not open: a span in the stopped store would be the very thing
         the refusal exists to prevent. `error.pre-check` because nothing was
         evaluated — no boundary decision was taken and nothing about the caller's
         evidence is in question, which are the other two ways to refuse here. */
      return this.finish(this.recorders.default, {
        outcome: 'ERROR',
        stage: 'error.pre-check',
        reason: `session ${String(caller.requesterSessionId)} was stopped by an operator of this organization`,
        exchangeHash: UNKNOWN_HASH,
      });
    }

    const session =
      caller.requesterSessionId === undefined
        ? this.recorders.default
        : await this.recorders.open(caller.requesterSessionId);

    let hash: string;
    try {
      hash = await exchangeHash(exchangeRequest);
    } catch (cause) {
      return this.errorFrom(session, cause, UNKNOWN_HASH, caller.hostname);
    }

    // The gate already compared the body against the hash its hello announced;
    // doing it again costs nothing and means the node's receipt records a hash it
    // computed rather than one it was handed.
    if (hash !== caller.exchangeHash) {
      return this.finish(
        session,
        {
          outcome: 'ERROR',
          stage: 'error.protocol',
          reason: `the request hashes to ${hash} where the admitted caller was attested for ${caller.exchangeHash}`,
          exchangeHash: hash,
        },
        caller.hostname,
      );
    }

    const mismatch = this.principalMismatch(caller, exchangeRequest) ?? (await this.envelopeMismatch(caller));
    if (mismatch !== undefined) {
      // Not a boundary decision: the request is malformed *for this caller*. The
      // policies do not read `principal.*` today, so the decision would not move
      // — but the receipt and the replay would name somebody else's principal,
      // and a session that cannot be attributed is worse than no session.
      return this.finish(
        session,
        { outcome: 'ERROR', stage: 'error.pre-check', reason: mismatch, exchangeHash: hash },
        caller.hostname,
      );
    }

    /* The engine this exchange is decided by, read **once**, here, and kept to
       every evaluation and archive below.

       "the entity set it is about to be evaluated with" is only true of a set
       this responder holds on to: the archive precedes the decision, an apply
       lands between them (ADR-010 §2.2), and the classes slot moves the entity
       set without moving the meaning hash. Reading the engine again at the
       evaluation would decide against facts this file does not carry, and
       `verify` — which rebuilds the store from it and compares its hash to the
       one the receipt names (`steps/cedar.ts`) — would fail the Cedar step of a
       session in which nobody did anything wrong (SUP-1408). */
    const engine = this.boundary.engine;

    // Everything this side will be asked to justify, archived before it decides anything: the
    // canonical request and the entity set it is about to be evaluated with, the caller's identity
    // document and Deployment Evidence as the gate fetched them, the proof the caller signed, and
    // the chain it presented (ADR-006 decision 5). Archived even for a request that is about to be
    // refused — a refusal a reader cannot replay is a refusal they have to take on trust.
    //
    // The evidence is archived here and not only where this node verifies the same peer on the way
    // out, because a session may never call it back: the arc SUP-1453 was found on stopped when the
    // responder could not gather from a laboratory, so the sponsor it had just admitted was the one
    // participant its bundle could not be re-checked for.
    await session.bundle.recordExchange({
      exchangeHash: hash,
      request: exchangeRequest,
      entities: engine.entityStore.entities,
    });
    await session.bundle.recordCaller(caller);
    await session.bundle.recordProof(caller.hostname, caller.proofJws);
    await session.bundle.recordPassports(caller.passportChain);

    // The scope the request claims, checked against the chain that grants it,
    // before any policy reads a number out of that context.
    let passport: AdmittedPassport;
    try {
      const checked = await this.passports.verify({
        caller,
        request: exchangeRequest,
        exchangeHash: hash,
        receipts: session.receipts,
      });
      if (!checked.ok) {
        return this.finish(
          session,
          {
            outcome: 'BLOCKED',
            stage: `passport.${checked.stage}` as HandshakeStage,
            reason: `${checked.reason}: ${checked.detail}`,
            exchangeHash: hash,
          },
          caller.hostname,
        );
      }
      passport = checked.admitted;
    } catch (cause) {
      return this.errorFrom(session, cause, hash, caller.hostname);
    }

    try {
      const evaluation = await engine.evaluate({
        request: exchangeRequest,
        side: 'responder',
        round: 0,
        receipts: session.receipts,
      });

      if (evaluation.decision === 'permit') {
        const decision = this.finish(
          session,
          {
            outcome: 'ADMITTED',
            stage: 'boundary.admitted',
            reason: evaluation.authzen.context.reason_user.en,
            exchangeHash: hash,
            policyHash: evaluation.policyHash,
            evaluation: evaluation.authzen,
            passport,
          },
          caller.hostname,
        );
        // What was agreed, kept, so a later message on this session can be held to it rather than
        // to its own contents (SUP-1248). The gate issues the session id after this answer, so the
        // id is not here; the caller, the exchange and the proposal are, and those are what an
        // inbound message is bound against.
        const agreement = this.admitted.record({
          caller,
          request: exchangeRequest,
          decision,
          // The set this very evaluation ran against, not the one in force when a
          // later message arrives: an apply closes the agreements admitted under
          // the boundary it replaced (ADR-010 §4.2), so the agreement has to
          // carry the boundary it was reached under.
          //
          // Both hashes, because the officer's sentence compiles into the
          // policies *and* into `entities.json`: a narrowed `classes` slot moves
          // the entity store and leaves the meaning hash where it was, so the
          // meaning hash alone cannot tell "reached under the set in force" from
          // "reached under the catalogue the officer has since cut" (SUP-1412).
          boundary: { policyHash: evaluation.policyHash, entitiesHash: evaluation.entitiesHash },
        });
        // And kept for as long as the session, where the console reads it. The store above expires
        // an agreement with the gate's session lifetime, because an expired agreement is no longer
        // something a message may be held to; what this node admitted does not expire, and the
        // console is read long after the exchange (SUP-1347).
        if (agreement !== null) session.projection.exchangeAdmitted(agreement.callerHost, agreement.proposal);
        // And the interior of this arc files where its handshake did: the agent,
        // the PSI party and the egress gateway each hold this exchange hash and
        // resolve the session from it (§5.1, shape 2).
        this.recorders.bindExchange(hash, caller.requesterSessionId);
        return decision;
      }

      const counterProposal = await proposeCounter({
        engine,
        request: exchangeRequest,
        receipts: session.receipts,
        // Each probe is a real evaluation with its own receipt and its own exchange hash, so each
        // needs its own archived request or step 5 has a span it cannot replay. The probes run on
        // the engine above and archive the entity set of that same engine: a probe is an
        // evaluation like any other and is replayed like any other (SUP-1408).
        archive: (probe) =>
          session.bundle.recordExchange({
            exchangeHash: probe.exchangeHash,
            request: probe.request,
            entities: engine.entityStore.entities,
          }),
      });

      return this.finish(
        session,
        {
          outcome: 'DECLINED',
          stage: 'boundary.responder',
          reason: evaluation.authzen.context.reason_user.en,
          exchangeHash: hash,
          policyHash: evaluation.policyHash,
          evaluation: evaluation.authzen,
          ...(counterProposal === undefined ? {} : { counterProposal }),
        },
        caller.hostname,
      );
    } catch (cause) {
      return this.errorFrom(session, cause, hash, caller.hostname);
    }
  }

  /**
   * The subject of an exchange request must be the caller the gate attested.
   *
   * The comparison is against the **stable** SPIFFE id derived from the attested
   * facts — the caller's evidence hostname, which is its trust domain, and the
   * first 12 hex of the evidence digest the gate observed — because that is what
   * the Cedar principal is (architecture 4.1). An attested Lab A submitting a
   * request whose principal is Pharma's is refused here, before the engine.
   */
  private principalMismatch(caller: AdmittedCaller, request: ExchangeRequest): string | undefined {
    const expected = `spiffe://${caller.hostname}/cohort-agent/node/${caller.evidenceDigest.slice(0, 12)}`;
    if (request.subject.id === expected) return undefined;
    return `the attested caller is ${expected}, and the request names ${request.subject.id} as its principal`;
  }

  /**
   * The envelope must be internally consistent before anything is read out of it.
   *
   * The gate established every fact here itself, and the node still checks that
   * the document it forwarded is the document those facts summarise: the identity
   * key the passport chain is verified against comes out of that document, so a
   * node that took the summary on trust would be trusting a field where it could
   * be trusting a signature. A mismatch is a bug in this Pod, not a message from
   * a peer, which is why it is an ERROR and not a refusal.
   */
  private async envelopeMismatch(caller: AdmittedCaller): Promise<string | undefined> {
    const identity = caller.identity;
    if (identity.hostname !== caller.hostname) {
      return `the forwarded identity document names ${identity.hostname} and the attested caller is ${caller.hostname}`;
    }
    if (identity.evidenceDigest !== caller.evidenceDigest) {
      return `the forwarded identity document names digest ${identity.evidenceDigest} and the caller was attested for ${caller.evidenceDigest}`;
    }
    if (identity.keys.identity.kid !== caller.keyId) {
      return `the forwarded identity document lists identity key ${identity.keys.identity.kid} and the caller proved ${caller.keyId}`;
    }
    if (svidOf(identity) !== svidOf({ spiffeId: caller.spiffeId, instance: caller.instance })) {
      return `the forwarded identity document publishes ${svidOf(identity)} and the envelope names ${svidOf({ spiffeId: caller.spiffeId, instance: caller.instance })}`;
    }
    // The published schema and the verifier's own type describe the same document; the two
    // declarations differ only in how strictly they type a JWK.
    const hash = await identityHashOf(identity as unknown as IdentityDocument);
    if (hash !== caller.identityHash) {
      return `the forwarded identity document hashes to ${hash} and the envelope names ${caller.identityHash}`;
    }
    /*
     * And the leaf the evidence travelled over is the leaf the envelope
     * fingerprinted (SUP-1453).
     *
     * Checked here because the pair is archived into the session bundle and
     * `verify` re-checks exactly this binding — an archived leaf whose fingerprint
     * is not the one the receipts name is a FAILED verdict on a reader's machine,
     * days later, for a session nothing was wrong with. A mismatch is a bug in this
     * Pod, so it is better said now.
     *
     * The evidence bundle's own bytes are **not** re-derived here. What
     * `evidenceDigest` names is the measured deployment inside a JWS the cloud's
     * PKI signed, and re-deriving it would mean this node verifying attestation —
     * which is `PeerVerifier`'s work and the gate's place in the chain
     * (architecture 2.4).
     */
    let fingerprint: string;
    try {
      fingerprint = await sha256Of(new Uint8Array(new X509Certificate(caller.tlsLeafPem).raw));
    } catch (cause) {
      return `the forwarded TLS leaf of ${caller.hostname} does not parse: ${cause instanceof Error ? cause.message : String(cause)}`;
    }
    if (fingerprint !== caller.tlsFingerprint) {
      return `the forwarded TLS leaf fingerprints to ${fingerprint} and the envelope names ${caller.tlsFingerprint}`;
    }
    return undefined;
  }

  private errorFrom(session: SessionReceipts, cause: unknown, hash: string, hostname?: string): HandshakeDecision {
    const stage: HandshakeStage =
      cause instanceof BoundaryError && cause.stage === 'engine' ? 'error.engine' : 'error.pre-check';
    return this.finish(
      session,
      {
        outcome: 'ERROR',
        stage,
        reason: cause instanceof Error ? cause.message : String(cause),
        exchangeHash: hash,
      },
      hostname,
    );
  }

  /**
   * The closing receipt. `peer.hostname` is the caller the gate attested and
   * `exchange.hash` the request this outcome is about, so a reader can tell whose
   * outcome it is and the session view can join it to its Cedar evaluation
   * (SUP-1249). Absent before the envelope parsed, because then there is no
   * caller to name.
   */
  private finish(session: SessionReceipts, decision: HandshakeDecision, hostname?: string): HandshakeDecision {
    session.receipts.emit({
      name: SPAN.handshakeOutcome,
      attributes: {
        outcome: decision.outcome,
        stage: decision.stage,
        reason: decision.reason,
        'exchange.hash': decision.exchangeHash,
        side: 'responder',
        ...(hostname === undefined ? {} : { 'peer.hostname': hostname }),
      },
      status: decision.outcome === 'ERROR' ? 'error' : 'ok',
    });
    return decision;
  }
}

/** Stands in for the hash of a request that could not be read at all. */
const UNKNOWN_HASH = `sha256/${'A'.repeat(43)}`;
