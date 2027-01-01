import { equalities, jcs, OUTPUT_KIND, sha256OfJson } from '@cohort-agent/boundary';
import { SPAN } from '@cohort-agent/receipts';
import {
  type ConsoleSessionTemplate,
  consoleSessionTemplateSchema,
  OUTPUT_KINDS,
  type SessionParameters,
  type SessionStart,
  type SessionStopped,
  type SignedSession,
  sessionDocumentSchema,
  sessionStartSchema,
  sessionStoppedSchema,
  signedSessionSchema,
} from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { CohortDriverService } from '../agent/cohort-driver.service.js';
import { PharmaAgentService } from '../agent/pharma-agent.service.js';
import { CRITERION_VOCABULARY, domainOf } from '../agent/vocabulary.js';
import { actorAttributes, type ConsoleActor } from '../auth/console-actor.js';
import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { type SessionReceipts, SessionRecorders } from '../receipts/session-recorders.service.js';
import { OrganizationStateService } from '../state/organization-state.service.js';
import { SigningKeyService } from '../state/signing-key.service.js';
import { mintSessionId } from './session-id.js';

/**
 * A parameter the signed set makes uncheckable, with the field a person reads it
 * on (ADR-010 §5.1).
 *
 * The same shape as `UncheckableSetting` and `UncheckableChange` and refused with
 * the same 422: a console is a surface a person drives, and "this class is not one
 * your officer declared, here is the field it is on" is the difference between a
 * typo and a session that handshakes three laboratories before failing.
 */
export class UncheckableParameter extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = 'UncheckableParameter';
  }
}

/** A session id this node holds no store for — a stop against nothing. */
export class NoSuchSession extends Error {
  constructor(readonly sessionId: string) {
    super(`this node holds no session ${sessionId}`);
    this.name = 'NoSuchSession';
  }
}

/**
 * A stop of the session this deployment falls back to (ADR-010 §5.1).
 *
 * `COHORT_SESSION_ID` is where the bootstrap act files and where everything not
 * bound to an exchange keeps filing for the life of the Pod — a `0.1.8` caller's
 * exchange, a malformed envelope's refusal, the start-up `policy.loaded`. Stopping
 * it would close every agreement this node holds under it, publish it as stopped,
 * and then go on writing into it: an end that is not an end, which is the one
 * thing the stop exists to be. A session that can be ended is a session something
 * minted.
 */
export class SessionNotStoppable extends Error {
  constructor(readonly sessionId: string) {
    super(`${sessionId} is this deployment's own session and cannot be stopped`);
    this.name = 'SessionNotStoppable';
  }
}

/**
 * Sessions as signed state: started, stopped, and filed under an id of their own
 * (ADR-010 §5.1).
 *
 * ## What a start is
 *
 * The node mints `s-<ulid>`, opens a receipt store for it, writes
 * `sessions/<id>.json` signed by the organization signing key, records
 * `session.started` with the parameters' hash and the operator's subject hash, and
 * runs the opening act **with those parameters**. The id travels to every
 * responder in `HandshakeHello.requesterSessionId`, so each of them files its half
 * of the exchange under it and `verify --from` merges the parts without five
 * deployments having been configured with one `COHORT_SESSION_ID`.
 *
 * ## What it still does not decide
 *
 * Every parameter is checked against what the officer signed before anything is
 * minted: a peer has to be one the pack names, an attribute class one the signed
 * entity set declares, an output kind one a permit policy of the set in force
 * names, and a criterion one the published vocabulary carries. Whom a session may
 * ask, what may be asked and under which floor stay the pack's and the boundary's;
 * what the operator chooses is which of them this session is about.
 *
 * ## What a stop is
 *
 * The agreements this node holds for that session stop existing and each is a
 * `session.closed` with `reason: operator.stopped`, which is the path §4.2 already
 * built for a boundary change: no new outcome, no new stage, and a message that
 * arrives afterwards meets "no agreement matching the message" and the peer
 * re-handshakes. The session itself is a `session.stopped`. A re-run is a new
 * session with parameters of its own.
 *
 * ## Why these receipts are the session's and not the ledger's
 *
 * `boundary.applied`, `peers.applied`, `settings.applied` and `key.rotated` change
 * what this **organization** is running, so they go to `LedgerService` and are
 * published at `/.well-known/cohort-agent/ledger/`. A session start changes
 * nothing about the organization: it is the first fact about one session, and it
 * belongs in that session's own store, where the bundle a reader fetches carries
 * it beside the signed document whose hash it names and the spans it ran. The
 * actor attributes on it are the published shape of §2.3 either way.
 */
