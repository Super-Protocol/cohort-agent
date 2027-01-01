import type { NodeReceipts } from '../receipts/receipts.port.js';
import type { SessionBundleService } from '../receipts/session-bundle.service.js';
import type { SessionReceipts, SessionRecorders } from '../receipts/session-recorders.service.js';
import type { SessionProjection } from '../session/session-projection.service.js';
import { RecordingStore } from './recording-store.js';

/**
 * The session registry a unit test hands to a service under test.
 *
 * It opens nothing: the real registry creates a signing recorder and a directory
 * per session, and a unit test of the handshake has neither. What it answers with
 * is the one session the spec already built — its own `RecordingReceipts`,
 * `RecordingBundle` and `SessionProjection` — so a spec asserts on exactly the
 * objects it passed in, whichever session id the code under test asked for.
 *
 * **Which session was asked for is still observable**: `opened` is every id the
 * code requested, in order, so a spec can hold the responder to "it opened a
 * store for the requester's id" without the registry having to be real. The
 * end-to-end suites exercise the opening itself over real stores (`Cohort`).
 *
 * The **store** is the one thing that is per session here, and deliberately so
 * (SUP-1437): one shared `RecordingReceipts` is what lets a spec assert on the
 * spans whichever session they were filed in, but a single shared store would
 * make "the payload landed in the right session's bundle" unfalsifiable — which
 * is exactly how a payload written to the rendered session's store passed every
 * suite in the repository.
 */
export class RecordingRecorders {
  /** Every session id the code under test asked this registry for, in order. */
  readonly opened: string[] = [];

  constructor(
    private readonly receipts: NodeReceipts,
    private readonly bundle: SessionBundleService,
    private readonly projection: SessionProjection,
    /** The id the default session answers under, as `COHORT_SESSION_ID` would. */
    private readonly defaultSessionId = 's-spec',
  ) {}

  get default(): SessionReceipts {
    return this.#session(this.defaultSessionId);
  }

  get sessions(): readonly SessionReceipts[] {
    return [...new Set([...this.opened].reverse()), this.defaultSessionId].map((id) => this.#session(id));
  }

  /** The sessions no stop has been recorded for. */
  get openSessions(): readonly SessionReceipts[] {
    return this.sessions.filter((session) => !this.stops.has(session.sessionId));
  }

  /** Every session, because a stand-in opens no store a caller could have opened. */
  get published(): readonly SessionReceipts[] {
    return this.sessions;
  }

  /** What each session was started with, and which were stopped, for a spec to assert on. */
  readonly parameterHashes = new Map<string, string>();
  readonly stops = new Set<string>();

  started(sessionId: string, parametersHash: string): void {
    this.parameterHashes.set(sessionId, parametersHash);
  }

  stop(sessionId: string): boolean {
    if (this.stops.has(sessionId)) return false;
    this.stops.add(sessionId);
    return true;
  }

  /** Whether an operator stopped this session — what the filing rule asks on every path. */
  stopped(sessionId: string | undefined): boolean {
    return sessionId !== undefined && this.stops.has(sessionId);
  }

  get(sessionId: string): SessionReceipts | undefined {
    return this.opened.includes(sessionId) ? this.#session(sessionId) : undefined;
  }

  forSession(sessionId: string | undefined): SessionReceipts {
    return sessionId === undefined ? this.default : this.#session(sessionId);
  }

  async open(sessionId: string): Promise<SessionReceipts> {
    this.opened.push(sessionId);
    return this.#session(sessionId);
  }

  /** Which exchange was bound to which session, for a spec to assert on. */
  readonly bound = new Map<string, string>();

  bindExchange(exchangeHash: string, sessionId: string | undefined): void {
    if (sessionId !== undefined) this.bound.set(exchangeHash, sessionId);
  }

  forExchange(exchangeHash: string | undefined): SessionReceipts {
    const sessionId = exchangeHash === undefined ? undefined : this.bound.get(exchangeHash);
    return this.forSession(sessionId);
  }

  async recordNodeDocument(write: (bundle: SessionBundleService) => Promise<void>): Promise<void> {
    await write(this.bundle);
  }

  async recordIdentity(): Promise<void> {
    await this.bundle.recordIdentity({} as never);
  }

  async recordTrust(): Promise<void> {
    await this.bundle.recordTrust();
  }

  async recordPolicySet(set: never, generation = 0): Promise<void> {
    await this.bundle.recordPolicySet(set, generation);
  }

  async recordAppliedTrust(document: never): Promise<void> {
    await this.bundle.recordAppliedTrust(document);
  }

  async recordTrustChain(records: never): Promise<void> {
    await this.bundle.recordTrustChain(records);
  }

  async recordGuardrails(guardrails: never): Promise<void> {
    await this.bundle.recordGuardrails(guardrails);
  }

  async recordProvenance(records: never): Promise<void> {
    await this.bundle.recordProvenance(records);
  }

  async recordSettings(settings: never): Promise<void> {
    await this.bundle.recordSettings(settings);
  }

  async recordModelEndpoint(endpoint: never): Promise<void> {
    await this.bundle.recordModelEndpoint(endpoint);
  }

  async flush(): Promise<void> {}

  /** One {@link RecordingStore} per session id, so which store was written to is observable. */
  readonly stores = new Map<string, RecordingStore>();

  /** The store of one session, opened on first ask exactly as the real registry's is. */
  storeFor(sessionId: string): RecordingStore {
    const existing = this.stores.get(sessionId);
    if (existing !== undefined) return existing;
    const store = new RecordingStore(sessionId);
    this.stores.set(sessionId, store);
    return store;
  }

  #session(sessionId: string): SessionReceipts {
    return {
      sessionId,
      receipts: this.receipts,
      store: this.storeFor(sessionId).asStore,
      bundle: this.bundle,
      projection: this.projection,
      startedAt: new Date(0),
      ...(this.parameterHashes.has(sessionId) ? { parametersHash: this.parameterHashes.get(sessionId) as string } : {}),
      ...(this.stops.has(sessionId) ? { stoppedAt: new Date(0) } : {}),
    };
  }

  /** `SessionRecorders` carries private fields, so the cast is the only way to pass this. */
  get asRecorders(): SessionRecorders {
    return this as unknown as SessionRecorders;
  }
}
