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
import { SessionRecorders } from '../receipts/session-recorders.service.js';
import { LedgerService } from '../state/ledger.service.js';
import { ProcessKeyHistory } from '../state/process-key-history.service.js';
import { SigningKeyService } from '../state/signing-key.service.js';

/**
 * The node's keys and the document that publishes them (architecture 2.4,
 * ADR-010 §2.1).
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
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
    @Inject(SigningKeyService) private readonly signing: SigningKeyService,
    @Inject(ProcessKeyHistory) private readonly history: ProcessKeyHistory,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  async onModuleInit(): Promise<void> {
    // The signing key has to exist before this document names it, and the state
    // service has usually already asked for it; `ensure` is idempotent.
    await this.signing.ensure();
    this.#identityKey = await generateNodeKey();
    // The keys of the process that held this claim before this one, retired and
    // kept — public halves only — before anything publishes this process's
    // (SUP-1430). It has to happen here and not in the history's own
    // `onModuleInit`: the keys it records are the ones generated on the line
    // above, and a document built before the succession was recorded would
    // publish a deployment whose earlier receipts nothing accounts for.
    await this.history.ensure({
      instance: this.config.instance,
      identity: { kid: this.#identityKey.kid, publicJwk: this.#identityKey.publicJwk },
      receipt: { kid: this.recorder.receiptKey.kid, publicJwk: this.recorder.receiptKey.publicJwk },
    });
    await this.#build();
  }

  /**
   * Re-publish this document after the organization signing key moved
   * (ADR-010 §5.5).
   *
   * The identity key and the receipt key are generated per process and never
   * move **within** one, so this is the signing key's own path and nothing
   * else's: the per-process keys change only by the process ending, which the
   * next start publishes as `keys.retiredIdentity[]` and `keys.retiredReceipt[]`
   * before it builds this document for the first time (SUP-1430). A rotation
   * retires one key for another, and a peer that observed the old `kid` over a
   * pinned channel would be recording a binding for a key that signs nothing.
   * `keys.retiredSigning[]` grows with it, so a document the previous key signed
   * keeps verifying against what this publishes.
   *
   * The bundle and the ledger copies are re-filed with it, which is why
   * `recordIdentity` is a replaceable write on both: a session that saw a
   * rotation has records signed under both keys, and a bundle carrying only the
   * document from before it would leave half of them uncheckable.
   */
  async rebuild(): Promise<void> {
    await this.#build();
  }

  async #build(): Promise<void> {
    const identity = this.#identityKey;
    if (identity === null) throw new Error('the identity document was built before the identity key was generated');
    this.#document = await buildIdentityDocument({
      hostname: this.config.hostname,
      evidenceDigest: this.config.boundary.evidenceDigest,
      spiffeId: this.spiffeId,
      instance: this.config.instance,
      keys: {
        identity,
        // The receipt key the signing processor already holds, so the key this
        // document publishes is the key that signs this node's spans.
        receipt: this.recorder.receiptKey,
      },
      // The per-process keys of this deployment's earlier lifetimes, where it
      // holds a claim that remembers them. A persistent session store publishes
      // the spans of every process that wrote into it, and the key each one
      // signed with is published here or nowhere (SUP-1430).
      ...this.history.published,
      // The organization signing key, where this deployment has one. It is
      // published for the same reason the other two are — so a peer observing
      // this document over a pinned channel binds the key to this deployment's
      // evidence, which is the whole of `verify` step 3a. Absent on a node whose
      // pack names no identity provider: such a node applies nothing and signs
      // nothing, and publishing a key would imply otherwise.
      ...this.signing.published,
    });

    // The session bundle's own copies of what this node publishes about itself (ADR-006
    // decision 5). Written here rather than at export time because `identity.json` and the
    // officer-signed trust section are what every later check is anchored to, and a bundle
    // exported from a node that fell over mid-session should still carry them.
    await this.recorders.recordIdentity(this.#document);
    await this.recorders.recordTrust();
    // And into the published ledger, whose own span signatures are checked
    // against the receipt key this document lists and whose chain is checked
    // against the signing key beside it (ADR-010 §3.8).
    await this.ledger.recordIdentity(this.#document);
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
