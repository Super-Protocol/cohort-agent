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
  /* The caller named a `requesterSessionId` a live session of **another** caller
     already holds (ADR-010 §5.1). A pre-check like the three above: the gate
     answers it before it has verified anything, and it says nothing about the
     peer's evidence — it says this id is somebody else's to file under. Its own
     code because the reason is signed into both sides' `handshake.outcome`, and a
     receipt that named a missing peer as the cause would be a receipt about
     something that did not happen. Wire-safe for a `0.1.8` caller, which
     stringifies whatever reason it is handed. */
  | 'session.in-use'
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
  // The two halves of a freshness failure. A bundle that is *older* than the window is the
  // platform not having re-signed yet — it says nothing about the deployment, and it is what a
  // cluster space serves for a few seconds after it is published again (SUP-1281). A bundle dated
  // in the *future* is a producer whose clock or payload is wrong, which no amount of waiting
  // mends. They are one stage upstream and read very differently here, so they are two codes.
  | 'evidence.stale'
  | 'evidence.issued-in-future'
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
 * The reasons that say nothing at all about the peer — the environment's answer, not its.
 *
 * Each of these is a refusal a confidential cloud produces around a deployment that is coming up,
 * and that the same question asked a few seconds later does not produce. A caller waiting for a
 * pair of deployments to appear may therefore ask again. Everything else — a digest that is not
 * approved, a document that does not verify, a rotated leaf, a DECLINED from either boundary
 * engine — *is* an answer about the peer, and asking again cannot change it (SUP-1279).
 *
 * The first four never got an answer at all: the connection was refused, or the path asked for is
 * not being served, which is what an unpublished cluster space and a Pod that has not finished
 * booting both look like from outside. `identity.fetch` belongs there even on a 404:
 * `identity.json` is served by the node's own gate and 404s or 503s until the application behind
 * the ingress is serving, which is precisely the condition that resolves itself.
 *
 * `evidence.stale` got an answer, and the answer is still the environment's. The platform re-signs
 * a cluster space's evidence continuously but pauses while the space is unpublished, so a peer
 * that has just been published serves, for a few seconds, a bundle whose age is the time it spent
 * dark — measured on `cohort-dev` as 380 159 ms against a 300 000 ms window, to the second the
 * length of the unpublish. The refresh resumes within ~30 s and one retry cures it, while a node
 * that took it as final was idle for the life of its Pod, which is the condition SUP-1279 set out
 * to remove (SUP-1281). The same code arrives from the other direction too — the callee's gate
 * refusing *us* for a bundle *we* served while still waking up — and one retry is the cure there
 * as well.
 *
 * `evidence.issued-in-future` is deliberately absent: a bundle dated ahead of the verifier's clock
 * beyond the allowed skew is a producer that is wrong rather than late, and waiting only makes it
 * older. That is why the two are separate codes.
 */
export const ENVIRONMENT_REASONS: readonly AttestationReason[] = [
  'pin.transport',
  'pin.not-established',
  'evidence.fetch',
  'identity.fetch',
  'evidence.stale',
];

/**
 * Whether a refusal is one of those.
 *
 * Takes the reason code, or a `${reason}: ${detail}` line that begins with one — which is the shape
 * a handshake decision carries a refusal in (`HandshakeDecision.reason`), the detail being prose
 * for a human and the code the part that is stable.
 */
export function isEnvironmentReason(reason: string): boolean {
  const code = (reason.split(':', 1)[0] ?? '').trim();
  return (ENVIRONMENT_REASONS as readonly string[]).includes(code);
}

export interface IdentityKeyEntry {
  /** RFC 7638 JWK thumbprint of `jwk`. */
  kid: string;
  jwk: JWK;
}

/**
 * A per-process key a previous lifetime of this deployment published, kept after
 * that process ended (ADR-006 decision 3, SUP-1430).
 *
 * The same `{kid, jwk}` pair as a key in force, with the two facts that make it
 * resolvable: the `instance` of the process that held it, so a reader can tell
 * which lifetime a span or a proof belongs to, and the `retiredAt` of the start
 * that observed the succession — never the end of the process itself, which no
 * later process can know.
 *
 * Public halves only. The private halves stay per process and die with it, as
 * ADR-001 item 3 and ADR-006 decision 3 decided: what a retired key does is
 * verify what it signed, and it signs nothing ever again.
 */
