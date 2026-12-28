import {
  buildIdentityDocument,
  generateNodeKey,
  type HandshakeBinding,
  type IdentityDocument,
  type NodeKey,
  signHandshakeProof,
  svidOf,
} from '@cohort-agent/peer-attestation';
import type { ReceiptRecorder } from '@cohort-agent/receipts';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { RECEIPT_RECORDER } from '../receipts/receipts.port.js';
import { SessionBundleService } from '../receipts/session-bundle.service.js';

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
 * exchange request against the caller it attested without deriving anything. The
 * per-process instance is published beside it, and the pair is the workload SVID
 * an agent passport is issued by, for and to (ADR-005 item 1).
 */
@Injectable()
export class NodeIdentityService implements OnModuleInit {
  #identityKey: NodeKey | null = null;
  #document: IdentityDocument | null = null;

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPT_RECORDER) private readonly recorder: ReceiptRecorder,
    @Inject(SessionBundleService) private readonly bundle: SessionBundleService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.#identityKey = await generateNodeKey();
    this.#document = await buildIdentityDocument({
      hostname: this.config.hostname,
      evidenceDigest: this.config.boundary.evidenceDigest,
      spiffeId: this.spiffeId,
      instance: this.config.instance,
      keys: {
        identity: this.#identityKey,
        // The receipt key the signing processor already holds, so the key this
        // document publishes is the key that signs this node's spans.
        receipt: this.recorder.receiptKey,
      },
    });

    // The session bundle's own copies of what this node publishes about itself (ADR-006
    // decision 5). Written here rather than at export time because `identity.json` and the
    // officer-signed trust section are what every later check is anchored to, and a bundle
    // exported from a node that fell over mid-session should still carry them.
    await this.bundle.recordIdentity(this.#document);
    await this.bundle.recordTrust();
  }

  /** The stable SPIFFE id — the Cedar principal of this node (architecture 4.1). */
  get spiffeId(): string {
    return `spiffe://${this.config.hostname}/cohort-agent/node/${this.config.boundary.evidenceDigest.slice(0, 12)}`;
  }

  /**
   * This workload's SVID: the stable id with this process's instance appended.
   *
   * `iss`, `sub` and `aud` of every passport this node signs or accepts are this
   * form, and a receiver derives the same string from the identity document it
   * attested, so "the peer I verified" and "the party this token names" are one
   * comparison rather than two conventions.
   */
  get svid(): string {
    return svidOf({ spiffeId: this.spiffeId, instance: this.config.instance });
  }

  /**
   * The identity key, for the one other thing that signs with it: the agent
   * passport (ADR-005 item 2).
   *
   * Still the non-extractable key generated in this process — it cannot be
   * exported, logged or sent, and handing the handle to a service in the same
   * container gives away nothing that `signProof` does not already do.
   */
  get identityKey(): NodeKey {
    if (this.#identityKey === null) throw new Error('the identity key is not generated yet');
    return this.#identityKey;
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
