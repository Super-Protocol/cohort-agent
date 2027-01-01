import type { SessionBundleService } from '../receipts/session-bundle.service.js';
import type { SessionRecorders } from '../receipts/session-recorders.service.js';

/** One call the session bundle was asked to file, for a suite to assert on. */
export interface RecordedArtifact {
  kind:
    | 'trust'
    | 'applied-trust'
    | 'trust-chain'
    | 'identity'
    | 'policy-set'
    | 'guardrails'
    | 'peer'
    | 'caller'
    | 'model-endpoint'
    | 'exchange'
    | 'proof'
    | 'passports'
    | 'provenance'
    | 'settings'
    | 'session';
  /** The peer, the organization or the exchange the call was about, where there is one. */
  subject?: string;
}

/**
 * The session bundle a unit test hands to a service under test.
 *
 * It files nothing: the real service writes into the receipt store's append-only bundle directory,
 * and a unit test of the handshake has no store. What a suite asserts on is that the service asked
 * for the right thing at the right point — the end-to-end suites exercise the writing itself over
 * a real store (`Cohort`).
 */
export class RecordingBundle {
  readonly artifacts: RecordedArtifact[] = [];

  async recordTrust(): Promise<void> {
    this.artifacts.push({ kind: 'trust' });
  }

  async recordAppliedTrust(document: { generation: number }): Promise<void> {
    this.artifacts.push({ kind: 'applied-trust', subject: String(document.generation) });
  }

  async recordTrustChain(chain: { records: { length: number }; superseded?: { length: number } }): Promise<void> {
    /* The number of records **and** of superseded chains, because a suite that
       asserted on the first alone would pass over a node that published a
       re-anchored chain and dropped the one it replaced (SUP-1458). */
    this.artifacts.push({
      kind: 'trust-chain',
      subject: `${chain.records.length}+${chain.superseded?.length ?? 0}`,
    });
  }

  async recordIdentity(): Promise<void> {
    this.artifacts.push({ kind: 'identity' });
  }

  async recordPolicySet(set: { organization: string }): Promise<void> {
    this.artifacts.push({ kind: 'policy-set', subject: set.organization });
  }

  async recordGuardrails(guardrails: { configHash: string }): Promise<void> {
    this.artifacts.push({ kind: 'guardrails', subject: guardrails.configHash });
  }

  async recordPeer(peer: { hostname: string }): Promise<void> {
    this.artifacts.push({ kind: 'peer', subject: peer.hostname });
  }

  async recordCaller(caller: { hostname: string }): Promise<void> {
    this.artifacts.push({ kind: 'caller', subject: caller.hostname });
  }

  async recordModelEndpoint(endpoint: { hostname: string }): Promise<void> {
    this.artifacts.push({ kind: 'model-endpoint', subject: endpoint.hostname });
  }

  async recordExchange(args: { exchangeHash: string }): Promise<void> {
    this.artifacts.push({ kind: 'exchange', subject: args.exchangeHash });
  }

  async recordProof(hostname: string): Promise<void> {
    this.artifacts.push({ kind: 'proof', subject: hostname });
  }

  async recordPassports(chain: readonly string[]): Promise<void> {
    this.artifacts.push({ kind: 'passports', subject: String(chain.length) });
  }

  async recordProvenance(records: readonly { record: { generation: number } }[] = []): Promise<void> {
    this.artifacts.push({ kind: 'provenance', subject: String(records.length) });
  }

  async recordSettings(settings: { generation: number }): Promise<void> {
    this.artifacts.push({ kind: 'settings', subject: String(settings.generation) });
  }

  async recordSession(signed: { session: { sessionId: string } }): Promise<void> {
    this.artifacts.push({ kind: 'session', subject: signed.session.sessionId });
  }

  /** `SessionBundleService` carries private fields, so the cast is the only way to pass this. */
  get asService(): SessionBundleService {
    return this as unknown as SessionBundleService;
  }

  /**
   * The same object where a service takes the **registry** instead of one bundle.
   *
   * The node-level document methods have the same names on both — deliberately,
   * so that `BoundaryService` still reads "the set in force is archived" — so one
   * stand-in serves both seams and a suite asserts on the same `artifacts` list
   * whichever a service was given.
   */
  get asRecorders(): SessionRecorders {
    return this as unknown as SessionRecorders;
  }

  kinds(kind: RecordedArtifact['kind']): RecordedArtifact[] {
    return this.artifacts.filter((artifact) => artifact.kind === kind);
  }
}
