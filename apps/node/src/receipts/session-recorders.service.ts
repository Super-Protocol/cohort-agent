import type { PolicySet } from '@cohort-agent/boundary';
import { hexDigest, type IdentityDocument, type VerifiedEndpoint } from '@cohort-agent/peer-attestation';
import { createReceiptRecorder, type ReceiptRecorder } from '@cohort-agent/receipts';
import type { ArchivedGuardrails, SettingsDocument, SignedRecord } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { type NodeReceipts, RECEIPT_RECORDER, RECEIPTS } from './receipts.port.js';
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
  readonly bundle: SessionBundleService;
  readonly projection: SessionProjection;
  readonly startedAt: Date;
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
 * ## Node-level documents
 *
 * The identity document, the officer-signed trust section, the policy sets, the
 * rails configuration, the applied chain and the settings are facts about the
 * **node**, not about a session, and every session's bundle needs them to be
 * checkable on its own. They are therefore recorded through this registry rather
 * than into one bundle: each write goes to every store that is open and is
 * replayed into every store opened afterwards, in the order it was made. A set
 * applied mid-session reaches the bundles of the sessions already running and the
 * bundles of the ones that start after it.
 */
@Injectable()
export class SessionRecorders implements OnModuleDestroy {
  readonly #log = new Logger(SessionRecorders.name);
  readonly #sessions = new Map<string, SessionReceipts>();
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
    const session: SessionReceipts = {
      sessionId: config.sessionId,
      receipts: bootstrapReceipts,
      bundle: bootstrapBundle,
      projection: bootstrapProjection,
      startedAt: new Date(),
    };
    this.#sessions.set(session.sessionId, session);
    this.#recorders.set(session.sessionId, bootstrap);
    this.#order.push(session.sessionId);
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

  /** The sessions this node holds, newest first — the order the index serves. */
  get sessions(): readonly SessionReceipts[] {
    return [...this.#order]
      .reverse()
      .map((id) => this.#sessions.get(id))
      .filter((session): session is SessionReceipts => session !== undefined);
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
    const session: SessionReceipts = {
      sessionId,
      receipts: new TappedReceipts(new TracerReceipts(recorder), projection),
      bundle,
      projection,
      startedAt: new Date(),
    };

    // Everything a reader needs to check this session's spans on their own, in the
    // order it was recorded: the identity document, the trust section, every
    // policy set generation, the rails configuration, the chain and the settings.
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
   * session is the split this class exists to make: these six are facts about the
   * deployment — what it is, whom its officer trusts, which Cedar it ran, which
   * rails, which chain, which settings — and every session's bundle has to carry
   * them to be checkable on its own.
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
