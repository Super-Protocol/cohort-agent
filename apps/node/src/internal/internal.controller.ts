import type { IdentityDocument } from '@cohort-agent/peer-attestation';
import type { CohortCriteria, CohortResult, HandshakeDecision, SchemaName } from '@cohort-agent/schemas';
import { inspectEnvelope, sharedValidator } from '@cohort-agent/schemas';
import { Body, Controller, Get, HttpCode, Inject, Logger, Param, Post } from '@nestjs/common';

import { ClinicAgentService } from '../agent/clinic-agent.service.js';
import type { CohortAssessment, FeasibilityVerdict } from '../agent/contracts.js';
import { PharmaAgentService } from '../agent/pharma-agent.service.js';
import { SessionStateService } from '../agent/session-state.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { InboundHandshakeService } from '../handshake/inbound-handshake.service.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';

/**
 * Why the acknowledgement is an enum.
 *
 * The gate relays whatever this returns straight back to the caller, so an answer
 * from `/internal/a2a` crosses the boundary just as surely as a message does. It
 * is not an application message — the typed answer to a `CohortCriteria` is a
 * later `CohortResult` through the egress gateway — so it carries nothing but the
 * exchange it is about, the schema it accepted, and, when it refused, one of
 * these reasons. There is no field here a sentence could go in.
 */
export const A2A_REFUSALS = [
  'envelope-data-parts-only',
  'unknown-message-type',
  'schema-validation',
  'not-accepted-by-this-role',
  'no-dataset',
  'agent-error',
] as const;
export type A2aRefusal = (typeof A2A_REFUSALS)[number];

export type A2aAcknowledgement =
  | { accepted: true; exchangeHash: string; schema: SchemaName }
  | { accepted: false; exchangeHash: string; reason: A2aRefusal };

/**
 * The node's localhost surface. Only the gate, which shares the Pod, can reach
 * it: `node` binds 127.0.0.1 and the Ingress points at `gate`
 * (architecture 1.1).
 *
 * Everything here therefore assumes the caller has already been attested; the
 * gate is the component whose one job is to make that true. The one exception is
 * `GET /internal/identity`, which is how the gate obtains the document it
 * publishes — the keys that document names live in this process and nowhere else.
 */
