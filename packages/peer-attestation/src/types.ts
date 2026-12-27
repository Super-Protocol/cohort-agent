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

/**
 * The reasons that say nothing at all about the peer.
 *
 * Each of these means the check never got an answer: the connection was refused, or the path it
 * asked for is not being served. On a confidential cloud that is what an unpublished cluster space
 * and a Pod that has not finished booting both look like from outside, so a caller that is waiting
 * for a deployment to appear may ask again. Everything else — a digest that is not approved, a
 * document that does not verify, a rotated leaf — *is* an answer about the peer, and asking again
 * cannot change it (SUP-1279).
 *
 * `identity.fetch` belongs here even on a 404: `identity.json` is served by the node's own gate and
 * 404s or 503s until the application behind the ingress is serving, which is precisely the
 * condition that resolves itself.
 */
export const TRANSPORT_REASONS: readonly AttestationReason[] = [
  'pin.transport',
  'pin.not-established',
  'evidence.fetch',
  'identity.fetch',
];

/**
 * Whether a refusal is one of those.
 *
 * Takes the reason code, or a `${reason}: ${detail}` line that begins with one — which is the shape
 * a handshake decision carries a refusal in (`HandshakeDecision.reason`), the detail being prose
 * for a human and the code the part that is stable.
 */
export function isTransportReason(reason: string): boolean {
  const code = (reason.split(':', 1)[0] ?? '').trim();
  return (TRANSPORT_REASONS as readonly string[]).includes(code);
}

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
/**
 * A host whose Deployment Evidence verified on the channel it was pinned to.
 *
 * This is everything the *platform* vouches for: the TLS leaf, the evidence
 * bundle, the root it chains to, the signer binding and the approved digest. It
 * stops short of the identity document, because that document is this
 * application's and not the platform's — the Confidential Router verifies to
 * exactly this much and serves no `identity.json` (architecture 5.3, SUP-1248).
 */
export interface VerifiedEndpoint {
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
  verifiedAt: string;
}

/**
 * A Cohort Agent peer: a verified endpoint that also served an identity document
 * naming the same hostname and digest, signed by the receipt key it lists. Only
 * this is a peer; the waived endpoint above is not, and the type says so.
 */
export interface VerifiedPeer extends VerifiedEndpoint {
  identity: IdentityDocument;
  /** `sha256/<base64url>` over the canonical form of the identity document body. */
  identityHash: string;
}

export interface AttestationVerified {
  outcome: 'VERIFIED';
  peer: VerifiedPeer;
}

/** The verdict on a model endpoint. `endpoint`, not `peer`: it is not one. */
export type EndpointVerdict = { outcome: 'VERIFIED'; endpoint: VerifiedEndpoint } | AttestationRefused;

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
