import { type PublicNodeStatus, publicNodeStatusSchema } from '@cohort-agent/schemas';
import { Controller, Get, HttpException, HttpStatus, Inject, Logger } from '@nestjs/common';

import { NodeClient } from '../node/node-client.service.js';
import { InboundVerdicts } from './inbound-verdicts.service.js';

/**
 * The one public, read-only surface the demo dashboard subscribes to (SUP-1249).
 *
 * It answers with the node's own reduced status document — identity, boundary,
 * handshake outcomes, and the verdicts this side reached about other nodes —
 * merged with the gate's inbound half. The merge is the only thing this
 * controller does: it adds no field of its own, so there is no value on the
 * filmed board that some node did not write a receipt for.
 *
 * What it does **not** carry is the inside of the perimeter. Notes, counts, the
 * agent's conclusion and the sizes of any set stay on `GET /internal/session`,
 * which is localhost-only and reaches the dashboard container of this Pod alone.
 * The reduced document is exactly what the organization is willing to say about
 * itself in public, which is what makes a multi-node board possible without a
 * second trust decision.
 *
 * Unauthenticated, like the identity document and the Agent Card next to it: it
 * is a status page, every value in it is published by design, and requiring a
 * handshake to read a status page would mean the dashboard needed one.
 */
@Controller('public')
export class PublicStatusController {
  readonly #logger = new Logger(PublicStatusController.name);

  constructor(
    @Inject(NodeClient) private readonly node: NodeClient,
    @Inject(InboundVerdicts) private readonly inbound: InboundVerdicts,
  ) {}

  @Get('status')
  async status(): Promise<PublicNodeStatus> {
    const answer = await this.node.publicStatus();
    if (answer === null) {
      // The node has written no receipt yet, so there is no session to report.
      // A status page that answered with an empty document would have the board
      // render a session with nothing in it, which is a different claim.
      throw new HttpException({ status: 'no-session' }, HttpStatus.SERVICE_UNAVAILABLE);
    }

    const parsed = publicNodeStatusSchema.safeParse(answer);
    if (!parsed.success) {
      this.#logger.error(`node answered with a status that does not match the published schema: ${parsed.error}`);
      throw new HttpException({ status: 'node-malformed' }, HttpStatus.BAD_GATEWAY);
    }

    const status = parsed.data;
    return {
      ...status,
      // Both directions, the node's own first. A peer this node verified *and*
      // was called by appears twice on purpose: those are two observations, made
      // at different moments over different channels, and a screen that
      // collapsed them into one would be claiming something neither says.
      peerVerdicts: [...status.peerVerdicts, ...this.inbound.verdicts],
    };
  }
}
