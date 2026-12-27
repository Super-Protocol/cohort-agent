import type { JWK } from 'jose';
import { jcs } from './jcs.js';
import { signDetached, verifyDetached } from './jws.js';
import { importPublicKey, type NodeKeyPair } from './keys.js';

export const IDENTITY_JWS_TYP = 'cohort-identity+jws';

/** `/.well-known/cohort-agent/identity.json`, served unauthenticated by the node's own gate. */
export interface IdentityDocument {
  /** The hostname whose TLS leaf is bound to this node's Deployment Evidence. */
  hostname: string;
  /** The evidence digest this deployment attests to. */
  evidenceDigest: string;
  /** Stable SPIFFE id, without the per-process instance (ADR-005). */
  spiffeId: string;
  instance: string;
  issuedAt: string;
  keys: {
    identity: JWK;
    receipt: JWK;
  };
  /** Detached JWS by the receipt key over JCS of this document without this field. */
  signature?: string;
}

export interface IdentityInput {
  hostname: string;
  evidenceDigest: string;
  spiffeId: string;
  instance: string;
  identityKey: Pick<NodeKeyPair, 'publicJwk'>;
  receiptKey: NodeKeyPair;
  issuedAt?: string;
}

const encoder = new TextEncoder();

/**
 * Build and self-sign the identity document. Its trust does not come from the signature — it comes
 * from being served on the hostname whose TLS leaf is in the node's evidence, observed by the peer
 * over a pinned channel (ADR-001 item 3). The signature is what ties the document to the receipt
 * key, so that a receipt and the document naming its key stand or fall together.
 */
export async function buildIdentityDocument(input: IdentityInput): Promise<IdentityDocument> {
  const document: IdentityDocument = {
    hostname: input.hostname,
    evidenceDigest: input.evidenceDigest,
    spiffeId: input.spiffeId,
    instance: input.instance,
    issuedAt: input.issuedAt ?? new Date().toISOString(),
    keys: {
      identity: input.identityKey.publicJwk,
      receipt: input.receiptKey.publicJwk,
    },
  };
  const signature = await signDetached(
    encoder.encode(jcs(document)),
    input.receiptKey.privateKey,
    input.receiptKey.kid,
    IDENTITY_JWS_TYP,
  );
  return { ...document, signature };
}

export interface IdentityCheck {
  ok: boolean;
  reason?: string;
  receiptKid?: string;
}

/** Verify a document against the receipt key it lists, and against the host and digest it names. */
export async function verifyIdentityDocument(
  document: IdentityDocument,
  expected?: { hostname?: string; evidenceDigest?: string },
): Promise<IdentityCheck> {
  const { signature, ...unsigned } = document;
  if (!signature) return { ok: false, reason: 'identity.json carries no signature' };
  const receiptJwk = unsigned.keys?.receipt;
  if (!receiptJwk) return { ok: false, reason: 'identity.json lists no receipt key' };

  const key = await importPublicKey(receiptJwk);
  const verified = await verifyDetached(signature, encoder.encode(jcs(unsigned)), key);
  if (!verified.ok) return { ok: false, reason: `identity signature: ${verified.reason}` };
  if (verified.kid !== receiptJwk.kid) {
    return { ok: false, reason: 'identity signature names a key the document does not list' };
  }
  if (expected?.hostname && expected.hostname !== unsigned.hostname) {
    return { ok: false, reason: 'identity.json names another hostname' };
  }
  if (expected?.evidenceDigest && expected.evidenceDigest !== unsigned.evidenceDigest) {
    return { ok: false, reason: 'identity.json names another evidence digest' };
  }
  return typeof receiptJwk.kid === 'string' ? { ok: true, receiptKid: receiptJwk.kid } : { ok: true };
}
