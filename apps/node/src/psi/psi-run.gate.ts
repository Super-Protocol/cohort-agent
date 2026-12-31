import { parseExchangeRequest } from '@cohort-agent/boundary';
import type { AdmittedSession } from '@cohort-agent/egress';
import type { ExchangeRequest, ExchangeResponse } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { BoundaryService } from '../boundary/boundary.service.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { OutboundHandshakeService } from '../handshake/outbound-handshake.service.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';

/**
 * Whether this node's own boundary permits running the protocol on an admitted exchange
 * (SUP-1274, ADR-003 item 1's `RunPsi`).
 *
 * A `PsiRound` and a `LabRequest` pass the egress gateway only on a session whose scope carries
 * `psi-cardinality` (`request-basis`), and the exchange's own `outputKind` is the kind of the
 * *result* — `range` for the storyboard. Until this gate existed a caller put the kind into the
 * session itself (`alsoAdmits`), which made the run the one boundary crossing Cedar declares an
 * action for and no policy decided. Now the kind enters the scope on an ALLOW and on nothing else,
 * so `ADMITTED` / `DECLINED` cover the run exactly as they cover the result.
 *
 * Both sides ask, each of its own boundary: the client before round 1 leaves and the responder
 * before it prepares its half. Neither is told the other's answer — a run needs a permit on both,
 * the same way an exchange needs one on both (architecture 4.4).
 *
 * The document evaluated is the exchange request that was admitted, with the action swapped for
 * `run-psi` and the output kind for `psi-cardinality`, and nothing else moved. That makes the
 * decision replayable: the span is a `handshake.policy.evaluate` whose `cedar.action` is `RunPsi`,
 * and the document it was taken over is derived from the admitted request by the one rule below,
 * so `verify` replays it exactly as it replays the handshake's own (architecture 7.1, SUP-1250).
 */
@Injectable()
export class PsiRunGate {
  readonly #logger = new Logger(PsiRunGate.name);

  constructor(
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
    @Inject(OutboundHandshakeService) private readonly outbound: OutboundHandshakeService,
    @Inject(AdmittedExchangeStore) private readonly admitted: AdmittedExchangeStore,
  ) {}

  /**
   * Decide a run, and on an ALLOW return the session that carries it.
   *
   * The returned session is a copy: the one handed in stays as the handshake admitted it, so a
   * declined run cannot leave a widened session behind for a later caller to send a round on.
   */
  async admit(args: PsiRunRequest): Promise<PsiRunDecision> {
    /* The run is decided over the agreement it rests on, so its evaluation and its
       archived document are filed where that exchange's handshake was
       (ADR-010 §5.1). */
    const session = this.recorders.forExchange(args.session.exchangeHash);
    const basis = this.#basisOf(args);
    if (basis === undefined) {
      // Not a refusal of a peer: this node cannot find the agreement the run would rest on, so
      // there is no document to decide over. Fail-closed, and an ERROR rather than a DECLINED,
      // because a missing agreement is a bug in this Pod and never a privacy decision (ADR-003
      // item 4).
      return { outcome: 'ERROR', reason: 'this node holds no admitted exchange request for this session' };
    }

    const request = runPsiRequestOf(basis);
    // The engine this decision is taken by, read once and kept to the archive below,
    // for the reason the handshake reads it once (SUP-1408).
    const engine = this.boundary.engine;
    let evaluation: Awaited<ReturnType<typeof engine.evaluate>>;
    try {
      evaluation = await engine.evaluate({
        request,
        side: args.side,
        round: 0,
        receipts: session.receipts,
        // Named for what it decided, so it cannot be read as the handshake's own evaluation of the
        // same round — the engine's default id is `<org>:<side>:<round>` and the two would collide.
        evaluationId: `${engine.policySet.organization}:run-psi:${args.side}`,
      });
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      this.#logger.error(`the boundary could not decide a PSI run: ${reason}`);
      return { outcome: 'ERROR', reason };
    }

    // The derived document, archived under its own exchange hash. It is not the handshake's
    // request — the action and the output kind moved — so without this the `run-psi` span names a
    // document no reader has, and `verify` step 5 has an evaluation it cannot replay (SUP-1250).
    await session.bundle.recordExchange({
      exchangeHash: evaluation.exchangeHash,
      request,
      entities: engine.entityStore.entities,
    });

    if (evaluation.decision === 'deny') {
      const reason = evaluation.authzen.context.reason_user.en;
      this.#logger.log(`a PSI run was DECLINED by this organization's boundary: ${reason}`);
      return { outcome: 'DECLINED', reason, policyHash: evaluation.policyHash, evaluation: evaluation.authzen };
    }

    return {
      outcome: 'ADMITTED',
      session: withPsiCardinality(args.session),
      policyHash: evaluation.policyHash,
      evaluation: evaluation.authzen,
    };
  }

