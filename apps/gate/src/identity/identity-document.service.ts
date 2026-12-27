import { type IdentityDocument, verifyIdentityDocument } from '@cohort-agent/peer-attestation';
import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { NodeClient } from '../node/node-client.service.js';

/**
 * The identity document, fetched from `node` and served unchanged.
 *
 * The keys are generated inside `node` and never leave it: they are non-extractable, so they
 * cannot cross a container boundary, and `node` is the A2A client, the handshake orchestrator
 * and the receipt signer (architecture 1.1) — it has to hold the keys it signs with. The gate's
 * only part in identity-by-publication is to serve that document, unauthenticated, on the
 * hostname whose TLS leaf the node's Deployment Evidence binds.
 *
 * The gate does not rewrite it and does not sign anything: a peer verifies the document against
 * the receipt key the document itself lists, so anything the gate changed would fail that check.
 */
@Injectable()
export class IdentityDocumentService {
  readonly #logger = new Logger(IdentityDocumentService.name);
  #cached: { document: IdentityDocument; at: number } | null = null;

  constructor(@Inject(NodeClient) private readonly node: NodeClient) {}

  /**
   * Served at `/.well-known/cohort-agent/identity.json`.
   *
   * Cached for a few seconds: a peer fetches it once per handshake, and the document only
   * changes when `node` restarts — which is also when the cache is gone.
   */
  async document(now: number = Date.now()): Promise<IdentityDocument> {
    if (this.#cached && now - this.#cached.at < CACHE_TTL_MS) return this.#cached.document;

    const fetched = await this.node.identity().catch((error: unknown) => {
      this.#logger.error(`node did not serve its identity document: ${(error as Error).message}`);
      return null;
    });
    if (!fetched) {
      // Serving a stale or invented document would be worse than serving none: a peer would
      // pin keys this deployment cannot sign with.
      throw new ServiceUnavailableException('the node has not published its identity document yet');
    }

    // Checked on the way through, so a node that signs with a key it does not publish is caught
    // here rather than by every peer in turn.
    const checked = await verifyIdentityDocument({ raw: fetched });
    if (!checked.ok) {
      this.#logger.error(`the node's identity document does not verify: ${checked.detail}`);
      throw new ServiceUnavailableException('the node published an identity document that does not verify');
    }

    this.#cached = { document: checked.document, at: now };
    return checked.document;
  }

  /** Drops the cache. Used by the tests; a restart of `node` has the same effect. */
  forget(): void {
    this.#cached = null;
  }
}

const CACHE_TTL_MS = 5_000;
