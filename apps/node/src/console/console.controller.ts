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
  type ConsoleDataSources,
  type ConsoleExport,
  type ConsolePeers,
  type ConsoleSessionTemplate,
  type ConsoleSettings,
  consoleExportSchema,
  type IdentityProvider,
  type KeyRotated,
  type KeyRotationRequest,
  keyRotationRequestSchema,
  type Ledger,
  type NodeFacts,
  type PeerApprovalChangeRequest,
  type PeerApprovalProposal,
  type PeerInspect,
  type PeerInspection,
  type PeersApplied,
  type PeersApply,
  peerApprovalChangeRequestSchema,
  peerInspectSchema,
  peersApplySchema,
  type RootImport,
  type RootImported,
  rootImportSchema,
  type SessionList,
  type SessionStart,
  type SessionStartRequest,
  type SessionStopped,
  type SetImported,
  type SettingsApplied,
  type SettingsApply,
  sessionStartRequestSchema,
  settingsApplySchema,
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
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { ZodType } from 'zod';
import {
  ArchiveNotBuilt,
  ArchiveRefused,
  ArchiveUnavailable,
  PrivateExportForbidden,
  StateArchiveService,
} from '../archive/state-archive.service.js';
import { actorOf, type ConsoleActor } from '../auth/console-actor.js';
import { PublicOnLoopback, RequiresRole } from '../auth/require-role.decorator.js';
import {
  ApplyUnavailable,
  BoundaryApplyService,
  StaleBoundary,
  UncheckableChange,
} from '../boundary/boundary-apply.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { SessionViewService } from '../session/session-view.service.js';
import {
  SectionForbidden,
  SettingsApplyService,
  SettingsUnavailable,
  StaleGeneration,
  UncheckableSetting,
} from '../settings/settings-apply.service.js';
import { SettingsViewService } from '../settings/settings-view.service.js';
import { PeersApplyService, StaleTrust } from '../trust/peers-apply.service.js';
import { RootsImportService } from '../trust/roots-import.service.js';
import { ConsoleRejection, ConsoleService, NoPolicyLoaded } from './console.service.js';
import {
  ConsoleSessionsService,
  NoSuchSession,
  SessionNotStoppable,
  UncheckableParameter,
} from './console-sessions.service.js';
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
    @Inject(ConsoleSessionsService) private readonly consoleSessions: ConsoleSessionsService,
    @Inject(SessionViewService) private readonly sessions: SessionViewService,
    @Inject(BoundaryApplyService) private readonly applyService: BoundaryApplyService,
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(NodeFactsService) private readonly nodeFacts: NodeFactsService,
    @Inject(SettingsViewService) private readonly settings: SettingsViewService,
    @Inject(SettingsApplyService) private readonly settingsApply: SettingsApplyService,
    @Inject(PeersApplyService) private readonly peersApply: PeersApplyService,
    @Inject(RootsImportService) private readonly rootsImport: RootsImportService,
    @Inject(StateArchiveService) private readonly archive: StateArchiveService,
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
    /* The provider **in force**, which is the pack's until an officer changes it
       (ADR-010 §1.3, §5.4). The sign-in page is drawn from this answer, so a node
       serving the pack's issuer after its officer moved the organization to
       another realm would be sending everybody to a door its own validator no
       longer accepts a token from. */
    const provider = this.settings.identityProvider ?? this.config.identityProvider;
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
    const provider = this.settings.identityProvider ?? this.config.identityProvider;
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

  /**
   * What this organization runs under, and who may change each part of it
   * (ADR-010 §5.2-5.4).
   *
   * `viewer`, like every read here. The document is the one in force — the pack's
   * at generation 0, a signed generation after any change — and `editableBy` is
   * served with it so the console's controls are drawn from the enforcement
   * point's own table rather than from a copy that can disagree with the 403.
   */
  @Get('settings')
  @RequiresRole('viewer')
  @Header('cache-control', 'no-store')
  settingsPage(): ConsoleSettings {
    return this.settings.page();
  }

  /**
   * Apply one section of the settings (ADR-010 §5.2-5.4).
   *
   * **`operator` on the route, and the section decides the rest.** Two of the five
   * sections are an operator's — the sampling numbers and which declared dataset
   * is bound — and three are an officer's, including the step-up an officer write
   * needs. Which role is required therefore depends on the body, which a route
   * decorator cannot see, so the guard admits the lower of the two and
   * {@link SettingsApplyService} refuses the rest with the role it needs. The
   * answer is the same 403 shape either way, because a caller must not be able to
   * tell where in the node the refusal came from.
   *
   * 200 and not 202: by the time this answers the settings **are** the new ones —
   * the generation is on the state volume, the receipt is in the published ledger
   * and the next model call reads the new document.
   */
  @Post('settings/apply')
  @RequiresRole('operator')
  @HttpCode(HttpStatus.OK)
  @Header('cache-control', 'no-store')
  async applySettings(
    @Body() body: unknown,
    @Req() request: unknown,
    @Headers('authorization') authorization?: string,
  ): Promise<SettingsApplied> {
    const change = parse(settingsApplySchema, body) as SettingsApply;
    const actor = actorOf(request);
    if (actor === undefined) {
      // Unreachable through the guard, which refuses an unauthenticated request
      // before the handler and never routes here on a node with no provider.
      throw new HttpException({ status: 'no-identity-provider' }, HttpStatus.NOT_FOUND);
    }
    return await withPolicy(() =>
      this.settingsApply.apply({ request: change, actor, ...optionalToken(authorization) }),
    );
  }

  /**
   * The datasets an operator may bind, and the one bound now (ADR-010 §5.3).
   *
   * `operator` and not `viewer`, which is the appendix's own split: this is the
   * list behind a control, it is answered by asking the records server over MCP,
   * and a screen a viewer reads has the bound dataset on the settings document
   * already.
   */
  @Get('data-sources')
  @RequiresRole('operator')
  @Header('cache-control', 'no-store')
  async dataSources(): Promise<ConsoleDataSources> {
    return await withPolicy(() => this.settings.dataSources());
  }

  /**
   * Retire this organization's signing key for a new one (ADR-010 §5.5).
   *
   * `fresh`, like every officer write. Nothing is re-signed and nothing stops
   * verifying: the retired public half stays in `identity.json` and in the sealed
   * state, and `verify` resolves a signer by `kid` across current and retired
   * keys. What the succession needs is to be *in* the chain, which is why it takes
   * a generation of its own and carries both keys' signatures.
   */
  @Post('keys/rotate')
  @RequiresRole('officer', { fresh: true })
  @HttpCode(HttpStatus.OK)
  @Header('cache-control', 'no-store')
  async rotateKey(
    @Body() body: unknown,
    @Req() request: unknown,
    @Headers('authorization') authorization?: string,
  ): Promise<KeyRotated> {
    const { reason } = parse(keyRotationRequestSchema, body) as KeyRotationRequest;
    const actor = actorOf(request);
    if (actor === undefined) {
      throw new HttpException({ status: 'no-identity-provider' }, HttpStatus.NOT_FOUND);
    }
    return await withPolicy(() => this.settingsApply.rotate({ reason, actor, ...optionalToken(authorization) }));
  }

  /**
   * What a host is running, with nothing applied (ADR-010 §4.4).
   *
   * Officer and **no** `fresh`: an inspection authorizes nothing, and a step-up
   * in front of a question would be a step-up in front of reading. Officer rather
   * than viewer because it opens a pinned channel to a named host and fetches two
   * documents over it — an operator who could point this anywhere would have a
   * primitive for asking this enclave to connect out, which is a wider surface
   * than reading the peers page.
   *
   * 200 and not 202: by the time this answers, the checks have run.
   */
  @Post('peers/inspect')
  @RequiresRole('officer')
  @HttpCode(HttpStatus.OK)
  @Header('cache-control', 'no-store')
  async inspectPeer(@Body() body: unknown): Promise<PeerInspection> {
    const request = parse(peerInspectSchema, body) as PeerInspect;
    return await withPolicy(() => this.peersApply.inspect(request));
  }

  /**
   * Apply the officer's change to who may ask: validate, sign, record, switch,
   * close (ADR-010 §4.4).
   *
   * 200 and not 202, for the reason the boundary's apply is: by the time this
   * answers, the trust section **is** the new one — the generation is on the state
   * volume, the receipt is in the published ledger, the verifier checks against
   * it, and whatever the revoke closed is closed.
   *
   * `fresh`: an officer write needs an `auth_time` inside ten minutes, which a
   * silent refresh does not move (§1.2's step-up). The authorization header is
   * read for the token itself, which goes into the sealed private store for the
   * organization's auditor and into no receipt (§3.3).
   */
  @Post('peers/apply')
  @RequiresRole('officer', { fresh: true })
  @HttpCode(HttpStatus.OK)
  @Header('cache-control', 'no-store')
  async applyPeers(
    @Body() body: unknown,
    @Req() request: unknown,
    @Headers('authorization') authorization?: string,
  ): Promise<PeersApplied> {
    const change = parse(peersApplySchema, body) as PeersApply;
    const actor = actorOf(request);
    if (actor === undefined) {
      // Unreachable through the guard, which refuses an unauthenticated request
      // before the handler and never routes here on a node with no provider.
      throw new HttpException({ status: 'no-identity-provider' }, HttpStatus.NOT_FOUND);
    }
    return await withPolicy(() => this.peersApply.apply({ request: change, actor, ...optionalToken(authorization) }));
  }

  /**
   * Pin a cloud root an officer verified out of band (ADR-010 §4.4).
   *
   * The one step of approving a peer that this console cannot take. Pinning a
   * root means verifying the TEE quote embedded in its certificate against a live
   * control plane, and the verifier that does it is BUSL-1.1 code confined to
   * `apps/verify` — so it stays `cohort-agent policy pin-root`, run on an
   * operator's machine, and what arrives here is the file it wrote. The node
   * checks the document's shape, that its recorded fingerprint is the fingerprint
   * of the certificate in it, and that the pin-time verdict passed on a trusted
   * network; it cannot re-verify the quote, and the `root.imported` receipt says
   * `quote.verified_by: cli` rather than implying it did.
   *
   * `fresh`, like every officer write, and for the widest reason on this surface
   * after the import: a root is what every future verification of that cloud
   * chains to.
   *
   * 200 and not 202: by the time this answers the root **is** pinned — the
   * generation is on the state volume, the receipt is in the published ledger, and
   * the next inspection of a host on that cloud chains to it.
   */
  @Post('roots/import')
  @RequiresRole('officer', { fresh: true })
  @HttpCode(HttpStatus.OK)
  @Header('cache-control', 'no-store')
  async importRoot(
    @Body() body: unknown,
    @Req() request: unknown,
    @Headers('authorization') authorization?: string,
  ): Promise<RootImported> {
    const change = parse(rootImportSchema, body) as RootImport;
    const actor = actorOf(request);
    if (actor === undefined) {
      // Unreachable through the guard, which refuses an unauthenticated request
      // before the handler and never routes here on a node with no provider.
      throw new HttpException({ status: 'no-identity-provider' }, HttpStatus.NOT_FOUND);
    }
    return await withPolicy(() => this.rootsImport.import({ request: change, actor, ...optionalToken(authorization) }));
  }

  /**
   * The archive of everything this organization has applied (ADR-010 §3.7).
   *
   * `officer`, and no `fresh` on the route: an export authorizes nothing and a
   * step-up in front of reading would be a step-up in front of reading. The one
   * exception is `?includePrivate=true`, which carries the access tokens that
   * authorized each change — a file of bearer credentials, which
   * {@link StateArchiveService} refuses behind a stale authentication in the same
   * 403 shape the guard produces. It cannot be on the route: a route decorator
   * cannot see a query parameter, exactly as it cannot see which settings section
   * a body names.
   *
   * Officer rather than viewer for the archive at all, private store or not: it
   * is every document this deployment holds in one file, and a surface a viewer
   * could pull the whole sealed chain through is a wider surface than reading the
   * pages it was taken from.
   *
   * **One JSON document and not a zip** (§3.7a), served as an attachment so a
   * browser offers to save it rather than rendering a megabyte of base64.
   */
  @Get('export')
  @RequiresRole('officer')
  @Header('cache-control', 'no-store')
  @Header('content-type', 'application/json; charset=utf-8')
  async export(@Req() request: unknown, @Query('includePrivate') includePrivate?: string): Promise<ConsoleExport> {
    const actor = actorOf(request);
    if (actor === undefined) {
      throw new HttpException({ status: 'no-identity-provider' }, HttpStatus.NOT_FOUND);
    }
    return await withPolicy(() => this.archive.export({ includePrivate: isTrue(includePrivate), actor }));
  }

  /**
   * Import an archive: verify it whole, adopt its signing keys as retired, apply
   * its newest generation here (ADR-010 §3.7).
   *
   * `fresh`, like every officer write, and this is the widest of them: it puts a
   * boundary and a peers list in force out of a file. What bounds it is the
   * anchor — generation 0 of the archive has to verify against the officer key of
   * the pack **this** node runs with — so the widest thing an officer can do with
   * it is restore what their own officer signature already covers. An archive
   * another officer signed is a 422 with the reason, because changing officers is
   * a re-signed pack (§3.4) and not an import.
   *
   * 200 and not 202: by the time this answers, both generations are on the state
   * volume, the receipt is in the published ledger, the engine evaluates the
   * imported set and the gate reads the imported peers.
   */
  @Post('import')
  @RequiresRole('officer', { fresh: true })
  @HttpCode(HttpStatus.OK)
  @Header('cache-control', 'no-store')
  async import(
    @Body() body: unknown,
    @Req() request: unknown,
    @Headers('authorization') authorization?: string,
  ): Promise<SetImported> {
    const archive = parse(consoleExportSchema, body) as ConsoleExport;
    const actor = actorOf(request);
    if (actor === undefined) {
      throw new HttpException({ status: 'no-identity-provider' }, HttpStatus.NOT_FOUND);
    }
    return await withPolicy(() => this.archive.import({ archive, actor, ...optionalToken(authorization) }));
  }

  /**
   * The sessions this node holds, newest first (ADR-010 §5.1).
   *
   * Many rows since a node outlives a session: one per receipt store it holds —
   * the bootstrap act's, every session an operator started here, and every session
   * a caller announced in a hello and this node filed its half of. Each row is
   * what **this** node knows about one of them and never what it was told.
   */
  @Get('sessions')
  @RequiresRole('viewer')
  @Header('cache-control', 'no-store')
  sessionList(): SessionList {
    return this.sessions.sessions();
  }

  /**
   * What a start may be built out of (ADR-010 §5.1, SUP-1420).
   *
   * A `viewer`'s read and not an `operator`'s, because the screen it fills is a
   * screen every role reads: a viewer sees the question this organization would
   * ask and no control to ask it, which is §1.4's own split. Nothing in it is
   * behind a control the way the data-source list is — every field is already in
   * the signed pack or the set in force, both of which a viewer reads elsewhere
   * on this surface.
   */
  @Get('sessions/template')
  @RequiresRole('viewer')
  @Header('cache-control', 'no-store')
  sessionTemplate(): ConsoleSessionTemplate {
    return this.consoleSessions.template();
  }

  /**
   * Start a session with the parameters an operator stated (ADR-010 §5.1).
   *
   * 202 and not 200: by the time this answers the session exists — the id is
   * minted, its document is signed and `session.started` is in its store — but the
   * act runs off the request, because a handshake per laboratory plus a model call
   * per note is minutes of work and a console must not hold a connection open for
   * it. What happened is read off the receipt stream of the id in this answer.
   *
   * A deployment with nothing to ask answers 202 with `accepted: false` and the
   * reason, because "this node asks nothing" is an answer and not a fault. A
   * parameter the signed set makes uncheckable is a 422 naming the field, before
   * anything is minted.
   */
  @Post('sessions')
  @RequiresRole('operator')
  @HttpCode(HttpStatus.ACCEPTED)
  async startSession(@Body() body: unknown, @Req() request: unknown): Promise<SessionStart> {
    const { parameters } = parse(sessionStartRequestSchema, body) as SessionStartRequest;
    return await withPolicy(() =>
      this.consoleSessions.start({
        ...(parameters === undefined ? {} : { parameters }),
        ...optionalActor(actorOf(request)),
      }),
    );
  }

  /**
   * Stop a session: close what it agreed and record that an operator ended it
   * (ADR-010 §5.1, §4.2).
   *
   * 200, because by the time this answers the agreements are gone: a message that
   * arrives on one afterwards meets the path that already exists for "no agreement
   * matching the message" and the peer re-handshakes. A re-run is a new session
   * with parameters of its own, which is why there is no counterpart that reopens
   * one.
   *
   * 404 for an id this node holds no store for — a stop against nothing is not a
   * stop that succeeded.
   */
  @Post('sessions/:sessionId/stop')
  @RequiresRole('operator')
  @HttpCode(HttpStatus.OK)
  @Header('cache-control', 'no-store')
  async stopSession(@Param('sessionId') sessionId: string, @Req() request: unknown): Promise<SessionStopped> {
    return await withPolicy(() => this.consoleSessions.stop(sessionId, optionalActor(actorOf(request))));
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
       against a boundary that has since moved, and the generation in force is what
       it has to re-read before the officer can apply anything (ADR-010 appendix).
       The hash travels beside it — a reader lines the 409 up with the ledger by it,
       and a classes-only apply is a generation whose hash did not move, which is
       exactly why the number and not the hash is the one to re-read against. */
    return new HttpException(
      {
        status: 'stale-boundary',
        currentGeneration: cause.currentGeneration,
        currentHash: cause.currentHash,
        reason: cause.message,
      },
      HttpStatus.CONFLICT,
    );
  }
  if (cause instanceof SessionNotStoppable) {
    /* 409 and not 422: the request is well formed and the id is one this node
       holds — what is wrong is the state it asks for, which is the same shape of
       answer a stale boundary gets. The default store cannot end while everything
       unbound still files into it (ADR-010 §5.1). */
    return new HttpException(
      { status: 'bootstrap-session', sessionId: cause.sessionId, reason: cause.message },
      HttpStatus.CONFLICT,
    );
  }
  if (cause instanceof NoSuchSession) {
    /* An id this node holds no receipt store for. 404 and not 409: there is
       nothing here to stop, and a reader of the sessions list that is one poll
       behind a restart is exactly who gets this. */
    return new HttpException(
      { status: 'unknown-session', sessionId: cause.sessionId, reason: cause.message },
      HttpStatus.NOT_FOUND,
    );
  }
  if (cause instanceof StaleTrust) {
    /* The peers screen was drawn against a trust generation that has since
       moved. The generation is what an apply compares against, and the hash is
       what a reader lines up with the ledger, so both travel (ADR-010 appendix). */
    return new HttpException(
      {
        status: 'stale-trust',
        currentGeneration: cause.currentGeneration,
        currentHash: cause.currentHash,
        reason: cause.message,
      },
      HttpStatus.CONFLICT,
    );
  }
  if (
    cause instanceof UncheckableChange ||
    cause instanceof UncheckableSetting ||
    cause instanceof UncheckableParameter
  ) {
    return new HttpException(
      { status: 'uncheckable', field: cause.field, reason: cause.message },
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
  if (cause instanceof StaleGeneration) {
    /* The settings counterpart of a stale boundary: the screen was drawn against
       a generation that has since moved — by a settings change, a peers change or
       a boundary apply, which share one counter (ADR-010 §3.3) — and the
       generation in force is what it has to re-read. */
    return new HttpException(
      { status: 'stale-generation', currentGeneration: cause.currentGeneration, reason: cause.message },
      HttpStatus.CONFLICT,
    );
  }
  if (cause instanceof SectionForbidden) {
    /* The same shape the guard produces, deliberately: a caller must not be able
       to tell from the answer whether the role was checked on the route or on the
       section, and the dashboard draws one screen for "you need an officer" and
       one for "sign in again" whichever produced it. */
    return new HttpException(
      {
        status: 'forbidden',
        reason: cause.reason,
        requiredRole: cause.requiredRole,
        role: cause.role,
      },
      HttpStatus.FORBIDDEN,
    );
  }
  if (cause instanceof ArchiveRefused) {
    /* 422 with the field, which is this route's whole vocabulary: an archive is a
       document an officer uploads and "it does not import" is useless next to
       "generation 0 of it was signed by another officer". `officer` is the field
       that answer comes back under (ADR-010 §3.7). */
    return new HttpException(
      { status: 'archive-refused', field: cause.field, reason: cause.message },
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
  if (cause instanceof PrivateExportForbidden) {
    /* The same shape the guard and the settings sections produce: a caller must
       not be able to tell from the answer where in the node the refusal came
       from, and the dashboard draws one screen for "sign in again" whichever
       produced it. */
    return new HttpException(
      { status: 'forbidden', reason: cause.reason, requiredRole: cause.requiredRole, role: 'officer' },
      HttpStatus.FORBIDDEN,
    );
  }
  if (cause instanceof ArchiveNotBuilt) {
    /* 500 with a body, which is the whole of this answer: the failure is this
       deployment's and not the request's, so the code stays what it is, but
       *Internal server error* is what an officer was given while their private
       archive was unobtainable (SUP-1445, SUP-1449). `field` names the part that
       failed and the sentence names what is still there — the cause itself is in
       the node's log, because it quotes sealed paths and, over the private store,
       the values it refused. */
    return new HttpException(
      { status: cause.reason, field: cause.field, reason: cause.message },
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
  }
  if (cause instanceof ArchiveUnavailable || cause instanceof SettingsUnavailable) {
    return new HttpException({ status: cause.reason, reason: cause.message }, HttpStatus.NOT_FOUND);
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
 * The actor a console write is recorded under, where this node authenticated one.
 *
 * Absent on a deployment whose pack names no identity provider: there is nobody to
 * authenticate, the guard admits every loopback request, and a receipt carrying
 * invented actor attributes would be worse than one carrying none (ADR-010 §7.4).
 */
function optionalActor(actor: ConsoleActor | undefined): { actor?: ConsoleActor } {
  return actor === undefined ? {} : { actor };
}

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

/**
 * A boolean in a query string, read strictly.
 *
 * `true` and `1` and nothing else — in particular not "present at all", which is
 * the reading that makes `?includePrivate=false` hand somebody a file of access
 * tokens (ADR-010 §3.7).
 */
function isTrue(value: string | undefined): boolean {
  return value === 'true' || value === '1';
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