  /**
   * The request this node agreed to for this exchange, from the side that holds it.
   *
   * A requester kept what it presented (`OutboundHandshakeService`); a responder kept what its own
   * engine permitted (`AdmittedExchangeStore`), and asking that store again also re-checks that
   * the caller and the gate session are the ones the agreement is bound to — so a run is decided
   * over a document this node holds for *this* peer on *this* session, never over one a message
   * described.
   *
   * Both sides are asked for the peer by trust domain, which is the evidence hostname the other
   * side was attested under: one exchange is put to every laboratory of a pass, so the hash alone
   * names a question and not a counterparty (SUP-1399).
   */
  #basisOf(args: PsiRunRequest): ExchangeRequest | undefined {
    if (args.side === 'requester') {
      return this.outbound.presentedRequest(args.session.exchangeHash, trustDomainOf(args.session.peerSpiffeId));
    }
    const admitted = this.admitted.find(
      args.session.exchangeHash,
      trustDomainOf(args.session.peerSpiffeId),
      args.session.sessionId,
    );
    return admitted?.request;
  }
}

export interface PsiRunRequest {
  /** The session the handshake admitted, as `admittedSessionOf` built it. */
  readonly session: AdmittedSession;
  /** Which half of the run this node is: the PSI client or the PSI server. */
  readonly side: 'requester' | 'responder';
}

export type PsiRunDecision =
  | {
      readonly outcome: 'ADMITTED';
      /** The admitted session with `psi-cardinality` in its scope, and nothing else changed. */
      readonly session: AdmittedSession;
      readonly policyHash: string;
      readonly evaluation: ExchangeResponse;
    }
  | {
      readonly outcome: 'DECLINED';
      /** The engine's own words, which is the line the storyboard puts on screen. */
      readonly reason: string;
      readonly policyHash: string;
      readonly evaluation: ExchangeResponse;
    }
  | { readonly outcome: 'ERROR'; readonly reason: string };

/**
 * The `RunPsi` document, derived from the admitted exchange request.
 *
 * Two fields move and no others: the action, and the output kind — which is `psi-cardinality`
 * because that is what a run produces, whatever kind the result it serves will be reported as. The
 * `k`, the width, the attribute classes and the three passport fields are the ones the handshake
 * settled, so the run is decided under the scope the exchange was decided under and not under one
 * the caller chose afterwards.
 *
 * Exported because it is the rule `verify` replays with: given the request in the session bundle,
 * this is the only document a `RunPsi` evaluation can have been taken over.
 */
export function runPsiRequestOf(basis: ExchangeRequest): ExchangeRequest {
  return parseExchangeRequest({
    ...basis,
    action: { name: 'run-psi' },
    context: { ...basis.context, outputKind: 'psi-cardinality' },
  });
}

/** The same session, with the output kind an ALLOW on `RunPsi` admits. */
function withPsiCardinality(session: AdmittedSession): AdmittedSession {
  if (session.scope.outputKinds.includes('psi-cardinality')) return session;
  return { ...session, scope: { ...session.scope, outputKinds: [...session.scope.outputKinds, 'psi-cardinality'] } };
}

/**
 * The evidence hostname inside a node's SPIFFE id. The trust domain *is* that hostname
 * (architecture 1.2), which is what makes it comparable with the caller host the gate attested.
 */
function trustDomainOf(spiffeId: string): string {
  const match = /^spiffe:\/\/([^/]+)\//.exec(spiffeId);
  return match?.[1] ?? '';
}
