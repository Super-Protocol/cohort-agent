import {
  type AdmittedSession,
  createEgressGateway,
  type EgressDecision,
  type EgressReceiptAttributes,
  type EgressRequest,
  type EgressRuleId,
  type EgressSendResult,
  evaluateEgress,
  type PolicyVocabulary,
  type SealedEnvelope,
} from '@cohort-agent/egress';
import { hexDigest, PeerVerifier } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { BoundaryService } from '../boundary/boundary.service.js';
import { type SessionReceipts, SessionRecorders } from '../receipts/session-recorders.service.js';
import { SESSION_HEADER } from './session-header.js';

/**
 * The node's one way out (architecture 5.2, ADR-004 decision 3).
 *
 * `packages/egress` is the rules; this is the two transports they may reach and the receipt every
 * decision leaves. There is no third method and no way to obtain the dispatch: a caller hands over
 * a request and gets a decision back, so a message that any rule refused cannot be sent by
 * mistake.
 *
 * The two transports are the two directions a boundary message actually travels. `sendToPeer` is a
 * request over the pinned channel the peer verifier opened — the connection that was attested is
 * the connection that is used. `answerCaller` is the reply to a request an admitted session
 * already made: the node is not the HTTP client there, and the sealed envelope goes back through
 * its own gate. Both run the same rules over the same message.
 */
@Injectable()
export class EgressService {
  readonly #logger = new Logger(EgressService.name);

  constructor(
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
    @Inject(PeerVerifier) private readonly verifier: PeerVerifier,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
  ) {}

