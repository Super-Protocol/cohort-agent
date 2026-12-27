import type { ReceiptAttributeValue, ReceiptEmitter, ReceiptSpan } from './receipts.js';
import type { AttestationStage } from './types.js';

/**
 * What a side observed about its peers, read off its own receipts.
 *
 * Both containers verify, in opposite directions — the node before it sends and
 * the gate before it serves — and both write the same spans for it (ADR-006
 * section 7). This is the one reader of those spans, so the two halves of a
 * handshake are projected by the same code and cannot disagree about what a span
 * means; the node and the gate differ only in the `direction` they label the
 * result with.
 *
 * It is fed by {@link tapReceipts} from the emit call itself rather than from a
 * parallel code path: nothing can reach a screen that was not written to the
 * receipts, and nothing written to the receipts is invisible to it. That is the
 * property the dashboard's "no mocked data paths" acceptance rests on
 * (SUP-1249).
 */
export class PeerObservations {
  readonly #byHostname = new Map<string, ObservedPeer>();

  /** Record one receipt. Spans that name no peer are ignored, not guessed about. */
  observe(span: ObservableSpan, at: Date): void {
    const attributes = span.attributes;
    const hostname = text(attributes['peer.hostname']);
    if (hostname === undefined) return;

    /*
     * A `handshake.outcome` span names a peer without being an observation of
     * one: a boundary decision is about a request, and the side that decided it
     * may never have run a verification — a responder's node decides what its
     * gate already attested for it. Such a span updates an observation that
     * exists and creates none, so this is never a list of peers somebody has
     * "verified" with nothing behind the word.
     */
    const peer =
      span.name === 'handshake.outcome' && !isAttestationStage(text(attributes.stage))
        ? (this.#byHostname.get(hostname) ?? null)
        : this.#peer(hostname, at);
    if (peer === null) return;

    switch (span.name) {
      case 'handshake.peer.tls':
        peer.tlsFingerprint = text(attributes['peer.tls_fingerprint']);
        // The span is written after the bundle was received on the pinned
        // channel, so its existence is the fetch having succeeded.
        peer.evidenceFetched = true;
        return;

      case 'handshake.peer.evidence':
        // Written only once the bundle verified against a pinned root and inside
        // `maxBundleAge`: both claims are carried by the span existing rather
        // than by a flag inside it.
        peer.chainVerified = true;
        peer.evidenceFresh = true;
        peer.bundleIssuedAt = text(attributes['peer.bundle_issued_at']);
        peer.signerHardwareBound = hardwareBound(text(attributes['peer.signer_binding']));
        peer.observedDigest = text(attributes['peer.evidence_digest']) ?? peer.observedDigest;
        peer.rootFingerprint = text(attributes['peer.root_fingerprint']);
        return;

      case 'handshake.peer.digest':
        peer.observedDigest = text(attributes['peer.observed_digest']) ?? peer.observedDigest;
        peer.approvedDigests = list(attributes['peer.expected_digests']);
        peer.cloudBuild = text(attributes['peer.cloud_build']);
        peer.digestApproved = text(attributes.decision) === 'approved';
        return;

      case 'handshake.peer.identity':
        peer.identityHash = text(attributes['peer.identity_hash']);
        return;

      case 'handshake.peer.proof':
        // The caller's own policy hash, as its hello announced it. Labelled as
        // the peer's claim everywhere it is rendered.
        peer.policyHash = text(attributes['policy.hash']);
        return;

      case 'handshake.outcome': {
        const outcome = text(attributes.outcome);
        if (outcome === undefined) return;
        peer.attestation = attestationOf(outcome, text(attributes.stage));
        peer.stage = text(attributes.stage);
        peer.reason = text(attributes.reason);
        peer.at = at;
        return;
      }

      default:
        return;
    }
  }

  get peers(): readonly ObservedPeer[] {
    return [...this.#byHostname.values()];
  }

  find(hostname: string): ObservedPeer | undefined {
    return this.#byHostname.get(hostname);
  }

  #peer(hostname: string, at: Date): ObservedPeer | null {
    const existing = this.#byHostname.get(hostname);
    if (existing !== undefined) return existing;
    const peer: ObservedPeer = { hostname, at };
    this.#byHostname.set(hostname, peer);
    return peer;
  }
}

/**
 * Any span with a name and `cohort.`-less attributes — what both the node's
 * receipt port and the gate's emitter produce. Structural on purpose: this
 * module reads spans, and nothing about it should decide how they are written.
 */
export interface ObservableSpan {
  readonly name: string;
  readonly attributes: Readonly<Record<string, ReceiptAttributeValue | undefined>>;
}

/** One peer, as this side's own verification spans describe it. */
export interface ObservedPeer {
  hostname: string;
  /** When the last span about this peer was written. */
  at: Date;
  tlsFingerprint?: string | undefined;
  evidenceFetched?: boolean | undefined;
  chainVerified?: boolean | undefined;
  evidenceFresh?: boolean | undefined;
  bundleIssuedAt?: string | undefined;
  signerHardwareBound?: boolean | undefined;
  rootFingerprint?: string | undefined;
  observedDigest?: string | undefined;
  approvedDigests?: string[] | undefined;
  cloudBuild?: string | undefined;
  digestApproved?: boolean | undefined;
  identityHash?: string | undefined;
  /** The peer's own `policy.hash`, as its hello announced it. */
  policyHash?: string | undefined;
  /** The attestation half of the verdict, which is all these spans can say. */
  attestation?: 'VERIFIED' | 'BLOCKED' | 'ERROR' | undefined;
  stage?: string | undefined;
  reason?: string | undefined;
}

/**
 * The emitter, with {@link PeerObservations} reading over its shoulder.
 *
 * The span reaches the inner emitter unchanged; this adds nothing to the
 * receipt, and removes nothing from it.
 */
export function tapReceipts(
  inner: ReceiptEmitter,
  observations: PeerObservations,
  now: () => Date = () => new Date(),
): ReceiptEmitter {
  return {
    emit(span: ReceiptSpan): void {
      inner.emit(span);
      observations.observe(span, now());
    },
  };
}

/**
 * The verdict this side reached about a peer, or `undefined` while it is still
 * reaching one.
 *
 * An outcome span is written at the end of a handshake, after the boundary has
 * decided, so a caller that has verified and is holding a challenge has none yet.
 * The verifier writes `handshake.peer.identity` as the last step of a successful
 * run, so that span is the verification having completed — and a peer with
 * neither is a peer this side has not finished checking, which is said by
 * leaving the field out rather than by calling it an error.
 */
export function verdictOf(peer: ObservedPeer): 'VERIFIED' | 'BLOCKED' | 'ERROR' | undefined {
  if (peer.attestation !== undefined) return peer.attestation;
  return peer.identityHash !== undefined ? 'VERIFIED' : undefined;
}

/**
 * The attestation verdict a `handshake.outcome` span carries.
 *
 * ADMITTED and DECLINED are boundary decisions reached *after* attestation
 * passed, so they mean VERIFIED here; only BLOCKED and ERROR are attestation
 * verdicts of their own (ADR-001 item 5).
 */
export function attestationOf(outcome: string, stage: string | undefined): 'VERIFIED' | 'BLOCKED' | 'ERROR' {
  if (outcome === 'ADMITTED' || outcome === 'DECLINED') return 'VERIFIED';
  if (outcome === 'BLOCKED') return 'BLOCKED';
  if (outcome === 'ERROR') return 'ERROR';
  return stage?.startsWith('attestation.') === true ? 'BLOCKED' : 'ERROR';
}

/**
 * The closed attestation vocabulary, as a side writes it on an outcome span.
 *
 * Typed as a record over {@link AttestationStage} rather than a list of strings:
 * a stage added to that union does not compile until it is listed here, and the
 * failure is at the one place that decides what counts as a verification.
 */
const ATTESTATION_STAGES: Record<AttestationStage, true> = {
  'pre-check': true,
  'tls-pin': true,
  evidence: true,
  digest: true,
  identity: true,
  'key-binding': true,
  proof: true,
};

/**
 * Whether a `handshake.outcome` stage is a verdict about the peer.
 *
 * An allow-list, not a deny-list, and the difference is a bug this had: the
 * stages a node writes are open — `boundary.*` for a Cedar decision, `error.*`
 * for its own machinery, `passport.*` for a chain it would not accept (SUP-1247)
 * — while the attestation vocabulary is closed. Reading "not a boundary decision"
 * as "a verification" published a passport refusal as an attestation verdict of a
 * check the node never ran, under a hostname whose card then had no observed
 * digest and dropped off the board.
 *
 * The node prefixes the stage it relays (`attestation.digest`); the gate writes
 * it bare (`digest`), because its own verifier produced it.
 */
function isAttestationStage(stage: string | undefined): boolean {
  if (stage === undefined) return false;
  if (stage.startsWith('attestation.')) return true;
  return Object.hasOwn(ATTESTATION_STAGES, stage);
}

/** `kind/challenge/binding`, as `encodeSignerBinding` writes it. */
function hardwareBound(binding: string | undefined): boolean | undefined {
  if (binding === undefined) return undefined;
  if (binding.endsWith('/not-hardware-bound')) return false;
  if (binding.endsWith('/hardware-bound')) return true;
  return undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function list(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;
}
