/**
 * The peers screen's own arithmetic: the node's two documents projected onto what
 * the screen draws, and the screen's three controls projected back onto what a
 * `peers/apply` body carries (ADR-010 §4.4, SUP-1419).
 *
 * Here rather than inside the components for the reason `boundary-draft.ts` and
 * `settings-draft.ts` are: each of these is a decision with a wrong answer, and
 * the wrong answer is invisible on a screenshot. Three of them are worth naming.
 *
 * ## The four checks are the node's verdicts, padded and never recomputed
 *
 * `inspect` runs a real verification and reports which check stopped it, with the
 * stable `AttestationReason` behind the failure. {@link evidenceOf} carries that
 * through; it does not decide from the fields beside it. A console that derived
 * the strip from "was the root pinned" would colour `chain` green for a bundle
 * whose signer is not bound to measured hardware — a host the node refuses, drawn
 * as a host it accepts, on the screen where somebody decides whom to trust.
 *
 * ## A peer with no approved version is a row, not an absence
 *
 * The trust section keeps the entry and drops the digests, which is what makes
 * the next handshake BLOCKED at the digest stage rather than an ERROR about a
 * pack somebody half-filled (§4.2). So {@link approvedPeersOf} emits every peer
 * of the trust in force, with `versions: []` where an officer withdrew them all —
 * a screen that filtered those out would hide exactly the peer an officer has come
 * to re-approve.
 *
 * ## An apply is a delta, and this file is where the delta is built
 *
 * `add` travels with an `approve` for the same host in one request, because a peer
 * added with no approved version is not a revoked peer — nobody withdrew anything
 * — and its first handshake would meet the verifier's "the pack approves no digest
 * for this peer", an ERROR about a misconfigured deployment (§4a item 4).
 * {@link addAndApprove} is that pairing, in one place, so no caller can send half
 * of it.
 */

import type { ConsolePeer, ConsolePeers, PeerInspection, PeersApply, TrustChange } from '@cohort-agent/schemas';

import type { ApprovedPeer, PeerEvidence, Role, TrustGeneration } from '@/lib/operator';

/* --------------------------------------------------------------- what is in force */

/**
 * Every peer of the trust in force, newest approval first on the page's own
 * terms: the order the signed section lists them, which is the order the officer
 * put them in.
 */
export function approvedPeersOf(page: ConsolePeers, moment: (at: string) => string): ApprovedPeer[] {
  return page.peers.map((peer) => approvedPeerOf(peer, moment));
}

function approvedPeerOf(peer: ConsolePeer, moment: (at: string) => string): ApprovedPeer {
  return {
    name: peer.displayName,
    organization: peer.organization,
    hostname: peer.hostname,
    cloud: peer.cloud,
    cloudBuild: peer.cloudBuild,
    versions: [...peer.approvedDigests],
    source: peer.source,
    ...(peer.approvedBy === undefined ? {} : { approvedBy: peer.approvedBy }),
    ...(peer.approvedAt === undefined ? {} : { approvedWhen: moment(peer.approvedAt) }),
    ...(peer.receiptSpanId === undefined ? {} : { receiptSpanId: peer.receiptSpanId }),
    open: peer.open,
    ...(peer.observedDigest === undefined ? {} : { observedDigest: peer.observedDigest }),
  };
}

/* ------------------------------------------------------------------ an inspection */

/**
 * What the node reported about a host, as the evidence card reads it.
 *
 * The one derivation here is {@link rootOf}, and it is the one the first build
 * got wrong.
 */
