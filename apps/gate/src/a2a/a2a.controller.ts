import { Body, Controller, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { NodeClient } from '../node/node-client.service.js';
import type { AdmittedSession } from '../session/session.store.js';
import { SessionGuard } from './session.guard.js';

/**
 * A2A traffic of an admitted session, forwarded to `node` on localhost.
 *
 * The A2A payloads themselves are SUP-1244's; the gate only decides whether a request is
 * allowed to reach the node at all.
 */
@Controller('a2a')
@UseGuards(SessionGuard)
export class A2aController {
  constructor(@Inject(NodeClient) private readonly node: NodeClient) {}

  @Post()
  @HttpCode(200)
  async rpc(@Body() body: unknown, @Req() request: Request & { cohortSession?: AdmittedSession }): Promise<unknown> {
    const session = request.cohortSession as AdmittedSession;
    return this.node.a2a(body, { id: session.id, callerHost: session.callerHost });
  }
}
