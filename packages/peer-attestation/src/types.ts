import type { SignerBinding } from '@super-protocol/swarm-attestation';
import type { JWK } from 'jose';

/**
 * What a verification step can conclude.
 *
 * `ADMITTED` and `DECLINED` are deliberately absent: they are boundary decisions produced by
 * the Cedar engine after both sides have attested (ADR-003, SUP-1243). Attestation can only
 * say "this peer is the approved application in a genuine confidential cloud" (`VERIFIED`),
 * "it is not" (`BLOCKED`), or "I could not run the check" (`ERROR`). An `ERROR` is never
 * rendered as a decision (ADR-001 item 5).
 */
export type AttestationOutcome = 'VERIFIED' | 'BLOCKED' | 'ERROR';

/** The step a verdict was reached at, in the order the pipeline runs them. */
export type AttestationStage = 'pre-check' | 'tls-pin' | 'evidence' | 'digest' | 'identity' | 'key-binding' | 'proof';

/**
 * Why a verdict was reached. Stable, machine-readable, and the thing a receipt carries: the
 * dashboard and `verify` render these, the prose in `detail` is for a human reading a log.
 */
export type AttestationReason =
  // pre-check — configuration, not the peer. These are ERROR.
  | 'pack.peer-not-in-pack'
  | 'pack.no-root-for-cloud'
  | 'pack.no-approved-digests'
  | 'engine.failure'
  // tls-pin
  | 'pin.leaf-changed'
  | 'pin.not-established'
  | 'pin.channel-discarded'
  | 'pin.host-mismatch'
  | 'pin.transport'
  // evidence — stages reported by verifyHostname
  | 'evidence.fetch'
  | 'evidence.cert-chain'
  | 'evidence.untrusted-root'
  | 'evidence.jws'
  | 'evidence.stale'
  | 'evidence.tls-fingerprint'
  | 'evidence.signer-not-hardware-bound'
  | 'evidence.wrong-kind'
  // digest
  | 'digest.malformed'
  | 'digest.not-approved'
  // identity document
  | 'identity.fetch'
  | 'identity.malformed'
  | 'identity.signature'
  | 'identity.hostname-mismatch'
  | 'identity.digest-mismatch'
  // key binding — the caller named a key the identity document does not list
  | 'key-binding.key-not-listed'
  // proof of possession
  | 'proof.nonce-unknown'
  | 'proof.nonce-expired'
  | 'proof.nonce-reused'
  | 'proof.malformed'
  | 'proof.signature'
  | 'proof.key-mismatch'
  | 'proof.binding-mismatch';

export interface IdentityKeyEntry {
  /** RFC 7638 JWK thumbprint of `jwk`. */
  kid: string;
  jwk: JWK;
}

/**
 * `/.well-known/cohort-agent/identity.json`.
 *
 * Served by the node's own gate on the hostname whose TLS leaf is in its Deployment Evidence.
 * A peer that fetched it over a channel pinned to that leaf has observed the binding
 * "these keys belong to the deployment this evidence describes" (ADR-001 item 3).
 */
export interface IdentityDocumentBody {
  version: '1';
  /** The evidence hostname this document is served on. */
  hostname: string;
  /** Lower-case hex of the node's own `evidenceDigest`, as the pack declares digests. */
  evidenceDigest: string;
  /**
   * The **stable** SPIFFE id of the node: trust domain, role and the first 12
   * hex of the evidence digest, derivable from an organization pack and so
   * always present in a pack-sourced entity store (architecture 4.1).
   */
  spiffeId: string;
  /**
   * The per-process instance segment. The workload's own SVID and the `iss`,
   * `sub` and `aud` of an agent passport are `${spiffeId}/${instance}`
   * (ADR-005 item 1); it is random per process start, which is why it is
   * published here rather than derived from the pack.
   */
  instance: string;
  issuedAt: string;
  keys: {
    /** Signs handshake proofs and A2A client requests. */
    identity: IdentityKeyEntry;
    /** Signs receipt spans and this document (ADR-006 decision 2). */
    receipt: IdentityKeyEntry;
  };
}

export interface IdentityDocument extends IdentityDocumentBody {
  /** Compact JWS by `keys.receipt` over the canonical form of the body. */
  signature: string;
}

/** Everything the handshake, the receipts and the session need about a verified peer. */
export interface VerifiedPeer {
  hostname: string;
  /** `sha256/<base64url>` of the TLS leaf this channel is pinned to. */
  tlsFingerprint: string;
  tlsLeafPem: string;
  /** Lower-case hex. */
  evidenceDigest: string;
  cloud: string;
  cloudBuild: string;
  rootFingerprint: string;
  rootName: string;
  signerBinding: SignerBinding;
  bundleIssuedAt: string;
  /** `sha256/<base64url>` over the exact bytes served at `/.well-known/swarm-evidence`. */
  evidenceBundleHash: string;
  evidenceBundleJson: string;
  identity: IdentityDocument;
  /** `sha256/<base64url>` over the canonical form of the identity document body. */
  identityHash: string;
  verifiedAt: string;
}

export interface AttestationVerified {
  outcome: 'VERIFIED';
  peer: VerifiedPeer;
}

export interface AttestationRefused {
  outcome: 'BLOCKED' | 'ERROR';
  stage: AttestationStage;
  reason: AttestationReason;
  /** Prose for a human; never parsed. */
  detail: string;
  hostname: string;
}

export type AttestationVerdict = AttestationVerified | AttestationRefused;

export function blocked(
  hostname: string,
  stage: AttestationStage,
  reason: AttestationReason,
  detail: string,
): AttestationRefused {
  return { outcome: 'BLOCKED', stage, reason, detail, hostname };
}

export function errored(
  hostname: string,
  stage: AttestationStage,
  reason: AttestationReason,
  detail: string,
): AttestationRefused {
  return { outcome: 'ERROR', stage, reason, detail, hostname };
}