@Injectable()
export class ConsoleSessionsService {
  readonly #log = new Logger(ConsoleSessionsService.name);
  /**
   * A start that has been reserved and has not reached the driver yet.
   *
   * `CohortDriverService.acting` is the flag for an act that is **running**; this
   * is the window before it, in which the id is minted, the document is signed and
   * the receipt is written. Both are consulted, because a second start must be
   * refused in either.
   */
  #starting = false;

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(PharmaAgentService) private readonly pharma: PharmaAgentService,
    @Inject(CohortDriverService) private readonly driver: CohortDriverService,
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
    @Inject(SigningKeyService) private readonly keys: SigningKeyService,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
    @Inject(AdmittedExchangeStore) private readonly admitted: AdmittedExchangeStore,
  ) {}

  /** The parameters the console pre-fills a start with: the signed brief's own. */
  get parameters(): SessionParameters | null {
    return this.pharma.hasBrief ? this.pharma.parameters : null;
  }

  /**
   * What a start may be built out of (ADR-010 §5.1, SUP-1420).
   *
   * The four catalogues {@link ConsoleSessionsService.#check} checks a parameter
   * against, read off the very documents it reads them off — and served rather
   * than published as a contract for a console to copy, for the reason
   * `editableBy` is served with the settings: the node is the enforcement point,
   * and a form assembled from a second catalogue offers the value this one
   * answers 422 to.
   *
   * The two facts beside them are not parameters and are served because the
   * screen **says** them: the brief's sample floor and the passport scope that
   * bounds `k`. An operator who could move either from a session screen would be
   * editing the boundary from it (`sessionParametersSchema`).
   */
  template(now: Date = new Date()): ConsoleSessionTemplate {
    const permitted = this.#permittedOutputKinds();
    return consoleSessionTemplateSchema.parse({
      version: '1',
      observedAt: now.toISOString(),
      ...(this.pharma.hasBrief
        ? { parameters: this.pharma.parameters, minSampleSize: this.pharma.brief.minSampleSize }
        : {}),
      attributeClasses: [...this.boundary.attributeClasses],
      /* In the vocabulary's own order and not Cedar's, so the radio group does
         not reorder itself when an officer re-words a policy: what the set in
         force permits decides which kinds are offered, and the vocabulary decides
         the order they are offered in. */
      outputKinds: OUTPUT_KINDS.filter((kind) => permitted.has(kind)),
      peers: this.config.trust.peers.map((peer) => ({
        organization: peer.organization,
        displayName: peer.displayName,
      })),
      criteria: CRITERION_VOCABULARY.criterionIds.map((id) => ({ id, values: [...(domainOf(id) ?? [])] })),
      passportScope: {
        kMin: this.config.boundary.passportScope.kMin,
        kMax: this.config.boundary.passportScope.kMax,
      },
    } satisfies ConsoleSessionTemplate);
  }

  /**
   * Start a session with the parameters an operator stated.
   *
   * The order is the apply path's order, and for the same reason: the document is
   * signed and written, then the receipt is emitted, and only then does the act
   * run. A receipt of a session whose document could not be written would be a
   * receipt naming a hash of parameters nobody can read.
   *
   * The act itself is **not** awaited. A handshake per laboratory plus a model
   * call per note is minutes of work and a console must not hold a connection open
   * for it; what the caller gets back is the id, and what happened is read off the
   * receipt stream of that id. The promise is the driver's, so a Pod that goes
   * down mid-handshake still flushes what it wrote (SUP-1313).
   */
  async start(args: { parameters?: SessionParameters; actor?: ConsoleActor; now?: Date }): Promise<SessionStart> {
    const now = args.now ?? new Date();
    if (!this.pharma.hasBrief) {
      return sessionStartSchema.parse({
        accepted: false,
        sessionId: this.config.sessionId,
        asking: [],
        reason: 'no-study-brief',
      });
    }

    const parameters = args.parameters ?? this.pharma.parameters;
    this.#check(parameters);
    const asking = parameters.peerOrganizations.map(
      (organization) =>
        this.config.trust.peers.find((peer) => peer.organization === organization)?.displayName ?? organization,
    );

    /* One act at a time, **reserved in this tick**. `driver.acting` is only true
       once the act is running, and the minting, the signing and the hashing below
       are all awaited before it starts: two operators inside that window — or one
       double-click — would each mint an id, each sign a document and each start an
       act, with `acting` a single flag for two of them and the second
       `startOpeningAct` overwriting the promise a shutdown waits on (CTO review of
       SUP-1403). The reservation is taken before the first await and released on
       every path out. */
    if (this.driver.acting || this.#starting) {
      /* A second start over a running one is not a second session, and nothing has
         been minted — so the id in this answer is the bootstrap one, which is a
         store a reader can actually fetch. */
      return sessionStartSchema.parse({
        accepted: false,
        sessionId: this.config.sessionId,
        asking,
        reason: 'already-running',
      });
    }
    this.#starting = true;

    try {
      return await this.#mint({ parameters, asking, now, ...(args.actor === undefined ? {} : { actor: args.actor }) });
    } finally {
      /* Released once the act is in flight and `driver.acting` has taken over, or
         at once if anything above it failed: a reservation that outlived a failure
         would be a console that refuses every later start with `already-running`. */
      this.#starting = false;
    }
  }

  /**
   * Mint the session, sign its document, record its start and run the act.
   *
   * Split from {@link start} so that the reservation above is the first thing in a
   * tick and the last thing out of it, with everything that awaits between them.
   */
  async #mint(args: {
    parameters: SessionParameters;
    asking: readonly string[];
    now: Date;
    actor?: ConsoleActor;
  }): Promise<SessionStart> {
    const { parameters, asking, now } = args;
    const sessionId = mintSessionId(now.getTime());
    const session = await this.recorders.open(sessionId);
    const parametersHash = await sha256OfJson(parameters as never);
    await this.#sign({ session, parameters, parametersHash, startedAt: now, actor: args.actor });
    this.recorders.started(sessionId, parametersHash);

    session.receipts.emit({
      name: SPAN.sessionStarted,
      attributes: {
        'session.id': sessionId,
        'session.parameters_hash': parametersHash,
        /* What the session was started against, so a reader of the rail can tell
           a session run under one boundary from a session run under the next. */
        'policy.hash': this.boundary.engine.policySet.hash,
        'change.generation': this.state.inForce.generation,
        'session.peers': parameters.peerOrganizations.length,
        ...(args.actor === undefined ? {} : actorAttributes(args.actor)),
      },
    });

    void this.driver.startOpeningAct({ sessionId, parameters });
    this.#log.log(`session ${sessionId} was started from the console, asking ${asking.join(', ')}`);
    return sessionStartSchema.parse({ accepted: true, sessionId, asking, parametersHash });
  }

  /**
   * Stop a session: close what it agreed and record that an operator ended it.
   *
   * The agreements are the ones **this** node holds for that session — what it
   * admitted as a responder while the session ran, each bound to the session by
   * the id its caller announced in the hello. Dropping them is the §4.2 close: not
   * a revocation, which would be a new outcome and a new stage, but an agreement
   * that stops existing.
   *
   * Stopping a session this node did not start is allowed and is the same act: the
   * console lists every session this node holds, and an operator who sees one
   * running against their records may end it whatever minted the id.
   */
  async stop(sessionId: string, args: { actor?: ConsoleActor; now?: Date } = {}): Promise<SessionStopped> {
    const now = args.now ?? new Date();
    if (sessionId === this.config.sessionId) throw new SessionNotStoppable(sessionId);
    const session = this.recorders.get(sessionId);
    if (session === undefined) throw new NoSuchSession(sessionId);

    /* A second stop closes nothing and writes nothing. The agreements are already
       gone and a second `session.stopped` would make the rail read as two ends to
       one session, so what this answers with is the stop that happened — no
       receipt span, because this call wrote none. */
    if (!this.recorders.stop(sessionId, now)) {
      return sessionStoppedSchema.parse({
        sessionId,
        stoppedAt: (session.stoppedAt ?? now).toISOString(),
        closed: { agreements: 0, gateSessions: 0 },
      } satisfies SessionStopped);
    }

    const closing = this.admitted
      .live(now.getTime())
      .filter((agreement) => this.recorders.forExchange(agreement.exchangeHash).sessionId === sessionId);

    for (const agreement of closing) {
      this.admitted.forget(agreement.exchangeHash);
      session.receipts.emit({
        name: SPAN.sessionClosed,
        attributes: {
          reason: 'operator.stopped',
          'exchange.hash': agreement.exchangeHash,
          'peer.hostname': agreement.callerHost,
          'session.id': sessionId,
        },
      });
    }

    /* How many runs this stopped half-way, which is not the same number as the
       agreements closed: an agreement binds a gate session on its first message,
       so one nobody has sent a message on closes no run (the apply path counts
       the same two numbers the same way). */
    const runs = new Set(closing.map((agreement) => agreement.sessionId).filter((id) => id !== undefined)).size;
    const spanId = session.receipts.emit({
      name: SPAN.sessionStopped,
      attributes: {
        'session.id': sessionId,
        'session.closed_agreements': closing.length,
        'session.closed_gate_sessions': runs,
        ...(args.actor === undefined ? {} : actorAttributes(args.actor)),
      },
    });
    await session.receipts.flush();

    this.#log.log(`session ${sessionId} stopped, closing ${closing.length} agreement(s)`);
    return sessionStoppedSchema.parse({
      sessionId,
      stoppedAt: (session.stoppedAt ?? now).toISOString(),
      closed: { agreements: closing.length, gateSessions: runs },
      receiptSpanId: spanId,
    } satisfies SessionStopped);
  }

  /**
   * Write `sessions/<id>.json`, signed by the organization signing key.
   *
   * A deployment whose pack names no identity provider holds no signing key, and
   * there is nothing here to sign with: it applies nothing, and an unsigned
   * document in the place a reader checks a signature would be a claim with
   * nothing behind it. The session still runs and `session.started` still carries
   * the parameters' hash, which is what keeps the recording stand valid (§7.4).
   */
  async #sign(args: {
    session: SessionReceipts;
    parameters: SessionParameters;
    parametersHash: string;
    startedAt: Date;
    actor?: ConsoleActor;
  }): Promise<void> {
    await this.keys.ensure();
    if (!this.keys.durable) return;

    const document = sessionDocumentSchema.parse({
      version: '1',
      sessionId: args.session.sessionId,
      organization: this.config.organization,
      startedAt: args.startedAt.toISOString(),
      parameters: args.parameters,
      parametersHash: args.parametersHash,
      policyHash: this.boundary.engine.policySet.hash,
      generation: this.state.inForce.generation,
      ...(args.actor === undefined ? {} : { startedBy: args.actor.subjectHash }),
      signerKid: this.keys.key.kid,
    });
    const signed: SignedSession = signedSessionSchema.parse({
      session: document,
      signature: await this.keys.sign(jcs(document as never)),
    } satisfies SignedSession);
    await args.session.bundle.recordSession(signed);
  }

  /**
   * What the signed set makes checkable, checked — and nothing else
   * (ADR-010 §5.1).
   *
   * Four questions, each answered by a document the officer signed rather than by
   * a list this service keeps: is this a peer the pack names, is this a class the
   * entity set declares, is this an output kind some permit policy of the set in
   * force names, and is this a criterion the published vocabulary carries. A
   * parameter that passes all four may still be DECLINED by Cedar at the handshake,
   * which is the boundary doing its job; what this refuses is a session that could
   * not possibly be admitted, before it has handshaken anybody.
   */
  #check(parameters: SessionParameters): void {
    for (const organization of parameters.peerOrganizations) {
      if (!this.config.trust.peers.some((peer) => peer.organization === organization)) {
        throw new UncheckableParameter(
          'parameters.peerOrganizations',
          `"${organization}" is not a peer this organization's pack approves`,
        );
      }
    }

    const declared = new Set(this.boundary.attributeClasses);
    for (const attributeClass of parameters.attributeClasses) {
      if (!declared.has(attributeClass)) {
        throw new UncheckableParameter(
          'parameters.attributeClasses',
          `"${attributeClass}" is not an attribute class this organization's signed entity set declares`,
        );
      }
    }

    if (!this.#permittedOutputKinds().has(parameters.outputKind)) {
      throw new UncheckableParameter(
        'parameters.outputKind',
        `no policy of the boundary in force permits "${parameters.outputKind}" for anybody`,
      );
    }

    for (const criterion of parameters.criteria) {
      if (!(CRITERION_VOCABULARY.criterionIds as readonly string[]).includes(criterion.id)) {
        throw new UncheckableParameter(
          'parameters.criteria',
          `"${criterion.id}" is not a criterion the published vocabulary names`,
        );
      }
    }
  }

  /**
   * The output kinds the set in force permits for anybody.
   *
   * Read off Cedar's own JSON form of each permit policy, which is the form the
   * meaning hash covers — the same reading the console's boundary sentence is
   * drawn from (`boundarySlotsOf`). A second list of "what this application
   * produces" would be a list that can disagree with the set the engine evaluates:
   * `OUTPUT_KINDS` names what the *vocabulary* has words for, and this names what
   * *this* officer permitted.
   */
  #permittedOutputKinds(): ReadonlySet<string> {
    return new Set(
      this.boundary.engine.policySet.policies
        .filter((policy) => policy.effect === 'permit')
        .flatMap((policy) => equalities(policy, OUTPUT_KIND)),
    );
  }
}
