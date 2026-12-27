import { randomUUID } from 'node:crypto';
import { BoundaryError, exchangeHash, proposeCounter } from '@cohort-agent/boundary';
import { SPAN } from '@cohort-agent/receipts';
import type { AdmittedCaller, ExchangeRequest, HandshakeDecision, HandshakeStage } from '@cohort-agent/schemas';
import { internalExchangeSchema } from '@cohort-agent/schemas';
import { Inject, Injectable } from '@nestjs/common';

import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';

/**
 * The responder's half (architecture 2.4).
 *
 * Reached only after the gate has verified the caller's Deployment Evidence over
 * a pinned channel and checked that the caller holds the key its identity
 * document lists. What arrives here is therefore a set of facts the gate
 * established itself, and the only thing this service adds is the boundary
 * decision — plus, on a first refusal, at most one counter-proposal derived from
 * its own policies.
 */
@Injectable()
export class InboundHandshakeService {
  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPTS) private readonly receipts: NodeReceipts,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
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
      return this.errorFrom(cause, UNKNOWN_HASH);
    }

    // The gate already compared the body against the hash its hello announced;
    // doing it again costs nothing and means the node's receipt records a hash it
    // computed rather than one it was handed.
    if (hash !== caller.exchangeHash) {
      return this.finish({
        outcome: 'ERROR',
        stage: 'error.protocol',
        reason: `the request hashes to ${hash} where the admitted caller was attested for ${caller.exchangeHash}`,
        exchangeHash: hash,
      });
    }

    const mismatch = this.principalMismatch(caller, exchangeRequest);
    if (mismatch !== undefined) {
      // Not a boundary decision: the request is malformed *for this caller*. The
      // policies do not read `principal.*` today, so the decision would not move
      // — but the receipt and the replay would name somebody else's principal,
      // and a session that cannot be attributed is worse than no session.
      return this.finish({ outcome: 'ERROR', stage: 'error.pre-check', reason: mismatch, exchangeHash: hash });
    }

    try {
      const evaluation = await this.boundary.engine.evaluate({
        request: exchangeRequest,
        side: 'responder',
        round: 0,
        receipts: this.receipts,
      });

      if (evaluation.decision === 'permit') {
        return this.finish({
          outcome: 'ADMITTED',
          stage: 'boundary.admitted',
          reason: evaluation.authzen.context.reason_user.en,
          exchangeHash: hash,
          policyHash: evaluation.policyHash,
          evaluation: evaluation.authzen,
          passport: {
            jti: randomUUID(),
            exchangeHash: hash,
            issuedAt: new Date().toISOString(),
            // Stage 2 reads the ceiling from this node's own pack. SUP-1247
            // replaces it with the scope of the passport the caller presents,
            // without changing a policy (ADR-003, consequences).
            scope: { kMin: exchangeRequest.context.minSampleSize, kMax: this.config.boundary.passportScope.kMax },
          },
        });
      }

      const counterProposal = await proposeCounter({
        engine: this.boundary.engine,
        request: exchangeRequest,
        receipts: this.receipts,
      });

      return this.finish({
        outcome: 'DECLINED',
        stage: 'boundary.responder',
        reason: evaluation.authzen.context.reason_user.en,
        exchangeHash: hash,
        policyHash: evaluation.policyHash,
        evaluation: evaluation.authzen,
        ...(counterProposal === undefined ? {} : { counterProposal }),
      });
    } catch (cause) {
      return this.errorFrom(cause, hash);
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

  private errorFrom(cause: unknown, hash: string): HandshakeDecision {
    const stage: HandshakeStage =
      cause instanceof BoundaryError && cause.stage === 'engine' ? 'error.engine' : 'error.pre-check';
    return this.finish({
      outcome: 'ERROR',
      stage,
      reason: cause instanceof Error ? cause.message : String(cause),
      exchangeHash: hash,
    });
  }

  private finish(decision: HandshakeDecision): HandshakeDecision {
    this.receipts.emit({
      name: SPAN.handshakeOutcome,
      attributes: { outcome: decision.outcome, stage: decision.stage, reason: decision.reason },
      status: decision.outcome === 'ERROR' ? 'error' : 'ok',
    });
    return decision;
  }
}

/** Stands in for the hash of a request that could not be read at all. */
const UNKNOWN_HASH = `sha256/${'A'.repeat(43)}`;
