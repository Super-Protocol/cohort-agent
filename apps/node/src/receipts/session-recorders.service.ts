import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { PolicySet } from '@cohort-agent/boundary';
import { hexDigest, type IdentityDocument, type VerifiedEndpoint } from '@cohort-agent/peer-attestation';
import {
  createReceiptRecorder,
  decodeReceipt,
  type ReceiptRecorder,
  type ReceiptStore,
  SPAN,
} from '@cohort-agent/receipts';
import type {
  AppliedTrust,
  ArchivedGuardrails,
  PublishedTrustChain,
  SettingsDocument,
  SignedRecord,
} from '@cohort-agent/schemas';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { type NodeReceipts, type NodeSpanName, RECEIPT_RECORDER, RECEIPTS } from './receipts.port.js';
import { SessionBundleService } from './session-bundle.service.js';
import { TappedReceipts } from './tapped-receipts.js';
import { TracerReceipts } from './tracer-receipts.js';

/**
 * One session's own receipts: the store its spans are signed into, the bundle a
 * reader checks them against, and the projection the Session Room animates.
 *
 * Every one of the three used to be a singleton, because one process was one
 * session (`COHORT_SESSION_ID`). Since ADR-010 §5.1 an operator starts sessions
 * from the console and a responder files under the requester's id, so there is
 * one of these per session instead.
 */
export interface SessionReceipts {
  readonly sessionId: string;
  /** The tapped transport: the span is signed into this session's store. */
  readonly receipts: NodeReceipts;
  /**
   * That same store, for the one thing a span cannot carry: the payload of an
   * admitted boundary message (SUP-1437).
   *
   * An `egress.message` receipt names a `message.hash` and `verify` step 7
   * re-hashes `messages/<hash>.json` of **this** session's bundle against it, so
   * the bytes have to be written beside the span that cites them. Exposed here
   * rather than reached through {@link SessionReceipts.bundle} because it is the
   * store and not a bundle document: it is written once, it throws where the
   * bundle logs, and it belongs to the same recorder `receipts` signs through.
   */
  readonly store: ReceiptStore;
  readonly bundle: SessionBundleService;
  readonly projection: SessionProjection;
  readonly startedAt: Date;
  /**
   * The hash of the parameters an operator started this session with
   * (ADR-010 §5.1).
   *
   * Present only on a session this node's own console started: the bootstrap act
   * runs the signed brief, and a session a responder learned from a hello is the
   * *caller's* — its parameters are a document the caller signed, and a hash this
   * node invented for it would be a fact about somebody else's session.
   */
  readonly parametersHash?: string;
  /** When an operator stopped it; absent while it is open. */
  readonly stoppedAt?: Date;
}

/** The registry's own mutable record of a session. {@link SessionReceipts} is the read of it. */
interface SessionRecord {
  sessionId: string;
  receipts: NodeReceipts;
  store: ReceiptStore;
  bundle: SessionBundleService;
  projection: SessionProjection;
  startedAt: Date;
  parametersHash?: string;
  stoppedAt?: Date;
}

/** A write of a node-level document into one session's bundle. */
type BundleWrite = (bundle: SessionBundleService) => Promise<void>;

