import { Inject, Injectable, Logger } from '@nestjs/common';
import { GATE_CONFIG, type GateConfig } from '../config/gate-config.token.js';

/**
 * What the gate hands to `node` once a caller is admitted.
 *
 * `node` listens on localhost and trusts this envelope: the gate is the only thing that can
 * reach it, and it reaches it only after both attestation checks passed. The boundary decision
 * itself is the node's (SUP-1243); the gate never evaluates a policy.
 */
export interface AdmittedCaller {
  hostname: string;
  keyId: string;
  evidenceDigest: string;
  identityHash: string;
  tlsFingerprint: string;
  /** The stable SPIFFE id from the caller's identity document — the Cedar principal. */
  spiffeId: string;
  /** The per-process instance the same document publishes (ADR-005 item 1). */
  instance: string;
  /** That document, exactly as it was fetched over the pinned channel. */
  identity: unknown;
  /**
   * The caller's Deployment Evidence and the TLS leaf the channel was pinned to,
   * both as the gate read them, so the node can archive them into the session
   * bundle wherever the verdict was reached (SUP-1453).
   */
  evidenceBundleJson: string;
  tlsLeafPem: string;
  policyHash: string;
  policySigner: string;
  exchangeHash: string;
  /** The `HandshakeProve` JWS, stored in the session bundle (ADR-001 item 2). */
  proofJws: string;
  /** The agent passport chain the caller presented, root first (ADR-005). */
  passportChain: string[];
}

export interface NodeExchangeResponse {
  /** `BLOCKED` is the node refusing the caller's passport chain (SUP-1247). */
  outcome: 'ADMITTED' | 'DECLINED' | 'BLOCKED' | 'ERROR';
  [key: string]: unknown;
}

@Injectable()
export class NodeClient {
  readonly #logger = new Logger(NodeClient.name);

  constructor(@Inject(GATE_CONFIG) private readonly config: GateConfig) {}

  /**
   * The identity document `node` publishes. The gate serves it unchanged; the keys behind it
   * are non-extractable and stay in the node's process.
   */
  async identity(): Promise<unknown> {
    const url = new URL('/internal/identity', this.config.nodeUrl);
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    if (!response.ok) {
      throw new Error(`node answered ${response.status} for GET /internal/identity`);
    }
    return response.json();
  }

  /**
   * The node's reduced session status, for the public status page (SUP-1249).
   *
   * `null` when the node has no session to report yet: a node that has written no
   * receipt answers 503, and that is a state the board renders rather than an
   * error to log.
   */
  async publicStatus(): Promise<unknown | null> {
    const url = new URL('/internal/public-status', this.config.nodeUrl);
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    if (response.status === 503) return null;
    if (!response.ok) {
      throw new Error(`node answered ${response.status} for GET /internal/public-status`);
    }
    return response.json();
  }

  /**
   * A file of the session's receipt bundle, or `null` when the node's own manifest does not name
   * it (SUP-1250).
   *
   * Returned as text rather than parsed: the bundle carries PEM certificates, a JSON Lines
   * signature file and compact JWTs beside its JSON, and a gate that parsed what it relays would
   * be a gate that could change a byte of evidence.
   */
  async receiptBundle(path: string): Promise<string | null> {
    const url = new URL(path.length === 0 ? '/internal/receipts' : `/internal/receipts/${path}`, this.config.nodeUrl);
    const response = await fetch(url, { headers: { accept: '*/*' } });
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`node answered ${response.status} for GET ${url.pathname}`);
    }
    return await response.text();
  }

  /**
   * A file of the organization ledger, or `null` where the node publishes none
   * (ADR-010 §3.8).
   *
   * Text rather than parsed, for the reason the session bundle is: the ledger
   * carries a JSON Lines signature file beside its JSON, and a gate that parsed
   * what it relays would be a gate that could change a byte of evidence.
   */
  async ledger(path: string): Promise<string | null> {
    const url = new URL(path.length === 0 ? '/internal/ledger' : `/internal/ledger/${path}`, this.config.nodeUrl);
    const response = await fetch(url, { headers: { accept: '*/*' } });
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`node answered ${response.status} for GET ${url.pathname}`);
    }
    return await response.text();
  }

  /**
   * The applied trust section this node has in force (ADR-010 §4.4).
   *
   * `null` on 404, which is a deployment whose pack names no identity provider:
   * it applies nothing, so the mounted pack is the trust in force and the gate
   * keeps serving from it. Anything else throws — a gate that read a transport
   * failure as "there is no applied trust" would be a gate that quietly widened
   * back to the pack every time the node was busy.
   */
  async appliedTrust(): Promise<unknown | null> {
    const url = new URL('/internal/trust/applied', this.config.nodeUrl);
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`node answered ${response.status} for GET /internal/trust/applied`);
    }
    return response.json();
  }

  /** Forwards an exchange request. Only ever called after `prove` succeeded. */
  async exchange(body: { caller: AdmittedCaller; exchangeRequest: unknown }): Promise<NodeExchangeResponse> {
    return this.#post('/internal/exchange', body);
  }

  /** Forwards A2A traffic of an admitted session. */
  async a2a(body: unknown, session: { id: string; callerHost: string }): Promise<unknown> {
    return this.#post('/internal/a2a', { session, body });
  }

  async #post(path: string, body: unknown): Promise<NodeExchangeResponse> {
    const url = new URL(path, this.config.nodeUrl);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      this.#logger.error(`node answered ${response.status} for ${path}`);
      return { outcome: 'ERROR', stage: 'node', reason: `node answered ${response.status}` };
    }
    return (await response.json()) as NodeExchangeResponse;
  }
}
