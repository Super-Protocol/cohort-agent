import {
  type AdmittedSession,
  type BudgetState,
  createEgressGateway,
  type EgressDecision,
  type EgressSendResult,
  type SealedEnvelope,
} from '@cohort-agent/egress';
import { PeerVerifier } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type { BoundaryMessage, SchemaName } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { policyVocabulary } from '../agent/vocabulary.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';

/** The header the gate requires on every request of an admitted session. */
const SESSION_HEADER = 'x-cohort-session';

export interface SendArgs {
  readonly peerHostname: string;
  /** The session id the peer's gate issued at ADMITTED. */
  readonly gateSessionId: string;
  readonly schema: SchemaName;
  readonly payload: unknown;
  readonly session: AdmittedSession;
  readonly budget?: BudgetState;
}

/**
 * The node's one way out (architecture 5.2, ADR-004 item 3).
 *
 * `packages/egress` is a pure function and `createEgressGateway` is what binds it
 * to a transport: the dispatch is captured in a closure and never handed back, so
 * a caller cannot reach the network with anything the rules did not produce. This
 * service is the only place in `apps/node` that holds such a gateway, and it is
 * the only place that opens a request to a peer with a message in it.
 *
 * Every decision — allowed or refused — writes the `egress.message` receipt, and
 * an allowed message is stored in the session bundle, because step 7 of `verify`
 * re-hashes a stored message against that span (ADR-006 decision 6).
 */
@Injectable()
export class EgressService {
  readonly #logger = new Logger(EgressService.name);

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPTS) private readonly receipts: NodeReceipts,
    @Inject(PeerVerifier) private readonly verifier: PeerVerifier,
  ) {}

  async send(args: SendArgs): Promise<EgressSendResult> {
    const gateway = createEgressGateway({
      config: { vocabulary: policyVocabulary(this.config.attributeClasses) },
      dispatch: (sealed) => this.#dispatch(args, sealed),
      onDecision: (decision) => this.#record(decision),
    });

    const result = await gateway.send({
      schema: args.schema,
      envelope: envelopeFor(args.payload),
      session: args.session,
      ...(args.budget === undefined ? {} : { budget: args.budget }),
    });

    if (result.decision === 'reject') {
      this.#logger.warn(`${args.schema} to ${args.peerHostname} refused by ${result.rule}: ${result.reason}`);
    }
    return result;
  }

  /**
   * Evaluate the rules and store nothing — what a caller uses to find out whether
   * a message *would* cross. It still writes a receipt, because a refusal that
   * left no trace would be the one step of a session a bundle could not account
   * for.
   */
  async evaluate(args: Omit<SendArgs, 'peerHostname' | 'gateSessionId'>): Promise<EgressSendResult> {
    return await this.send({ ...args, peerHostname: '', gateSessionId: '' });
  }

  async #dispatch(args: SendArgs, sealed: SealedEnvelope): Promise<unknown> {
    if (args.peerHostname === '') {
      // `evaluate`: the rules ran, nothing is sent. A sealed envelope with no peer
      // to send it to is not an error, it is the question that was asked.
      return { delivered: false };
    }
    const channel = this.verifier.channelFor(args.peerHostname);
    if (channel === null) {
      throw new Error(`there is no pinned channel to ${args.peerHostname}; the peer was not verified in this session`);
    }
    const response = await channel.fetch(new URL('/a2a', channel.origin), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        [SESSION_HEADER]: args.gateSessionId,
      },
      body: JSON.stringify(sealed.envelope),
    });
    if (!response.ok && response.status !== 403) {
      throw new Error(`${args.peerHostname} answered ${response.status} for /a2a`);
    }
    return await response.json();
  }

  async #record(decision: EgressDecision): Promise<void> {
    this.receipts.emit({ name: SPAN.egressMessage, attributes: { ...decision.receipt } });
    if (decision.decision !== 'allow') return;
    // The bundle holds every message that crossed, by hash: `verify` step 7
    // re-validates it against its schema and against the admitted k and width.
    await this.receipts.storeMessage(decision.messageHash, decision.payload satisfies BoundaryMessage);
  }
}

/** The A2A envelope a boundary message travels in: one DataPart, nothing else. */
export function envelopeFor(payload: unknown): unknown {
  return {
    kind: 'message',
    messageId: `m-${Date.now().toString(36)}`,
    role: 'agent',
    parts: [{ kind: 'data', data: payload }],
  };
}