/**
 * The receipt stores of this node, one per session (ADR-010 §5.1, shape 2).
 *
 * ## Why a registry and not an ambient context
 *
 * `cohort.session_id` is an OTLP **Resource** attribute, signed as part of
 * `{resource, scope, span}` (ADR-006, `packages/receipts/src/resource.ts`). A
 * span cannot be routed to a store after it is written, so the session has to be
 * fixed when the tracer is picked — which means a provider per session however
 * the choice is made. Making the choice explicitly is then the whole decision:
 * a handle passed where it is needed fails to compile when it is missing, where
 * an ambient context lost across a timer or an event emitter would silently file
 * a receipt under the wrong session, which is the one thing a receipts system may
 * not produce (CTO decision on SUP-1403).
 *
 * ## One receipt key, many stores
 *
 * The receipt key is the process's, and `identity.json` publishes exactly one
 * (ADR-006 item 3). Every store this registry opens is handed that same key, so a
 * span in any session verifies against the document the node serves — and a
 * reader merging two sessions of one deployment checks both against one key.
 *
 * ## The default session
 *
 * `COHORT_SESSION_ID` stays, as ADR-010 §5.1 says it does: it is the id of the
 * bootstrap opening act and of anything not bound to an exchange. A deployment
 * that never touches the console therefore behaves exactly as it did, which is
 * what keeps the recording stand valid.
 *
 * ## A store that outlived its process
 *
 * The receipts root is a directory on the claim, so every session this node has
 * ever opened is still there after a Pod restart — but only `COHORT_SESSION_ID`
 * is re-opened from configuration, and through `0.2.2` the rest were receipts on a
 * volume that nothing published (SUP-1438). A start therefore scans the root and
 * re-opens what it finds, replaying each journal into the session's projection:
 * the ids are on the volume and nowhere else, and what a session reached is in its
 * own spans and nowhere else.
 *
 * ## Node-level documents
 *
 * The identity document, the officer-signed trust section, the applied trust
 * generations and the chain behind them, the policy sets and the chain behind
 * *them*, the rails configuration and the settings are facts about the
 * **node**, not about a session, and every session's bundle needs them to be
 * checkable on its own. They are therefore recorded through this registry rather
 * than into one bundle: each write goes to every store that is open and is
 * replayed into every store opened afterwards, in the order it was made. A set
 * applied mid-session reaches the bundles of the sessions already running and the
 * bundles of the ones that start after it.
 */
