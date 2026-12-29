import {
  type BoundaryChangeRequest,
  type BoundaryProposal,
  boundaryChangeRequestSchema,
  type ConsoleBoundary,
  type ConsolePeers,
  type PeerApprovalChangeRequest,
  type PeerApprovalProposal,
  peerApprovalChangeRequestSchema,
  type SessionList,
  type SessionStart,
  sessionStartRequestSchema,
} from '@cohort-agent/schemas';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Post,
} from '@nestjs/common';
import type { ZodType } from 'zod';

import { SessionViewService } from '../session/session-view.service.js';
import { ConsoleRejection, ConsoleService, NoPolicyLoaded } from './console.service.js';

/**
 * The Organization Console's surface, on the node's loopback address
 * (SUP-1313).
 *
 * Three pages, each readable and writable, and every one of them local to this
 * organization: the boundary, the peers that may ask it anything, and the
 * sessions it has taken part in. Nothing here crosses an organization boundary
 * and the gate relays none of it — `/internal/*` is reachable inside the Pod and
 * from nowhere on the network, which the chart's Ingress states and the
 * end-to-end suite asserts.
 *
 * Two of the three writes change nothing now and say so in their own answer. The
 * boundary and the approved versions are documents a privacy officer signs; a
 * node that edited either at runtime would be a node whose receipts prove nothing
 * about the rule they were taken under, so the write records a proposal and a
 * human applies it ({@link ConsoleService}). The third — starting a session — is
 * the opening act the node already runs at bootstrap, and every step of it is
 * still decided by the signed pack, the boundary and the egress gateway.
 *
 * Every write body is parsed before anything reads a field of it, and a refusal
 * names the field: a console is a surface a person drives, and "400 with the
 * field" is the difference between a typo and an outage.
 */
@Controller('internal/console')
export class ConsoleController {
  constructor(
    @Inject(ConsoleService) private readonly console: ConsoleService,
    @Inject(SessionViewService) private readonly sessions: SessionViewService,
  ) {}

  @Get('boundary')
  @Header('cache-control', 'no-store')
  async boundary(): Promise<ConsoleBoundary> {
    return await withPolicy(() => this.console.boundaryPage());
  }

  /**
   * Propose a boundary change. 202, because nothing has been applied: the answer
   * is a record of what was asked for, and the boundary in force is the one the
   * read above still reports.
   */
  @Post('boundary/proposals')
  @HttpCode(HttpStatus.ACCEPTED)
  async proposeBoundary(@Body() body: unknown): Promise<BoundaryProposal> {
    const request = parse(boundaryChangeRequestSchema, body) as BoundaryChangeRequest;
    return await withPolicy(() => this.console.proposeBoundaryChange(request));
  }

  @Get('peers')
  @Header('cache-control', 'no-store')
  peers(): ConsolePeers {
    return this.console.peersPage();
  }

  /** Propose approving or withdrawing a version for one peer. 202, for the same reason. */
  @Post('peers/proposals')
  @HttpCode(HttpStatus.ACCEPTED)
  proposePeerApproval(@Body() body: unknown): PeerApprovalProposal {
    const request = parse(peerApprovalChangeRequestSchema, body) as PeerApprovalChangeRequest;
    try {
      return this.console.proposePeerApproval(request);
    } catch (cause) {
      throw asHttp(cause);
    }
  }

  @Get('sessions')
  @Header('cache-control', 'no-store')
  sessionList(): SessionList {
    return this.sessions.sessions();
  }

  /**
   * Start the session this deployment's brief asks for.
   *
   * 202 and not 200: the act runs off the request — a handshake per laboratory
   * plus a model call per note — and the console reads what happened off the
   * receipt stream. A deployment with nothing to ask answers 202 with
   * `accepted: false` and the reason, because "this node asks nothing" is an
   * answer and not a fault.
   */
  @Post('sessions')
  @HttpCode(HttpStatus.ACCEPTED)
  startSession(@Body() body: unknown): SessionStart {
    parse(sessionStartRequestSchema, body);
    return this.console.startSession();
  }
}

/**
 * A node with no signed policy set has no boundary page, and says so with a
 * status code rather than an empty document — the same answer `/internal/session`
 * gives before the first receipt, and for the same reason: an empty document is a
 * different claim from "there is nothing here yet".
 */
async function withPolicy<T>(read: () => T | Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (cause) {
    throw asHttp(cause);
  }
}

function asHttp(cause: unknown): unknown {
  if (cause instanceof NoPolicyLoaded) {
    return new HttpException({ status: 'no-policy', reason: cause.message }, HttpStatus.SERVICE_UNAVAILABLE);
  }
  if (cause instanceof ConsoleRejection) {
    return new BadRequestException(cause.message);
  }
  return cause;
}

/** Parse a write body, or refuse it with the path of every field that is wrong. */
function parse<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException(
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    );
  }
  return parsed.data;
}
