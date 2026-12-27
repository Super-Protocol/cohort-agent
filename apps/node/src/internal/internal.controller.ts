import type { IdentityDocument } from '@cohort-agent/peer-attestation';
import {
  type HandshakeDecision,
  internalInitiateSchema,
  type NodeSessionState,
  type PublicNodeStatus,
} from '@cohort-agent/schemas';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Post,
} from '@nestjs/common';

import { InboundHandshakeService } from '../handshake/inbound-handshake.service.js';
import { OutboundHandshakeService } from '../handshake/outbound-handshake.service.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { PsiSessionService } from '../psi/psi-session.service.js';
import { NoSessionYet, SessionViewService } from '../session/session-view.service.js';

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
    @Inject(InboundHandshakeService) private readonly inbound: InboundHandshakeService,
    @Inject(OutboundHandshakeService) private readonly outbound: OutboundHandshakeService,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
    @Inject(PsiSessionService) private readonly psi: PsiSessionService,
    @Inject(SessionViewService) private readonly sessions: SessionViewService,
  ) {}

  @Get('identity')
  identityDocument(): IdentityDocument {
    return this.identity.document;
  }

  /**
   * This node's whole session state, for the dashboard container of this Pod
   * (SUP-1249).
   *
   * Localhost, like everything else here, and deliberately so: it carries the
   * inside of the perimeter — what the agent read and what it concluded — which
   * is served to the organization's own screen and to nothing else. What a peer
   * may see is `GET /internal/public-status`, which the gate publishes.
   */
  @Get('session')
  session(): NodeSessionState {
    return this.#orNoSession(() => this.sessions.session());
  }

  /**
   * The reduced document the gate serves to anybody: identity, boundary, the
   * verdicts this node reached about its peers, the outcomes of its handshakes.
   * Nothing derived from a record is in it.
   */
  @Get('public-status')
  publicStatus(): PublicNodeStatus {
    return this.#orNoSession(() => this.sessions.publicStatus());
  }

  /**
   * A node that has written no receipt has no session, and says so with a status
   * code rather than with an empty document: the dashboard renders "waiting for
   * the node", and an empty document would have it render a session with nothing
   * in it, which is a different claim.
   */
  #orNoSession<T>(read: () => T): T {
    try {
      return read();
    } catch (cause) {
      if (cause instanceof NoSessionYet) {
        throw new HttpException({ status: 'no-session', reason: cause.message }, HttpStatus.SERVICE_UNAVAILABLE);
      }
      throw cause;
    }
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
   * Start a handshake with a peer: the requester's half of architecture 2.3.
   *
   * The requester's half has to be driven by something, and that something is
   * the local agent (SUP-1248). Localhost-only, like everything else here, so it
   * is reachable from inside this Pod and from nowhere on the network — which is
   * why it needs no authentication of its own and must never be routed through
   * the Ingress. On a published cluster space nothing outside the Pod can reach
   * it at all, measured rather than assumed (architecture 2.7).
   *
   * Nothing about the handshake is relaxed by being started this way: the peer
   * is still attested first, the node still evaluates its own proposal against
   * its own boundary before anything is sent, and the body here can name a peer
   * organization and a proposal and nothing else. Where that organization is,
   * what cloud it runs in and which digests are approved for it stay the signed
   * pack's answer.
   */
  @Post('handshake/initiate')
  @HttpCode(200)
  async initiate(@Body() body: unknown): Promise<HandshakeDecision> {
    const parsed = internalInitiateSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
      );
    }
    return await this.outbound.initiate(parsed.data);
  }

  /**
   * A2A traffic of a session the gate admitted.
   *
   * A `PsiRound` is answered by the PSI session (SUP-1246): the responder half computes round 2
   * and the egress gateway is what produces the envelope that goes back. Every other schema is
   * still unimplemented and says so rather than acknowledging a request it did nothing with — the
   * criteria, the cohort handle and the identifiers come from the local agent (SUP-1248).
   */
  // 200 with an outcome in the body, like `/internal/exchange`: the gate relays
  // a node answer and turns a non-2xx into an ERROR envelope of its own, so a
  // status code here would be read as the handshake having failed.
  @Post('a2a')
  @HttpCode(200)
  async a2a(@Body() body: { session?: { id?: string; callerHost?: string }; body?: unknown }): Promise<unknown> {
    if (messageTypeOf(body.body) === 'PsiRound') {
      try {
        // The caller and the session come from the gate's envelope and never from the message:
        // the gate is the component that attested both, and a `PsiRound` names only a cohort
        // handle, which is in the published bundle (SUP-1246).
        return await this.psi.answerRound1({
          sessionId: body.session?.id ?? '',
          callerHost: body.session?.callerHost ?? '',
          envelope: body.body,
        });
      } catch (cause) {
        // The reason is this node's own; nothing about the session it is not running, and
        // nothing the library said (`@cohort-agent/psi` keeps that out of its messages).
        this.#logger.warn(`a PsiRound was refused: ${messageOf(cause)}`);
        return { status: 'refused', stage: 'psi', reason: messageOf(cause) };
      }
    }
    return {
      status: 'not-implemented',
      sessionId: body.session?.id ?? '',
      pending: 'the cohort computation and the criteria that open it are SUP-1248',
    };
  }
}

/**
 * The declared type of a payload, without validating it.
 *
 * Routing is not validation: the handler the message reaches is what checks it against the
 * published schema. A payload that declares nothing recognisable falls through to the
 * unimplemented answer rather than being matched against each schema in turn (ADR-004 decision 1).
 */
function messageTypeOf(envelope: unknown): string | undefined {
  if (envelope === null || typeof envelope !== 'object') return undefined;
  const parts = (envelope as { parts?: unknown }).parts;
  if (!Array.isArray(parts) || parts.length !== 1) return undefined;
  const part = parts[0] as { data?: unknown } | null;
  const data = part === null ? undefined : part.data;
  if (data === null || typeof data !== 'object') return undefined;
  const messageType = (data as { messageType?: unknown }).messageType;
  return typeof messageType === 'string' ? messageType : undefined;
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