@Injectable()
export class SessionRecorders implements OnModuleInit, OnModuleDestroy {
  readonly #log = new Logger(SessionRecorders.name);
  readonly #sessions = new Map<string, SessionRecord>();
  readonly #recorders = new Map<string, ReceiptRecorder>();
  /** In the order they opened, so the index can serve them newest first. */
  readonly #order: string[] = [];
  readonly #opening = new Map<string, Promise<SessionReceipts>>();
  /** Every node-level document write, in order, for replay into a new store. */
  readonly #nodeDocuments: BundleWrite[] = [];
  /** Exchange hash to session id, so the interior of an arc files where its handshake did. */
  readonly #byExchange = new Map<string, string>();

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPT_RECORDER) private readonly bootstrap: ReceiptRecorder,
    @Inject(RECEIPTS) bootstrapReceipts: NodeReceipts,
    @Inject(SessionProjection) bootstrapProjection: SessionProjection,
    @Inject(SessionBundleService) bootstrapBundle: SessionBundleService,
  ) {
    /* The bootstrap session is registered from the providers the module already
       built rather than re-opened here, because the identity document names the
       receipt key of *that* recorder and `BoundaryService` has already written
       `policy.loaded` into it by the time anything else runs. */
    const session: SessionRecord = {
      sessionId: config.sessionId,
      receipts: bootstrapReceipts,
      store: bootstrap.store,
      bundle: bootstrapBundle,
      projection: bootstrapProjection,
      startedAt: new Date(),
    };
    this.#sessions.set(session.sessionId, session);
    this.#recorders.set(session.sessionId, bootstrap);
    this.#order.push(session.sessionId);
  }

  /**
   * Re-open every session store the receipts root already holds (SUP-1438).
   *
   * `COHORT_RECEIPTS_DIR` is a directory on the claim, and a session's store
   * outlives the process that opened it: its spans stay signed, the handshake
   * documents stay filed beside them, and the key each span was signed under is
   * published for as long as the claim exists (SUP-1430). What did **not** outlive
   * the process was this node's knowledge of the ids — only `COHORT_SESSION_ID` is
   * re-opened from configuration — so after a restart every other session's
   * receipts were on the volume and published nowhere, and `verify --from` over
   * five hosts assembled such a session out of the hosts that had not restarted.
   *
   * So a start takes the ids from the volume, which is the only record of them
   * there is, and re-opens each through {@link SessionRecorders.open}: the same
   * store, a bundle over it, and the node-level documents replayed into it exactly
   * as for a session a hello opens. {@link SessionRecorders.#rehydrate} then
   * replays its journal into its projection.
   *
   * Nothing here decides that a store may be published: {@link published} asks the
   * replayed projection the same question it asks a live one, so a store a peer
   * opened and never agreed anything on stays off the published index across a
   * restart exactly as it does within one lifetime.
   */
  async onModuleInit(): Promise<void> {
    const root = this.config.receiptsDirectory;
    let entries: readonly Dirent[];
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (cause) {
      /* A first start on an empty claim: the bootstrap store is created by the
         module's own provider, so a root that is not there yet is a root with
         nothing to re-open and not a fault. */
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw cause;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || !(await isReceiptStore(join(root, entry.name)))) continue;
      try {
        await this.open(entry.name);
        await this.#rehydrate(entry.name);
      } catch (cause) {
        /* One unreadable store does not keep a node from starting: every other
           session is still publishable, and a start that refused to come up over a
           journal it could not parse would take the whole organization off the air
           for one directory. */
        this.#log.warn(`the store of session ${entry.name} could not be re-opened: ${messageOf(cause)}`);
      }
    }
  }

  /**
   * Replay one store's journal into the session it belongs to.
   *
   * The journal is the append-only log every span of every lifetime was signed
   * into (`<root>/<session>/journal/receipts.jsonl`), and `exportBundle` already
   * derives the published spans file from the whole of it. This is the same read
   * one layer up: the projection is what the console's row, the Session Room's
   * rail and the published index's own eligibility are built from, and all three
   * are facts about the session rather than about the process that observed them.
   *
   * Two of those facts are the registry's own and are taken back off the spans
   * here: the hash of the parameters an operator started the session with, and the
   * stop an operator recorded. The second is load-bearing — after `session.stopped`
   * nothing new is admitted or sent under that id (ADR-010 §5.1) — and a restart
   * that forgot it would re-open a session whose operator had ended it.
   *
   * A span this process has already written is skipped rather than observed a
   * second time: the journal read here is the one this node appends to, so a scan
   * that ran after the first receipt of this lifetime would otherwise count that
   * receipt once from the emitter and once from the file.
   */
  async #rehydrate(sessionId: string): Promise<void> {
    const session = this.#sessions.get(sessionId);
    if (session === undefined) return;

    const entries = await session.store.readReceipts();
    if (entries.length === 0) return;
    const observed = new Set(session.projection.receipts.map((receipt) => receipt.spanId));

    let startedAt: Date | undefined;
    for (const entry of entries) {
      const receipt = decodeReceipt(entry.payload);
      if (startedAt === undefined || receipt.at < startedAt) startedAt = receipt.at;
      if (observed.has(receipt.spanId)) continue;

      session.projection.observe(
        {
          // Every span in this store was emitted by a node through `NodeReceipts`,
          // which is where that union comes from: a journal holds no other
          // writer's spans, and the names come back out as they were written.
          name: receipt.name as NodeSpanName,
          attributes: receipt.attributes,
          ...(receipt.error ? { status: 'error' as const } : {}),
        },
        receipt.spanId,
        receipt.at,
      );

      if (receipt.attributes['session.id'] !== sessionId) continue;
      if (receipt.name === SPAN.sessionStarted) {
        const hash = receipt.attributes['session.parameters_hash'];
        if (typeof hash === 'string') session.parametersHash ??= hash;
      }
      if (receipt.name === SPAN.sessionStopped) session.stoppedAt ??= receipt.at;
    }

    /* When the session started, which is the first receipt filed under it and not
       the moment this process opened its directory. A session never started later
       than the registry already thought it did, so the earlier of the two wins. */
    if (startedAt !== undefined && startedAt < session.startedAt) session.startedAt = startedAt;
    this.#log.log(
      `session ${sessionId} of ${this.config.organization} was re-opened from the claim with ${entries.length} receipt(s)`,
    );
  }

  /**
   * The session anything not bound to an exchange files under.
   *
   * `COHORT_SESSION_ID`, which ADR-010 §5.1 keeps as the id of the bootstrap
   * opening act. A node whose console nobody uses writes every receipt here, as
   * it always did.
   */
  get default(): SessionReceipts {
    return this.#sessions.get(this.config.sessionId) as SessionReceipts;
  }

  /**
   * The sessions this node holds, newest first — the order the index serves.
   *
   * By the session's own start and not by the order the stores opened, which are
   * the same thing until a restart: a store re-opened from the claim is dated by
   * the first receipt in its journal ({@link SessionRecorders.onModuleInit}), so
   * the index a reader fetches after a Pod restart still resolves to the session
   * that started most recently rather than to whichever directory the scan
   * reached first. Sessions that started in the same millisecond keep the order
   * they opened in, newest first, because a sort on one key is only an order when
   * its ties have one too.
   */
  get sessions(): readonly SessionReceipts[] {
    return [...this.#order]
      .reverse()
      .map((id) => this.#sessions.get(id))
      .filter((session): session is SessionRecord => session !== undefined)
      .sort((left, right) => right.startedAt.getTime() - left.startedAt.getTime());
  }

  /**
   * The sessions still open: everything this node holds that no operator stopped.
   *
   * What `/public/status` lists (ADR-010 §5.1). A stopped session keeps its store,
   * its bundle and its row — it happened, and its receipts stay published — so
   * "open" is the absence of a stop and never the absence of a store.
   *
   * Named apart from {@link open}, which opens one: a getter and a method cannot
   * share a name, and the two words would be worth telling apart even if they
   * could.
   */
  get openSessions(): readonly SessionReceipts[] {
    return this.sessions.filter((session) => session.stoppedAt === undefined);
  }

  /**
   * The sessions this node **publishes**: the ones a reader may be pointed at
   * (ADR-010 §5.1, CTO review of SUP-1403).
   *
   * A store opens when a caller's prove names an id, before this node has agreed
   * to anything, so an attested peer can open as many as it likes by sending
   * fresh ids. Nothing is granted by one — it is a directory and a projection —
   * but advertising them would let a peer fill this node's published index with
   * sessions nobody agreed to, and `verify --from` with no `--session` takes the
   * first entry of that index.
   *
   * So what is published is a session this deployment can account for: the
   * bootstrap one, one its own console started, and one that reached an **agreed**
   * exchange. The rest keep their store, their receipts and their row on the
   * operator's own list — a refusal is a receipt like any other, and the operator
   * of this node should see a peer opening sessions here — and are simply not
   * advertised. A reader handed such an id can still fetch it by name.
   */
  get published(): readonly SessionReceipts[] {
    return this.sessions.filter(
      (session) =>
        session.sessionId === this.config.sessionId ||
        session.parametersHash !== undefined ||
        session.projection.outcomes.some((outcome) => outcome.outcome === 'ADMITTED'),
    );
  }

  /**
   * Record what an operator started a session with, once the document is signed.
   *
   * Kept on the registry rather than on the console service because the sessions
   * list is served from here: a row's parameters hash and the store its spans are
   * in are one fact about one session, and two places holding half of it each is
   * how a screen ends up naming a session no store exists under.
   */
  started(sessionId: string, parametersHash: string): void {
    const session = this.#sessions.get(sessionId);
    if (session !== undefined) session.parametersHash = parametersHash;
  }

  /**
   * Whether an operator has stopped this session (ADR-010 §5.1).
   *
   * What the boundary rule is enforced by: **after `session.stopped`, nothing new
   * is admitted or sent under it.** A run that is still going asks no further
   * peer, no result crosses, and a caller that names the id in a hello is refused,
   * all three by asking this.
   *
   * It is deliberately **not** a gate on writing: a step already running finishes
   * its receipts where it was bound — an agent half-way through a corpus, a PSI
   * party mid-round — because a receipt is evidence of something that happened and
   * a bundle whose spans stop mid-step with nothing saying why is worse than one
   * with the tail in it (CTO review of SUP-1403).
   *
   * `false` for an id this node never held — a stop it has no store for is not an
   * end it can claim.
   */
  stopped(sessionId: string | undefined): boolean {
    if (sessionId === undefined) return false;
    return this.#sessions.get(sessionId)?.stoppedAt !== undefined;
  }

  /**
   * Mark a session stopped, and answer whether it was open to begin with
   * (ADR-010 §5.1).
   *
   * Nothing is closed here: the agreements are `AdmittedExchangeStore`'s and the
   * receipts are the console service's to emit. What this holds is the fact that
   * an operator stopped it, which is what keeps a stopped session off
   * `/public/status` and dated on the console's list. `false` for a session
   * already stopped, so a second stop is not a second receipt.
   */
  stop(sessionId: string, at: Date = new Date()): boolean {
    const session = this.#sessions.get(sessionId);
    if (session === undefined || session.stoppedAt !== undefined) return false;
    session.stoppedAt = at;
    this.#log.log(`session ${sessionId} of ${this.config.organization} was stopped by an operator`);
    return true;
  }

  /** One session's receipts, or `undefined` for an id this node has not opened. */
  get(sessionId: string): SessionReceipts | undefined {
    return this.#sessions.get(sessionId);
  }

  /**
   * The receipts to file a step under: the session's where it names one this node
   * holds, and the default otherwise.
   *
   * The fallback is what keeps a `0.1.8` caller working. A hello that carries no
   * `requesterSessionId` — every responder before this version, and every caller
   * that is not a console-started act — is admitted and files under
   * `COHORT_SESSION_ID`, which is exactly what it did before (§5.1, Q23).
   */
  forSession(sessionId: string | undefined): SessionReceipts {
    if (sessionId === undefined) return this.default;
    return this.#sessions.get(sessionId) ?? this.default;
  }

  /**
   * Open a store for a session, or answer the one already open for it.
   *
   * Memoised on the promise and not on the result: two inbound exchanges naming
   * one requester session arrive concurrently, and `ReceiptStore.open` creating
   * the same directory twice is a race this would otherwise have.
   */
  async open(sessionId: string): Promise<SessionReceipts> {
    const existing = this.#sessions.get(sessionId);
    if (existing !== undefined) return existing;
    const opening = this.#opening.get(sessionId);
    if (opening !== undefined) return await opening;

    const started = this.#open(sessionId);
    this.#opening.set(sessionId, started);
    try {
      return await started;
    } finally {
      this.#opening.delete(sessionId);
    }
  }

  async #open(sessionId: string): Promise<SessionReceipts> {
    const recorder = await createReceiptRecorder({
      root: this.config.receiptsDirectory,
      node: this.config.organization,
      // The receipt key of this process, so every session of this deployment
      // verifies against the one key `identity.json` publishes.
      receiptKey: this.bootstrap.receiptKey,
      facts: {
        sessionId,
        spiffeId: `spiffe://${this.config.hostname}/cohort-agent/node/${this.config.boundary.evidenceDigest.slice(0, 12)}`,
        evidenceDigest: this.config.boundary.evidenceDigest,
        cloudBuild: this.config.boundary.cloudBuild,
        evidenceHost: this.config.hostname,
      },
    });
    const projection = new SessionProjection();
    const bundle = new SessionBundleService(this.config, recorder);
    const session: SessionRecord = {
      sessionId,
      receipts: new TappedReceipts(new TracerReceipts(recorder), projection),
      store: recorder.store,
      bundle,
      projection,
      startedAt: new Date(),
    };

    // Everything a reader needs to check this session's spans on their own, in the
    // order it was recorded: the identity document, the trust section, every
    // applied trust generation and the chain behind it, every policy set
    // generation, the rails configuration, the chain and the settings.
    for (const write of this.#nodeDocuments) await write(bundle);

    this.#sessions.set(sessionId, session);
    this.#recorders.set(sessionId, recorder);
    this.#order.push(sessionId);
    this.#log.log(`session ${sessionId} of ${this.config.organization} has a receipt store of its own`);
    return session;
  }

  /**
   * Record a node-level document into every session's bundle, now and later.
   *
   * The holders call this instead of writing into one bundle: which sessions are
   * open is this registry's answer, and a document written into the bootstrap
   * bundle alone would leave a console-started session's bundle unable to check
   * its own spans.
   */
  async recordNodeDocument(write: BundleWrite): Promise<void> {
    this.#nodeDocuments.push(write);
    for (const session of this.#sessions.values()) await write(session.bundle);
  }

  /**
   * Which session an exchange files under, for as long as anything writes a
   * receipt about it (ADR-010 §5.1).
   *
   * The interior of an arc — the agent's plan, its tool and model calls, its
   * conclusion, a PSI run, the crossing of a result — belongs to the session the
   * *exchange* belongs to, and every one of those steps already holds the exchange
   * hash. So the session is bound here once, when the handshake admits, and each
   * of them resolves by the hash rather than being handed a parameter through
   * twenty call sites.
   *
   * It is deliberately **not** `AdmittedExchangeStore`, which expires an entry
   * with the gate's session lifetime: an agreement stops being something a
   * *message* may be held to after fifteen minutes, while a run that is still
   * writing receipts must not start filing them somewhere else half-way through.
   * That is the misfiling shape 3 was rejected for, and reading the expiring store
   * would have reintroduced it.
   *
   * Append-only and unbounded, like the projection and for the same reason: a node
   * is restarted between recordings, the map is one short string per exchange, and
   * forgetting an entry would mean a receipt written under the wrong session.
   */
  bindExchange(exchangeHash: string, sessionId: string | undefined): void {
    if (sessionId === undefined) return;
    this.#byExchange.set(hexDigest(exchangeHash), sessionId);
  }

  /**
   * The receipts of the session an exchange files under; the default where none.
   *
   * Keyed on the **hex** spelling, through the one seam this repository has for
   * the two framings: a handshake names an exchange `sha256/<base64url>` and an
   * admitted session names it as 64 hex (`admitted-session.ts`), and the interior
   * of an arc is reached from both. Normalising in one place is what keeps a
   * crossing from being filed under the default because its caller happened to
   * hold the other spelling.
   */
  forExchange(exchangeHash: string | undefined): SessionReceipts {
    if (exchangeHash === undefined) return this.default;
    return this.forSession(this.#byExchange.get(hexDigest(exchangeHash)));
  }

  /**
   * The node-level documents, each written into every session's bundle.
   *
   * Named methods rather than one `recordNodeDocument(write)` at each call site,
   * so a reader of `BoundaryService` still sees "the set in force is archived"
   * and not a closure. Which documents are node-level and which belong to one
   * session is the split this class exists to make: these are facts about the
   * deployment — what it is, whom its officer trusts, which versions it has
   * approved since, which Cedar it ran, which rails, which chains, which settings
   * — and every session's bundle has to carry them to be checkable on its own.
   */
  async recordIdentity(document: IdentityDocument): Promise<void> {
    await this.recordNodeDocument((bundle) => bundle.recordIdentity(document));
  }

  async recordTrust(): Promise<void> {
    await this.recordNodeDocument((bundle) => bundle.recordTrust());
  }

  /**
   * One applied generation of the policy set.
   *
   * Replayed in order, which is what makes a session that saw an apply carry
   * **both** sets: a bundle that kept only the newest would leave half its Cedar
   * decisions unreplayable (ADR-010 §2.2).
   */
  async recordPolicySet(set: PolicySet, generation = 0): Promise<void> {
    await this.recordNodeDocument((bundle) => bundle.recordPolicySet(set, generation));
  }

  /**
   * One applied generation of the trust section, and the chain behind it.
   *
   * Through the registry, like every other node-level document, and that is the
   * whole of SUP-1452: these two used to be written into the bootstrap bundle
   * alone, so a session a hello opened *after* an officer applied a generation
   * carried only the officer pack's section — and `verify` then checked that
   * session's digest decisions against the pack rather than against the
   * generation the node actually admitted its peers under.
   *
   * Replayed in order, so a session opened later carries every generation the
   * deployment has applied, exactly as it carries every applied policy set.
   */
  async recordAppliedTrust(document: AppliedTrust): Promise<void> {
    await this.recordNodeDocument((bundle) => bundle.recordAppliedTrust(document));
  }

  async recordTrustChain(published: PublishedTrustChain): Promise<void> {
    // Copied, because the caller's arrays are the chain it keeps appending to: a
    // closure over the live ones would replay whatever the chain had become by
    // the time a later session opened, which is not what this write recorded.
    const chain: PublishedTrustChain = {
      records: [...published.records],
      sections: [...published.sections],
      officer: published.officer,
      superseded: [...published.superseded],
    };
    await this.recordNodeDocument((bundle) => bundle.recordTrustChain(chain));
  }

  async recordGuardrails(guardrails: ArchivedGuardrails): Promise<void> {
    await this.recordNodeDocument((bundle) => bundle.recordGuardrails(guardrails));
  }

  async recordProvenance(records: readonly SignedRecord[]): Promise<void> {
    await this.recordNodeDocument((bundle) => bundle.recordProvenance(records));
  }

  async recordSettings(settings: SettingsDocument): Promise<void> {
    await this.recordNodeDocument((bundle) => bundle.recordSettings(settings));
  }

  async recordModelEndpoint(endpoint: VerifiedEndpoint): Promise<void> {
    await this.recordNodeDocument((bundle) => bundle.recordModelEndpoint(endpoint));
  }

  /** Flush every open store. What a shutdown and an export both wait on. */
  async flush(): Promise<void> {
    await Promise.all([...this.#recorders.values()].map((recorder) => recorder.flush()));
  }

  async onModuleDestroy(): Promise<void> {
    /* The stores this registry opened are its to close; the bootstrap recorder is
       the module's own provider and is **not** closed by anything — nothing in
       `apps/node` calls `shutdown()` on `RECEIPT_RECORDER`, which is a gap this
       class did not open and does not close. What it does not do is close it from
       here: a provider shut down by a consumer of it is the kind of ownership two
       objects disagree about later. Its spans are flushed either way — `flush()`
       above covers every store, and a shutdown awaits the act that is running
       (CTO review of SUP-1403). */
    for (const [sessionId, recorder] of this.#recorders) {
      if (sessionId === this.config.sessionId) continue;
      await recorder.shutdown().catch((cause: unknown) => {
        this.#log.warn(`the store of session ${sessionId} did not close cleanly: ${messageOf(cause)}`);
      });
    }
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Whether a directory under the receipts root is one of this node's stores.
 *
 * `ReceiptStore.open` creates `bundle/` under every session directory it opens, so
 * its absence says this directory is not a store — and a start that re-opened
 * whatever it found under the root would create one inside it.
 */
async function isReceiptStore(directory: string): Promise<boolean> {
  return await stat(join(directory, 'bundle'))
    .then((entry) => entry.isDirectory())
    .catch(() => false);
}
