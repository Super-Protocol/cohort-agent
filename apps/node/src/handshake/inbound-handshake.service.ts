import { BoundaryError, exchangeHash, proposeCounter } from '@cohort-agent/boundary';
import { type IdentityDocument, identityHashOf, svidOf } from '@cohort-agent/peer-attestation';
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
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';
import { SessionBundleService } from '../receipts/session-bundle.service.js';
import { SessionProjection } from '../session/session-projection.service.js';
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
    @Inject(RECEIPTS) private readonly receipts: NodeReceipts,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(PassportService) private readonly passports: PassportService,
    @Inject(AdmittedExchangeStore) private readonly admitted: AdmittedExchangeStore,
    @Inject(SessionBundleService) private readonly bundle: SessionBundleService,
    @Inject(SessionProjection) private readonly projection: SessionProjection,
  ) {}

  async decide(body: unknown): Promise<HandshakeDecision> {
    const parsed = internalExchangeSchema.safeParse(body);
    if (!parsed.success) {
      return this.finish({
        outcome: 'ERROR',
        stage: 'error.protocol',
        reason: `the gate's envelope does not match the published schema: ${parsed.error.issues
          .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
          .join('; ')}`,
        exchangeHash: UNKNOWN_HASH,
      });
    }

    const { caller, exchangeRequest } = parsed.data;
    let hash: string;
    try {
      hash = await exchangeHash(exchangeRequest);
    } catch (cause) {
      return this.errorFrom(cause, UNKNOWN_HASH, caller.hostname);
    }

    // The gate already compared the body against the hash its hello announced;
    // doing it again costs nothing and means the node's receipt records a hash it
    // computed rather than one it was handed.
    if (hash !== caller.exchangeHash) {
      return this.finish(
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
        { outcome: 'ERROR', stage: 'error.pre-check', reason: mismatch, exchangeHash: hash },
        caller.hostname,
      );
    }

    // Everything this side will be asked to justify, archived before it decides anything: the
    // canonical request and the entity set it is about to be evaluated with, the caller's identity
    // document as the gate fetched it, the proof the caller signed, and the chain it presented
    // (ADR-006 decision 5). Archived even for a request that is about to be refused — a refusal a
    // reader cannot replay is a refusal they have to take on trust.
    await this.bundle.recordExchange({
      exchangeHash: hash,
      request: exchangeRequest,
      entities: this.boundary.engine.entityStore.entities,
    });
    await this.bundle.recordCallerIdentity(caller.hostname, caller.identity);
    await this.bundle.recordProof(caller.hostname, caller.proofJws);
    await this.bundle.recordPassports(caller.passportChain);

    // The scope the request claims, checked against the chain that grants it,
    // before any policy reads a number out of that context.
    let passport: AdmittedPassport;
    try {
      const checked = await this.passports.verify({ caller, request: exchangeRequest, exchangeHash: hash });
      if (!checked.ok) {
        return this.finish(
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
      return this.errorFrom(cause, hash, caller.hostname);
    }

    try {
      const evaluation = await this.boundary.engine.evaluate({
        request: exchangeRequest,
        side: 'responder',
        round: 0,
        receipts: this.receipts,
      });

      if (evaluation.decision === 'permit') {
        const decision = this.finish(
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
          // the hash it replaced (ADR-010 §4.2), so the agreement has to carry
          // the hash it was reached under.
          policyHash: evaluation.policyHash,
        });
        // And kept for as long as the session, where the console reads it. The store above expires
        // an agreement with the gate's session lifetime, because an expired agreement is no longer
        // something a message may be held to; what this node admitted does not expire, and the
        // console is read long after the exchange (SUP-1347).
        if (agreement !== null) this.projection.exchangeAdmitted(agreement.callerHost, agreement.proposal);
        return decision;
      }

      const counterProposal = await proposeCounter({
        engine: this.boundary.engine,
        request: exchangeRequest,
        receipts: this.receipts,
        // Each probe is a real evaluation with its own receipt and its own exchange hash, so each
        // needs its own archived request or step 5 has a span it cannot replay.
        archive: (probe) =>
          this.bundle.recordExchange({
            exchangeHash: probe.exchangeHash,
            request: probe.request,
            entities: this.boundary.engine.entityStore.entities,
          }),
      });

      return this.finish(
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
      return this.errorFrom(cause, hash, caller.hostname);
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
    return undefined;
  }

  private errorFrom(cause: unknown, hash: string, hostname?: string): HandshakeDecision {
    const stage: HandshakeStage =
      cause instanceof BoundaryError && cause.stage === 'engine' ? 'error.engine' : 'error.pre-check';
    return this.finish(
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
  private finish(decision: HandshakeDecision, hostname?: string): HandshakeDecision {
    this.receipts.emit({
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
