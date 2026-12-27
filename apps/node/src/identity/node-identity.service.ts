import {
  buildIdentityDocument,
  generateNodeKey,
  type HandshakeBinding,
  type IdentityDocument,
  type NodeKey,
  signHandshakeProof,
} from '@cohort-agent/peer-attestation';
import type { ReceiptRecorder } from '@cohort-agent/receipts';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { RECEIPT_RECORDER } from '../receipts/receipts.module.js';

/**
 * The node's two keys and the document that publishes them (architecture 2.4).
 *
 * Both are non-extractable ES256 keys that exist only in this process, and both
 * are generated here rather than in the gate: `node` is the A2A client, so it is
 * what signs a handshake proof, and it is the receipt signer, so the receipt key
 * has to be the one the signing span processor holds. A key generated in the
 * gate could sign neither (SUP-1242 review).
 *
 * The document is built and verified by `@cohort-agent/peer-attestation` — the
 * package whose `PeerVerifier` reads it on the wire — so there is one shape and
 * one builder rather than one per container. The gate fetches it from
 * `GET /internal/identity` and serves it unchanged.
 *
 * The published SPIFFE id is the **stable** one: trust domain plus the first 12
 * hex of the evidence digest, with no instance segment (architecture 4.1). That
 * is what the Cedar principal is, so a callee can compare the subject of an
 * exchange request against the caller it attested without deriving anything.
 */
@Injectable()
export class NodeIdentityService implements OnModuleInit {
  #identityKey: NodeKey | null = null;
  #document: IdentityDocument | null = null;

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPT_RECORDER) private readonly recorder: ReceiptRecorder,
  ) {}

  async onModuleInit(): Promise<void> {
    this.#identityKey = await generateNodeKey();
    this.#document = await buildIdentityDocument({
      hostname: this.config.hostname,
      evidenceDigest: this.config.boundary.evidenceDigest,
      spiffeId: this.spiffeId,
      keys: {
        identity: this.#identityKey,
        // The receipt key the signing processor already holds, so the key this
        // document publishes is the key that signs this node's spans.
        receipt: this.recorder.receiptKey,
      },
    });
  }

  /** The stable SPIFFE id — the Cedar principal of this node (architecture 4.1). */
  get spiffeId(): string {
    return `spiffe://${this.config.hostname}/cohort-agent/node/${this.config.boundary.evidenceDigest.slice(0, 12)}`;
  }

  /** Served at `/.well-known/cohort-agent/identity.json` by the gate, unauthenticated. */
  get document(): IdentityDocument {
    if (this.#document === null) throw new Error('the identity document is not built yet');
    return this.#document;
  }

  get identityKid(): string {
    return this.document.keys.identity.kid;
  }

  /**
   * Sign the handshake proof. Possession of the key the identity document lists
   * is what the callee's gate checks, and nothing else proves the caller is the
   * deployment that published it.
   */
  signProof(binding: HandshakeBinding): Promise<string> {
    if (this.#identityKey === null) throw new Error('the identity key is not generated yet');
    return signHandshakeProof(binding, this.#identityKey);
  }
}
