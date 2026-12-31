import {
  type BoundaryChangeRequest,
  type BoundaryProposal,
  boundaryChangeRequestSchema,
  type ConsoleBoundary,
  type ConsolePeers,
  type IdentityProvider,
  type NodeFacts,
  type PeerApprovalChangeRequest,
  type PeerApprovalProposal,
  peerApprovalChangeRequestSchema,
  type SessionList,
  type SessionStart,
  sessionStartRequestSchema,
  type WhoAmI,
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
  Req,
} from '@nestjs/common';
import type { ZodType } from 'zod';

import { actorOf } from '../auth/console-actor.js';
import { PublicOnLoopback, RequiresRole } from '../auth/require-role.decorator.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { SessionViewService } from '../session/session-view.service.js';
import { ConsoleRejection, ConsoleService, NoPolicyLoaded } from './console.service.js';
import { NodeFactsService } from './node-facts.service.js';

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
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(NodeFactsService) private readonly nodeFacts: NodeFactsService,
  ) {}

  /**
   * Which identity provider this organization authorizes changes through — the
   * one console route that is served without a token (ADR-010 §1.3).
   *
   * It has to be: the dashboard draws a sign-in page before anybody is signed in,
   * and it cannot know where to send them without this. What it serves is the
   * signed `trust.identityProvider` verbatim, which is an issuer, a client id, a
   * display name and where the roles are — everything already visible to every
   * container of this Pod in the mounted Secret. The client secret is not in that
   * section, so there is nothing here to leave out.
   *
   * 404 on a node whose pack names no provider, and that is the answer rather
   * than an empty document: "this deployment authorizes nothing through a
   * provider" is a different claim from "the provider has no issuer", and the
   * dashboard draws a different screen for each.
   */
  @Get('identity-provider')
  @PublicOnLoopback()
  @Header('cache-control', 'no-store')
  identityProvider(): IdentityProvider {
    const provider = this.config.identityProvider;
    if (provider === null) {
      throw new HttpException(
        {
          status: 'no-identity-provider',
          reason: 'this organization pack names no trust.identityProvider; the console is read-only',
        },
        HttpStatus.NOT_FOUND,
      );
    }
    return provider;
  }

  /**
   * The token this request arrived with, as the node read it (ADR-010 §1.2).
   *
   * Derived from the verified token and from the signed pack, and from nothing
   * the dashboard sent: it is what the console's role-aware rendering is drawn
   * from, which the record is careful to call a convenience. The node refuses a
   * request the role cannot reach either way.
   *
   * `subjectHash` is served beside the display name on purpose. A receipt of a
   * change this person authorizes carries the hash and no name at all (§2.3), and
   * a screen that showed only the name would leave a reader believing their name
   * is in a published document.
   */
  @Get('whoami')
  @RequiresRole('viewer')
  @Header('cache-control', 'no-store')
  whoami(@Req() request: unknown): WhoAmI {
    const actor = actorOf(request);
    const provider = this.config.identityProvider;
    if (actor === undefined || provider === null) {
      // Unreachable through the guard, which refuses the route before the handler
      // on a node with a provider and never routes here without one. Stated as a
      // status rather than assumed away: a `whoami` that invented an answer would
      // be the first screen of the console saying something nobody verified.
      throw new HttpException({ status: 'no-identity-provider' }, HttpStatus.NOT_FOUND);
    }
    return {
      subjectHash: actor.subjectHash,
      role: actor.role,
      ...(actor.displayName === undefined ? {} : { displayName: actor.displayName }),
      ...(actor.authTime === undefined ? {} : { authTime: actor.authTime.toISOString() }),
      expiresAt: actor.expiresAt.toISOString(),
      provider: provider.displayName,
      issuer: provider.issuer,
    };
  }

  /**
   * What this node is running of each open standard (ADR-010 §9, SUP-1387).
   *
   * The document behind the Overview's "Standards in this node" table, and the
   * reason that table is allowed to exist: every row on it is a fact this node
   * serves about itself — a library version read from the package this process
   * loaded, an identifier out of a document it holds, a hash off a receipt it
   * wrote — and `null` where there is none. A screen whose claim is that nothing
   * on it is a claim cannot carry a logo nobody can check.
   *
   * `viewer`, like every read here, and the gate relays none of it: the Overview
   * is behind the login, and what a peer may see of this node is its public
   * status page, which already carries the hashes a peer needs.
   */
  @Get('facts')
  @RequiresRole('viewer')
  @Header('cache-control', 'no-store')
  async facts(): Promise<NodeFacts> {
    return await this.nodeFacts.facts();
  }

  @Get('boundary')
  @RequiresRole('viewer')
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
  @RequiresRole('operator')
  @HttpCode(HttpStatus.ACCEPTED)
  async proposeBoundary(@Body() body: unknown): Promise<BoundaryProposal> {
    const request = parse(boundaryChangeRequestSchema, body) as BoundaryChangeRequest;
    return await withPolicy(() => this.console.proposeBoundaryChange(request));
  }

  @Get('peers')
  @RequiresRole('viewer')
  @Header('cache-control', 'no-store')
  peers(): ConsolePeers {
    return this.console.peersPage();
  }

  /** Propose approving or withdrawing a version for one peer. 202, for the same reason. */
  @Post('peers/proposals')
  @RequiresRole('operator')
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
  @RequiresRole('viewer')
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
  @RequiresRole('operator')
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