export function evidenceOf(inspection: PeerInspection): PeerEvidence {
  const details: PeerEvidence['details'] = {};
  for (const check of inspection.checks) {
    if (check.detail !== undefined) details[check.id] = check.detail;
  }
  return {
    hostname: inspection.hostname,
    ...(inspection.cloud === undefined ? {} : { cloud: inspection.cloud }),
    ...(inspection.cloudBuild === undefined ? {} : { cloudBuild: inspection.cloudBuild }),
    approved: inspection.approved,
    approvedDigests: [...inspection.approvedDigests],
    checks: inspection.checks.map((check) => check.outcome),
    details,
    ...(inspection.observedDigest === undefined ? {} : { observedDigest: inspection.observedDigest }),
    ...(inspection.listingVersion === undefined ? {} : { listingVersion: inspection.listingVersion }),
    ...(inspection.tlsFingerprint === undefined ? {} : { tlsFingerprint: inspection.tlsFingerprint }),
    root: rootOf(inspection),
    ...(inspection.rootName === undefined ? {} : { rootName: inspection.rootName }),
    ...(inspection.rootFingerprint === undefined ? {} : { rootFingerprint: inspection.rootFingerprint }),
    ...(inspection.hardwareBound === undefined ? {} : { hardwareBound: inspection.hardwareBound }),
    ...(inspection.bundleIssuedAt === undefined ? {} : { bundleIssuedAt: inspection.bundleIssuedAt }),
    keys: keysOf(inspection.identity),
    ...spiffeOf(inspection.identity),
    ...(inspection.refusal === undefined ? {} : { refusal: inspection.refusal }),
  };
}

/**
 * What this inspection established about the root — three answers, not two.
 *
 * The node names a root only for evidence that verified, so `rootFingerprint`
 * is "we pinned this one". Its absence is **two** different facts: the node
 * having said there is no root for this cloud, and the verification having
 * stopped before it got there — a bundle that was stale, a host that did not
 * answer, a signer that is not hardware-bound.
 *
 * A boolean collapsed them, and the screen then drew *chains to a root we have
 * not pinned* and told an officer to import one, for a cloud whose root is
 * already pinned and a host whose evidence was simply a day old (CTO review of
 * SUP-1419). The node's own reason is what tells the two apart, so it is what is
 * read.
 */
function rootOf(inspection: PeerInspection): PeerEvidence['root'] {
  if (inspection.rootFingerprint !== undefined) return 'pinned';
  const chain = inspection.checks.find((check) => check.id === 'chain');
  const missing: readonly string[] = ['pack.no-root-for-cloud', 'pack.peer-not-in-pack', 'evidence.untrusted-root'];
  return chain?.outcome === 'fail' && missing.includes(chain.reason ?? '') ? 'missing' : 'unknown';
}

/**
 * The keys the host published, in the order the card reads them out.
 *
 * The document is a loose object on the way in — it is the **host's** document and
 * this node parses it for its own purposes elsewhere — so every field is read
 * defensively here and a shape this console does not recognise yields no keys
 * rather than a key it made up. A host serving a document with no keys in it is a
 * host whose `identity` step failed, and the refusal beside the card says so.
 */
function keysOf(identity: Record<string, unknown> | undefined): PeerEvidence['keys'] {
  const keys = asRecord(asRecord(identity)?.keys);
  if (keys === undefined) return [];
  const named: { use: 'identity' | 'receipt' | 'signing' | 'retired'; kid: string }[] = [];
  for (const use of ['identity', 'receipt', 'signing'] as const) {
    const kid = asRecord(keys[use])?.kid;
    if (typeof kid === 'string') named.push({ use, kid });
  }
  const retired = keys.retiredSigning;
  if (Array.isArray(retired)) {
    for (const entry of retired) {
      const kid = asRecord(entry)?.kid;
      if (typeof kid === 'string') named.push({ use: 'retired', kid });
    }
  }
  return named;
}