  /**
   * Evaluate and, if every rule allowed it, send to a peer over the channel that peer was
   * attested on.
   */
  async sendToPeer(args: {
    request: EgressRequest;
    hostname: string;
    vocabulary?: Partial<PolicyVocabulary>;
    /**
     * The session this crossing is filed under (ADR-010 §5.1).
     *
     * Passed by the caller that holds the agreement — the driver for its own act,
     * the PSI party for the exchange it is answering — because a crossing belongs
     * to the session the exchange belongs to, and this service answers several at
     * once. The default where none is given, which is every deployment that never
     * touches the console.
     *
     * The whole session handle rather than its receipts transport alone, because
     * a crossing writes **two** things that have to land together: the
     * `egress.message` span and the payload the span's `message.hash` names. Given
     * the transport only, this service had no way to reach the matching store and
     * wrote every payload into the rendered session's bundle instead (SUP-1437).
     */
    receipts?: SessionReceipts;
  }): Promise<EgressSendResult> {
    const channel = this.verifier.channelFor(args.hostname);
    if (channel === null) {
      // Not an egress rejection: the rules never ran. A caller that treated this as a refusal
      // would record a boundary decision that was never taken.
      throw new Error(`there is no pinned channel to ${args.hostname}; the peer was not verified`);
    }
    const sessionId = args.request.session.sessionId;
    return await this.#send(
      args.request,
      args.vocabulary,
      async (sealed: SealedEnvelope) => {
        const response = await channel.fetch(new URL('/a2a', channel.origin), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            [SESSION_HEADER]: sessionId,
          },
          body: JSON.stringify(sealed.envelope),
        });
        if (!response.ok) {
          throw new Error(`${args.hostname} answered ${response.status} for a ${sealed.schema}`);
        }
        return await response.json();
      },
      args.receipts,
    );
  }

  /**
   * Evaluate and, if every rule allowed it, hand the sealed envelope back to the caller whose
   * request this answers. The envelope travels in the HTTP response the gate is already holding.
   */
  async answerCaller(args: {
    request: EgressRequest;
    vocabulary?: Partial<PolicyVocabulary>;
    receipts?: SessionReceipts;
  }): Promise<EgressSendResult> {
    return await this.#send(
      args.request,
      args.vocabulary,
      async (sealed: SealedEnvelope) => sealed.envelope,
      args.receipts,
    );
  }

  /**
   * Run the rules without sending: what a caller uses to find out whether a message *would*
   * cross (SUP-1248).
   *
   * A refusal gets its receipt, because a refusal that left no trace would be the one step of a
   * session a bundle could not account for. An allowed message gets **neither a receipt nor a
   * place in the bundle**: `egress.message` with `egress.decision: allow` is the record of a
   * crossing, and `verify` step 7 re-hashes a stored message against exactly that span — so
   * writing one here would assert a crossing that never happened.
   */
  async evaluate(args: {
    request: EgressRequest;
    vocabulary?: Partial<PolicyVocabulary>;
    receipts?: SessionReceipts;
  }): Promise<EgressEvaluation> {
    const decision = evaluateEgress(args.request, {
      vocabulary: EgressService.vocabularyOf(args.request.session, args.vocabulary ?? {}),
      policyHashInForce: this.#policyHashInForce(),
    });
    if (decision.decision === 'reject') {
      (args.receipts ?? this.recorders.default).receipts.emit({
        name: SPAN.egressMessage,
        attributes: { ...decision.receipt },
      });
      this.#logger.warn(`egress refused a ${decision.receipt['message.schema']}: ${decision.rule}`);
      return { decision: 'reject', rule: decision.rule, reason: decision.reason, receipt: decision.receipt };
    }
    return { decision: 'allow', messageHash: decision.messageHash, receipt: decision.receipt };
  }

  /**
   * The vocabulary a message is checked against: the one the handshake admitted.
   *
   * Narrower than a node-wide list on purpose — a message may only name an attribute class *this
   * exchange* admitted. The criterion ids come from the `CohortCriteria` that opened the exchange
   * and are the caller's to declare (SUP-1248); a result that names one nobody declared is refused
   * by the string rule, which is the fail-closed direction.
   */
  static vocabularyOf(session: AdmittedSession, extra: Partial<PolicyVocabulary> = {}): PolicyVocabulary {
    return {
      purposes: extra.purposes ?? [],
      attributeClasses: extra.attributeClasses ?? [...session.scope.attributeClasses],
      criterionIds: extra.criterionIds ?? [],
      criterionValues: extra.criterionValues ?? [],
    };
  }

  async #send(
    request: EgressRequest,
    vocabulary: Partial<PolicyVocabulary> | undefined,
    dispatch: (sealed: SealedEnvelope) => Promise<unknown>,
    session: SessionReceipts = this.recorders.default,
  ): Promise<EgressSendResult> {
    // Built per send: the vocabulary is the admitted scope of *this* session, and the gateway
    // keeps no state between sends — the session and the budget travel in the request.
    const gateway = createEgressGateway({
      dispatch,
      config: {
        vocabulary: EgressService.vocabularyOf(request.session, vocabulary ?? {}),
        policyHashInForce: this.#policyHashInForce(),
      },
      onDecision: (decision) => this.#record(decision, session),
    });
    return await gateway.send(request);
  }

  /**
   * The meaning hash in force, in the spelling an admitted session carries
   * (ADR-010 §4.2).
   *
   * An admitted session writes a digest as 64 lower-case hex and the handshake
   * documents write it as `sha256/<base64url>` — two framings of the same 32
   * bytes, converted at the one seam the repository has for it (`hexDigest`,
   * `admitted-session.ts`). Read per send rather than held, because an apply
   * moves it and a gateway that had captured it would bound a message against a
   * boundary that is no longer the organization's.
   */
  #policyHashInForce(): string {
    return hexDigest(this.boundary.policyHash);
  }

  /**
   * The record of one crossing: the span, and — for a message that crossed — the payload it names.
   *
   * Both into the **same** session. `verify` step 7 re-hashes `messages/<message.hash>.json` of the
   * bundle the `egress.message` span is in, so a payload written anywhere else leaves that span
   * citing a file the reader has not been handed: `INCOMPLETE — N required parts missing`, one part
   * per admitted message, with the files sitting in another session's bundle (SUP-1437).
   */
  async #record(decision: EgressDecision, session: SessionReceipts): Promise<void> {
    session.receipts.emit({ name: SPAN.egressMessage, attributes: { ...decision.receipt } });
    if (decision.decision === 'reject') {
      this.#logger.warn(`egress refused a ${decision.receipt['message.schema']}: ${decision.rule}`);
      // A refused message is not stored: it may hold exactly what was refused, and the bundle is
      // publishable by construction (ADR-006).
      return;
    }
    await session.store.putMessage(decision.messageHash, decision.payload);
  }
}

/** What the rules said, with nothing sent and nothing stored. */
export type EgressEvaluation =
  | { decision: 'allow'; messageHash: string; receipt: EgressReceiptAttributes }
  | { decision: 'reject'; rule: EgressRuleId; reason: string; receipt: EgressReceiptAttributes };
