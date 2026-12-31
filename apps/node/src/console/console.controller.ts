import {
  type BoundaryApplied,
  type BoundaryApply,
  type BoundaryChangeRequest,
  type BoundaryPreview,
  type BoundaryPreviewed,
  type BoundaryProposal,
  boundaryApplySchema,
  boundaryChangeRequestSchema,
  boundaryPreviewSchema,
  type ConsoleBoundary,
  type ConsolePeers,
  type IdentityProvider,
  type Ledger,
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
  Headers,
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
import {
  ApplyUnavailable,
  BoundaryApplyService,
  StaleBoundary,
  UncheckableChange,
} from '../boundary/boundary-apply.service.js';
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
    @Inject(BoundaryApplyService) private readonly applyService: BoundaryApplyService,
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
   * What a set compiled from this sentence would be, with nothing applied
   * (ADR-010 appendix, SUP-1377 decision 3).
   *
   * The officer's own review screen: the Cedar the sentence compiles to, the
   * meaning hash it would have, what moved, and what applying it would close.
   * Officer rather than operator, and no `fresh`: a preview authorizes nothing,
   * and a step-up in front of a question would be a step-up in front of reading.
   */
  @Post('boundary/preview')
  @RequiresRole('officer')
  @HttpCode(HttpStatus.OK)
  @Header('cache-control', 'no-store')
  async previewBoundary(@Body() body: unknown): Promise<BoundaryPreviewed> {
    const request = parse(boundaryPreviewSchema, body) as BoundaryPreview;
    return await withPolicy(() => this.applyService.preview(request));
  }

  /**
   * Apply the officer's change: compile, validate, sign, record, switch
   * (ADR-010 §2.2).
   *
   * 200 and not 202, because by the time this answers the boundary **is** the new
   * one: the generation is on the state volume, the receipt is in the ledger and
   * the engine evaluates the new set. A 202 here would be the one place in the
   * product where a screen said "asked for" about something already in force.
   *
   * `fresh`: an officer write needs an `auth_time` inside ten minutes, which a
   * silent refresh does not move (§1.2's step-up). The authorization header is
   * read for the token itself, which goes into the sealed private store for the
   * organization's auditor and into no receipt (§3.3).
   */
  @Post('boundary/apply')
  @RequiresRole('officer', { fresh: true })
  @HttpCode(HttpStatus.OK)
  @Header('cache-control', 'no-store')
  async applyBoundary(
    @Body() body: unknown,
    @Req() request: unknown,
    @Headers('authorization') authorization?: string,
  ): Promise<BoundaryApplied> {
    const change = parse(boundaryApplySchema, body) as BoundaryApply;
    const actor = actorOf(request);
    if (actor === undefined) {
      // Unreachable through the guard, which refuses an unauthenticated request
      // before the handler and never routes here on a node with no provider.
      throw new HttpException({ status: 'no-identity-provider' }, HttpStatus.NOT_FOUND);
    }
    return await withPolicy(() => this.applyService.apply({ request: change, actor, ...optionalToken(authorization) }));
  }

  /**
   * The organization ledger: every applied change, with its signature
   * (ADR-010 §3.8).
   *
   * `viewer`, because reading what this organization has applied is reading. The
   * same records are published unauthenticated at
   * `/.well-known/cohort-agent/ledger/` — a peer has to be able to check that
   * every change is a receipt — and this is the console's own read of them, which
   * is served as one document rather than as a bundle.
   */
  @Get('ledger')
  @RequiresRole('viewer')
  @Header('cache-control', 'no-store')
  ledger(): Ledger {
    return this.console.ledgerPage();
  }

  /**
   * Propose a boundary change. 202, because nothing has been applied: the answer
   * is a record of what was asked for, and the boundary in force is the one the
   * read above still reports.
   *
   * Kept for a node whose pack names no identity provider, which is what
   * ADR-010 §7.4 keeps: an organization that wants its officer to sign out of
   * band gets exactly the read-only console it had.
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
  if (cause instanceof StaleBoundary) {
    /* The one answer a console has to be able to act on: the screen was drawn
       against a boundary that has since moved, and the hash in force is what it
       has to re-read before the officer can apply anything (ADR-010 appendix). */
    return new HttpException(
      { status: 'stale-boundary', currentHash: cause.currentHash, reason: cause.message },
      HttpStatus.CONFLICT,
    );
  }
  if (cause instanceof UncheckableChange) {
    return new HttpException(
      { status: 'uncheckable', field: cause.field, reason: cause.message },
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
  if (cause instanceof ApplyUnavailable) {
    /* 404 and not 403: nobody holds a role that would open it. This deployment
       applies nothing — either because its pack names no provider, or because its
       boundary was written outside the shapes the sentence has slots for — and
       the console draws the read-only screen for each. */
    return new HttpException({ status: cause.reason, reason: cause.message }, HttpStatus.NOT_FOUND);
  }
  if (cause instanceof NoPolicyLoaded) {
    return new HttpException({ status: 'no-policy', reason: cause.message }, HttpStatus.SERVICE_UNAVAILABLE);
  }
  if (cause instanceof ConsoleRejection) {
    return new BadRequestException(cause.message);
  }
  return cause;
}

/** Parse a write body, or refuse it with the path of every field that is wrong. */
/**
 * The access token this request arrived with, for the sealed private store.
 *
 * The token itself is **not** in the published bundle: it is a bearer credential
 * and it carries personal data. What is published is the hash of it in the
 * receipt; the organization holding the private store can produce the token to an
 * auditor who asks (ADR-010 §2.5).
 */
function optionalToken(authorization: string | undefined): { token?: string } {
  const match = /^Bearer (.+)$/i.exec((authorization ?? '').trim());
  return match?.[1] === undefined ? {} : { token: match[1] };
}

function parse<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException(
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    );
  }
  return parsed.data;
}