@Controller('internal')
export class InternalController {
  readonly #logger = new Logger(InternalController.name);

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(InboundHandshakeService) private readonly inbound: InboundHandshakeService,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
    @Inject(ClinicAgentService) private readonly clinic: ClinicAgentService,
    @Inject(PharmaAgentService) private readonly pharma: PharmaAgentService,
    @Inject(SessionStateService) private readonly sessions: SessionStateService,
  ) {}

  @Get('identity')
  identityDocument(): IdentityDocument {
    return this.identity.document;
  }

  /**
   * The exchange request of an attested caller. The gate calls this and nothing
   * else does; the answer is the node's boundary decision and the gate turns an
   * ADMITTED into a session.
   */
  @Post('exchange')
  @HttpCode(200)
  async exchange(@Body() body: unknown): Promise<HandshakeDecision> {
    return await this.inbound.decide(body);
  }

  /**
   * A2A traffic of a session the gate admitted.
   *
   * The inbound half of the boundary discipline: DataPart only, the payload
   * validates against the schema it names, and a payload naming no advertised
   * schema is dropped without being matched against any of them (ADR-004 item 1).
   * Only then does a message reach an agent.
   */
  // 200 with an outcome in the body, like `/internal/exchange`: the gate relays
  // a node answer and turns a non-2xx into an ERROR envelope of its own, so a
  // status code here would be read as the handshake having failed.
  @Post('a2a')
  @HttpCode(200)
  async a2a(@Body() body: unknown): Promise<A2aAcknowledgement> {
    // The gate wraps the caller's A2A envelope as `{ session, body }` (SUP-1242's
    // `NodeClient.a2a`). The envelope itself is what the discipline applies to.
    const envelope = (body as { body?: unknown }).body ?? body;
    const inspection = inspectEnvelope(envelope);
    if (!inspection.ok || inspection.dataParts.length !== 1) {
      return { accepted: false, exchangeHash: '', reason: 'envelope-data-parts-only' };
    }

    const payload = inspection.dataParts[0] as { messageType?: unknown; exchangeHash?: unknown };
    const schema = payload.messageType;
    const exchangeHash = typeof payload.exchangeHash === 'string' ? payload.exchangeHash : '';
    if (typeof schema !== 'string' || !isAdvertised(schema)) {
      return { accepted: false, exchangeHash, reason: 'unknown-message-type' };
    }

    const validation = sharedValidator().validate(schema, payload);
    if (!validation.valid) {
      this.#logger.warn(`an inbound ${schema} did not validate: ${validation.errors.join('; ')}`);
      return { accepted: false, exchangeHash, reason: 'schema-validation' };
    }

    switch (schema) {
      case 'CohortCriteria':
        return await this.#onCriteria(payload as unknown as CohortCriteria);
      case 'CohortResult':
        return this.#onResult(payload as unknown as CohortResult);
      default:
        // `LabRequest` and `PsiRound` are the PSI party's inbound messages
        // (SUP-1246); refusing by role is a decision, not a gap, so it names a
        // reason rather than acknowledging a message nothing acted on.
        return { accepted: false, exchangeHash, reason: 'not-accepted-by-this-role' };
    }
  }

  /** The session state the dashboard renders (SUP-1249). Localhost only, never egress. */
  @Get('session')
  session(): {
    organization: string;
    assessments: readonly CohortAssessment[];
    verdicts: readonly FeasibilityVerdict[];
  } {
    return {
      organization: this.config.organization,
      assessments: this.sessions.assessments,
      verdicts: this.sessions.verdicts,
    };
  }

  @Get('session/:exchangeHash/conclusion')
  conclusion(@Param('exchangeHash') exchangeHash: string): { conclusion: string | null } {
    return { conclusion: this.sessions.conclusionLine(exchangeHash) };
  }

  async #onCriteria(criteria: CohortCriteria): Promise<A2aAcknowledgement> {
    if (this.config.boundary.datasetId === null) {
      return { accepted: false, exchangeHash: criteria.exchangeHash, reason: 'no-dataset' };
    }
    try {
      const assessment = await this.clinic.assess(criteria);
      this.sessions.recordAssessment(assessment);
      return { accepted: true, exchangeHash: criteria.exchangeHash, schema: 'CohortCriteria' };
    } catch (cause) {
      // The detail stays here, in this node's log: an error message from inside
      // the perimeter is the one thing that could carry a note across it.
      this.#logger.error(`the local agent failed for ${criteria.exchangeHash}: ${messageOf(cause)}`);
      return { accepted: false, exchangeHash: criteria.exchangeHash, reason: 'agent-error' };
    }
  }

  #onResult(result: CohortResult): A2aAcknowledgement {
    if (this.config.studyBriefFile === null) {
      return { accepted: false, exchangeHash: result.exchangeHash, reason: 'not-accepted-by-this-role' };
    }
    try {
      this.sessions.recordVerdict(this.pharma.consume(result));
      return { accepted: true, exchangeHash: result.exchangeHash, schema: 'CohortResult' };
    } catch (cause) {
      this.#logger.error(`the result for ${result.exchangeHash} could not be read: ${messageOf(cause)}`);
      return { accepted: false, exchangeHash: result.exchangeHash, reason: 'agent-error' };
    }
  }
}

const ADVERTISED: readonly string[] = ['CohortCriteria', 'LabRequest', 'PsiRound', 'CohortResult'];

function isAdvertised(schema: string): schema is SchemaName {
  return ADVERTISED.includes(schema);
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