export interface RetiredKeyEntry extends IdentityKeyEntry {
  /** The `instance` the document published while this key was in force. */
  instance: string;
  /** When the start that found the process gone recorded the succession. */
  retiredAt: string;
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
    /**
     * The identity keys of this deployment's earlier process lifetimes, and the
     * receipt keys beside them (SUP-1430).
     *
     * Both keys are generated per process and die with it, which is right for a
     * key bound to a deployment's evidence — and which leaves a **persistent**
     * session store (ADR-010 §3) publishing receipts an earlier process signed
     * with a key nothing publishes any more. A store that has outlived seven Pod
     * lifetimes is seven sets of spans checked against one key, and six of them
     * fail.
     *
     * So at the first start after a process ends, the public halves it published
     * are kept on the sealed claim and published here: `verify` resolves a span's
     * signer across `receipt` and `retiredReceipt[]`, and a handshake proof's or
     * a passport's signer across `identity` and `retiredIdentity[]`. Private
     * halves are never kept — a retired key verifies what it signed and signs
     * nothing — so nothing here weakens the binding the evidence makes.
     *
     * Absent on a deployment with no sealed claim: such a node has no history to
     * keep, its store goes with its Pod, and publishing an empty list would be a
     * claim about a past it does not have. The document version stays `'1'`
     * because both additions are optional, exactly as `signing` was.
     */
    retiredIdentity?: RetiredKeyEntry[];
    retiredReceipt?: RetiredKeyEntry[];
    /**
     * The organization signing key — the fourth key (ADR-010 §2.1).
     *
     * Generated inside this process on first start and **persisted**, wrapped,
     * in the node's sealed state: it signs the policy set an officer applies
     * through the console, and a set signed by a key that died with the process
     * that applied it could not be verified afterwards. Published here for the
     * same reason the other two are — so a peer observing this document over a
     * pinned channel binds the key to this deployment's evidence, which is what
     * `verify` step 3a reads.
     *
     * Absent on a node whose pack names no identity provider: such a node applies
     * nothing, generates no signing key, and the field says so rather than
     * publishing a key nothing ever signs with. The document version stays `'1'`
     * because the addition is optional (ADR-010's consequences).
     */
    signing?: IdentityKeyEntry;
    /**
     * Signing keys this node has retired — by rotation (§5.5) or by adopting an
     * imported archive's keys (§3.7).
     *
     * Published because documents they signed keep verifying: `verify` resolves a
     * set's signer by `kid` across the current key and these.
     */
    retiredSigning?: IdentityKeyEntry[];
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
  /**
   * The HTTP status the host answered a fetch with, where one was answered
   * (SUP-1422).
   *
   * Here and not read out of `detail`, because `detail` is prose and a caller
   * that matched on it would be a caller one rewording away from a wrong
   * decision. It exists because 404 and a connection refused are the same
   * `evidence.fetch` reason and are not the same fact about the host: a host that
   * answers and publishes no Deployment Evidence is not an outage, and the
   * identity provider's pass reads it that way (ADR-010 §6a.1). Nothing in the
   * handshake path looks at it — a peer keeps the environment classification
   * SUP-1281 settled.
   */
  status?: number;
}

export type AttestationVerdict = AttestationVerified | AttestationRefused;

/**
 * What one inspection of a host observed, with nothing applied (ADR-010 §4.4).
 *
 * Deliberately **not** an `AttestationVerdict`. A verdict is what a handshake
 * acts on, and this is what an officer reads before deciding: it can carry a
 * verified endpoint *and* a digest nobody has approved at the same time, which no
 * verdict can. Nothing in the handshake path accepts this type, so an inspection
 * cannot stand in for a verification anywhere.
 *
 * `endpoint` is present where the platform's half verified — the pinned leaf, the
 * evidence bundle, its freshness, its root and its signer binding — whatever the
 * digest verdict was. `identity` is present where the document served on that same
 * channel verified too. `refusal` is the step that stopped the inspection, and
 * `endpoint` beside it says how far it got.
 */
export interface InspectedPeer {
  hostname: string;
  /** The cloud and build the evidence was checked against: the peer entry's, or the caller's. */
  cloud: string;
  cloudBuild: string;
  /** Whether the trust in force lists this host as a peer at all. */
  approved: boolean;
  /** The versions approved for it right now — what `digestApproved` was decided against. */
  approvedDigests: readonly string[];
  /** Whether the version it is running is one of them. `false` where nothing verified. */
  digestApproved: boolean;
  endpoint?: VerifiedEndpoint;
  identity?: IdentityDocument;
  /** `sha256/<base64url>` over the canonical form of the identity document body. */
  identityHash?: string;
  refusal?: AttestationRefused;
}

export function blocked(
  hostname: string,
  stage: AttestationStage,
  reason: AttestationReason,
  detail: string,
  status?: number,
): AttestationRefused {
  return { outcome: 'BLOCKED', stage, reason, detail, hostname, ...(status === undefined ? {} : { status }) };
}

export function errored(
  hostname: string,
  stage: AttestationStage,
  reason: AttestationReason,
  detail: string,
): AttestationRefused {
  return { outcome: 'ERROR', stage, reason, detail, hostname };
}