function spiffeOf(identity: Record<string, unknown> | undefined): { spiffeId?: string } {
  const id = asRecord(identity)?.spiffeId;
  return typeof id === 'string' ? { spiffeId: id } : {};
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

/* ------------------------------------------------------------- the change history */

/**
 * Every generation of the trust chain, newest first, as the node serves them.
 *
 * `moved` is this screen's own line for what a generation changed — the column
 * ADR-010 §2.6 makes the point of a history table — and the words come in rather
 * than being imported, so the one copy of the English stays in
 * `src/copy/operator.ts` and this file stays free of it.
 */
export function trustGenerationsOf(
  history: readonly TrustChange[],
  inForce: number,
  words: {
    /** The line for one change: `added`, `approved … for …`, `revoked …`, `pinned …`. */
    moved: (entry: TrustChange) => string;
    /** A node timestamp as this product writes one (`formatMoment`). */
    moment: (at: string) => string;
  },
): TrustGeneration[] {
  return history.map((entry) => ({
    generation: entry.generation,
    hash: entry.trustHash,
    ...(entry.previousHash === undefined ? {} : { previousHash: entry.previousHash }),
    ...who(entry),
    ...(entry.actor?.role === undefined ? {} : { role: entry.actor.role as Role }),
    when: words.moment(entry.at),
    moved: words.moved(entry),
    ...(entry.reason === undefined ? {} : { reason: entry.reason }),
    ...(entry.receiptSpanId === undefined ? {} : { receiptSpanId: entry.receiptSpanId }),
    /* Generation 0 and a rebuilt anchor are the two rows no console request
       produced, and both are recognised the same way: the record carries no
       actor, because there was nobody to carry (ADR-010 §3.4, §3.6). */
    ...(entry.actor === undefined ? { anchored: true } : {}),
    ...(entry.generation === inForce ? { current: true } : {}),
  }));
}

/**
 * Who applied a generation: the private store's display name, or the twelve
 * characters of the subject hash the published record actually carries.
 *
 * A deployment that has lost the private store — a restore, a state volume from
 * another organization — has the published half and no name, and the hash is what
 * the receipt carries (§2.3). Nothing at all on an anchored generation, where
 * there is nobody to name.
 */
function who(entry: TrustChange): { who?: string } {
  if (entry.appliedBy !== undefined) return { who: entry.appliedBy };
  const subject = entry.actor?.subjectHash;
  if (subject === undefined) return {};
  const value = subject.startsWith('sha256/') ? subject.slice('sha256/'.length) : subject;
  return { who: value.slice(0, 12) };
}

/* ----------------------------------------------------------------- what is applied */

/**
 * Adding a peer: the `add` and the `approve` for the same host, in one request.
 *
 * One apply, one generation, one receipt, and a peer that is either askable or
 * absent. Sending the `add` alone would leave a peer with no approved version,
 * whose first handshake is the verifier's `pack.no-approved-digests` — an ERROR
 * about a misconfigured deployment rather than a decision about the peer
 * (ADR-001 item 5, ADR-010 §4a item 4).
 */
export function addAndApprove(args: {
  hostname: string;
  organization: string;
  displayName: string;
  cloud: string;
  cloudBuild: string;
  listingVersion: string;
  digest: string;
  baseGeneration: number;
  reason: string;
}): PeersApply {
  const { hostname, organization, displayName, cloud, cloudBuild, listingVersion, digest } = args;
  return {
    baseGeneration: args.baseGeneration,
    add: { hostname, organization, displayName, cloud, cloudBuild },
    approve: { hostname, cloudBuild, listingVersion, digest: digest.toLowerCase() },
    reason: args.reason,
  };
}

/** Approving a version of a host the trust in force already names. */
export function approveVersion(args: {
  hostname: string;
  cloudBuild: string;
  listingVersion: string;
  digest: string;
  baseGeneration: number;
  reason: string;
}): PeersApply {
  return {
    baseGeneration: args.baseGeneration,
    approve: {
      hostname: args.hostname,
      cloudBuild: args.cloudBuild,
      listingVersion: args.listingVersion,
      digest: args.digest.toLowerCase(),
    },
    reason: args.reason,
  };
}

/**
 * Withdrawing one version of one peer.
 *
 * Always a digest and never the whole peer, because that is what the screen
 * offers: the revoke control stands beside a version in the table, so the
 * confirmation names the version it is about. Withdrawing every version of a peer
 * is revoking each of them, which is what an officer reading the table is
 * actually doing.
 */
export function revokeVersion(args: {
  hostname: string;
  digest: string;
  baseGeneration: number;
  reason: string;
}): PeersApply {
  return {
    baseGeneration: args.baseGeneration,
    revoke: { hostname: args.hostname, digest: args.digest.toLowerCase() },
    reason: args.reason,
  };
}
