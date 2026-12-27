import type { IdentityDocument } from '@cohort-agent/peer-attestation';
import { type HandshakeDecision, internalInitiateSchema } from '@cohort-agent/schemas';
import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';

import { InboundHandshakeService } from '../handshake/inbound-handshake.service.js';
import { OutboundHandshakeService } from '../handshake/outbound-handshake.service.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';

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
  constructor(
    @Inject(InboundHandshakeService) private readonly inbound: InboundHandshakeService,
    @Inject(OutboundHandshakeService) private readonly outbound: OutboundHandshakeService,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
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
   * There is nothing to serve yet and this says so rather than acknowledging a
   * request it did nothing with: the typed messages are SUP-1244's egress
   * gateway and the cohort computation is SUP-1248. What it does prove, and what
   * the end-to-end suite asserts, is that the gate lets an admitted session
   * through to here and lets nothing else through at all.
   */
  // 200 with an outcome in the body, like `/internal/exchange`: the gate relays
  // a node answer and turns a non-2xx into an ERROR envelope of its own, so a
  // status code here would be read as the handshake having failed.
  @Post('a2a')
  @HttpCode(200)
  a2a(@Body() body: { session?: { id?: string } }): { status: 'not-implemented'; sessionId: string; pending: string } {
    return {
      status: 'not-implemented',
      sessionId: body.session?.id ?? '',
      pending: 'the typed A2A messages are SUP-1244 and the cohort computation is SUP-1248',
    };
  }
}
