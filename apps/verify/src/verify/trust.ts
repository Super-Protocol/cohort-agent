import {
  type ApprovedDigest,
  type IdentityDocument,
  jcs,
  type ModelEndpointTrust,
  type OrganizationPackTrustSection,
  type PackPeer,
  type PackTrust,
  type PinnedRoot,
  sha256OfText,
  TrustStore,
} from '@cohort-agent/peer-attestation';
import type { SignedTrustRecord } from '@cohort-agent/schemas';
import { compactVerify, importJWK, type JWK } from 'jose';
import { BUNDLE, Bundle, messageOf } from './bundle.js';

/**
 * What one organization's officer signed, as it travels in `trust/<org>.approved-digests.json`.
 *
 * The file is the pack's whole trust section rather than the bare digest list: the officer's
 * signature covers the section, and the roots, the approved digests and the officer key all have
 * to travel together or the bundle is not self-contained (ADR-006, "the officer-signed list
 * travels in `trust/`"). `TrustStore.load` is the same loader a node refuses to start without,
 * so the bundle is held to the deployment's own standard — signature, root fingerprints and
 * pin-time quote verdicts included.
 */
export interface LoadedTrust {
  organization: string;
  officer: { kid: string; jwk: JWK };
  store: TrustStore;
  roots: readonly PinnedRoot[];
  peers: readonly PackPeer[];
  approvedDigests: readonly ApprovedDigest[];
  modelEndpoint: ModelEndpointTrust | null;
  /**
   * The applied trust generation this organization ended the session verifying
   * against, where it applied one (ADR-010 §4.4).
   *
   * Absent on a deployment that applies nothing, which is every deployment whose
   * pack names no identity provider. Where it is present, `store`, `peers` and
   * `approvedDigests` above are **its** — the officer's own section is still in
   * the bundle and is what anchors it, and it is what `officer` names.
   */
  applied?: AppliedTrustFacts;
  /**
   * What the bundle had to carry about the trust in force and does not
   * (SUP-1452).
   *
   * The chain in `trust/<org>.provenance.json` names the generations this
   * deployment applied; the section of each one travels beside it. Where the
   * chain names a generation whose section is not in the bundle, `approvedDigests`
   * above is **not** the list the node took its digest decisions under — it is
   * whatever older generation, or whatever officer-signed section, is still here.
   *
   * So the load succeeds and says what is missing — the generation the chain ends
   * at, and the file its section would have been in — which step 2 reports as a
   * missing part: a bundle whose trust in force was left out is incomplete, not
   * verified against the officer's own section. Reading it any other way is how a
   * peer admitted under generation N read as `digest.not-approved` on replay, and
   * a peer generation N revoked verified clean. Step 2 writes the sentence rather
   * than this module, because the party is named on screen by display names this
   * module does not have.
   */
  incomplete?: { generation: number; key: string };
  /**
   * Every version this organization approved at **any** generation the bundle
   * publishes (SUP-1428).
   *
   * The officer-signed section's approvals plus those of each archived applied
   * generation whose section hashes to the value the verified chain records for
   * it. `approvedDigests` above is the one generation in force at the end of the
   * session, and that is the wrong list to rebuild an entity set with: a decision
   * taken before an officer revoked a version was taken against an agent derived
   * from the section in force *then*, and holding its snapshot to the section in
   * force *now* would report a correct bundle as a forged one.
   *
   * Equal to `approvedDigests` on a deployment that applies nothing.
   */
  approvedEver: readonly ApprovedDigest[];
  /**
   * The role this organization's officer gave its own deployment
   * (`trust.boundary.role`), where the published section carries one.
   *
   * Beside `peers[].role`, because the two together are what a derived agent's
   * `role` attribute comes from and `verify` rebuilds that set (SUP-1428).
   */
  boundaryRole?: string;
  /**
   * The digest this organization's own deployment attests to
   * (`trust.boundary.evidenceDigest`), where the published section carries one.
   *
   * The node derives its own agent from this rather than from its entry in
   * `approvedDigests`, because it is the version it *runs* and may deliberately
   * differ — Laboratory C of the storyboard attests a version its own pack does not
   * approve, so that the refusal can be demonstrated. `verify` rebuilds the same
   * set and therefore needs the same number (SUP-1428).
   */
  boundaryEvidenceDigest?: string;
}

/** What an applied trust generation says about itself, once its chain has held. */
export interface AppliedTrustFacts {
  generation: number;
  trustHash: string;
  signerKid: string;
  /** The issuer that authenticated the officer who applied it, from the newest record. */
  issuer?: string;
  /** The identity provider's own approved deployment digest, where the pack pins one (§6). */
  idpEvidenceDigest?: string;
}

export type TrustLoad =
  | { ok: true; trust: LoadedTrust }
  | { ok: false; organization: string; reason: string }
  | { ok: false; organization: string; reason: string; absent: true };

export async function loadTrustSections(bundle: Bundle): Promise<TrustLoad[]> {
  const loads: TrustLoad[] = [];
  for (const organization of bundle.trustOrganizations) {
    loads.push(await loadTrustSection(bundle, organization));
  }
  return loads;
}

async function loadTrustSection(bundle: Bundle, organization: string): Promise<TrustLoad> {
  const key = BUNDLE.approvedDigests(organization);
  const raw = bundle.json<OrganizationPackTrustSection>(key);
  if (raw === undefined) {
    return { ok: false, organization, reason: `${key} is not in the bundle`, absent: true };
  }
  if (raw === null) {
    return { ok: false, organization, reason: `${key} is not JSON` };
  }
  if (raw.organization !== organization) {
    return {
      ok: false,
      organization,
      reason: `${key} carries the trust section of ${String(raw.organization)}`,
    };
  }

  let store: TrustStore;
  try {
    store = await TrustStore.load(raw);
  } catch (cause) {
    return { ok: false, organization, reason: messageOf(cause) };
  }

  const officerSigned: LoadedTrust = {
    organization,
    officer: raw.officer,
    store,
    roots: raw.trust.roots,
    peers: raw.trust.peers,
    approvedDigests: raw.trust.approvedDigests,
    approvedEver: raw.trust.approvedDigests,
    /* `PackTrust` declares only what `@cohort-agent/peer-attestation` reads, and
       `boundary` is the node's own half of the same signed object — parsed there by
       `packages/schemas`. Read defensively here, because this one comes out of a
       bundle. */
    ...boundaryFactsOf(raw.trust),
    modelEndpoint: raw.trust.modelEndpoint ?? null,
  };

  /* What the chain says was in force, before anything is read about what the
     bundle archives: the gap between the two is the whole of SUP-1452, and it is
     only visible from a document that outlives the section it vouches for. */
  const chain = await loadTrustChain(bundle, organization, raw);
  if (chain !== undefined && !chain.ok) return { ok: false, organization, reason: chain.reason };

  const applied = await loadAppliedTrust(bundle, organization, raw);
  const gap = missingGeneration(bundle, organization, chain?.newest);
  if (applied === undefined) {
    return { ok: true, trust: gap === undefined ? officerSigned : { ...officerSigned, incomplete: gap } };
  }
  if (!applied.ok) return { ok: false, organization, reason: applied.reason };

  return {
    ok: true,
    trust: {
      ...officerSigned,
      store: applied.store,
      roots: applied.trust.roots,
      peers: applied.trust.peers,
      approvedDigests: applied.trust.approvedDigests,
      approvedEver: mergeApprovals([raw.trust.approvedDigests, ...applied.approvedByGeneration]),
      modelEndpoint: applied.trust.modelEndpoint ?? officerSigned.modelEndpoint,
      applied: applied.facts,
      ...(gap === undefined ? {} : { incomplete: gap }),
    },
  };
}

/**
 * The generation the chain ends at whose section the bundle does not archive
 * (SUP-1452).
 *
 * `undefined` on a bundle that carries no chain, which is every bundle of a
 * deployment that applies nothing and every bundle recorded before the chain
 * travelled in one; and `undefined` where the section of the newest generation is
 * here, which is what a node writes.
 *
 * Only the newest generation is required. A bundle may legitimately archive fewer
 * sections than the chain has links — a session that opened long after two applies
 * carries the generations this node recorded, and the older ones only narrow what
 * a replayed entity set may name (see {@link approvalsOfEveryGeneration}). The
 * newest is different: it is the list the session's digest decisions were taken
 * under, and without it there is nothing to take them against.
 */
function missingGeneration(
  bundle: Bundle,
  organization: string,
  newest: number | undefined,
): { generation: number; key: string } | undefined {
  if (newest === undefined) return undefined;
  if (bundle.appliedTrustGenerations(organization).includes(newest)) return undefined;
  return { generation: newest, key: BUNDLE.appliedTrust(organization, newest) };
}

/** The chain as `trust/<org>.provenance.json` carries it. Parsed defensively: it comes out of a bundle. */
interface TrustProvenanceDocument {
  organization?: string;
  records?: SignedTrustRecord[];
}

type ChainLoad = { ok: true; newest: number } | { ok: false; reason: string };

/**
 * The chain of applied trust records the bundle carries on its own path
 * (ADR-010 §3.3, §4.4a item 1).
 *
 * Held to exactly what an applied section's own copy of the chain is held to —
 * anchored at the section this bundle's officer signed, contiguous, every record
 * signed by a key `identity/<org>.json` publishes — because it is read for the
 * same purpose and a number out of an unchecked file is not a fact. What it adds
 * is that it survives the section it vouches for: this is the document that says
 * generation N was in force when the section of generation N is not in the bundle.
 *
 * `undefined` where the bundle carries none. A deployment whose pack names no
 * identity provider applies nothing and writes no chain, and so did every node
 * before this file travelled in a session bundle — in both cases the officer's
 * own section is the whole of what the bundle claims, and claiming a gap there
 * would call every recording made before this version incomplete.
 */
async function loadTrustChain(
  bundle: Bundle,
  organization: string,
  pack: OrganizationPackTrustSection,
): Promise<ChainLoad | undefined> {
  const key = BUNDLE.trustProvenance(organization);
  const document = bundle.json<TrustProvenanceDocument>(key);
  if (document === undefined) return undefined;
  if (document === null) return { ok: false, reason: `${key} is not JSON` };
  if (document.organization !== organization) {
    return { ok: false, reason: `${key} carries the applied trust chain of ${String(document.organization)}` };
  }
  const records = document.records;
  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, reason: `${key} carries no chain of applied trust records` };
  }

  const identity = bundle.json<IdentityDocument>(BUNDLE.identity(organization));
  if (identity === null || identity === undefined) {
    return {
      ok: false,
      reason: `${organization} archives an applied trust chain and ${BUNDLE.identity(organization)} is not in the bundle, so nothing publishes the key its records are signed by`,
    };
  }

  const broken = await walkTrustChain({
    key,
    organization,
    records,
    pack,
    anchorHash: await sha256OfText(jcs(pack.trust as never)),
    keys: signingKeysOf(identity),
  });
  if (broken !== undefined) return { ok: false, reason: broken };

  return { ok: true, newest: (records.at(-1) as SignedTrustRecord).record.generation };
}

/** The document, as the node archives it. Parsed defensively: it comes out of a bundle. */
interface AppliedTrustDocument {
  organization?: string;
  generation?: number;
  trust?: PackTrust;
  trustHash?: string;
  signature?: string;
  signerKid?: string;
  records?: SignedTrustRecord[];
}

type AppliedLoad =
  | {
      ok: true;
      trust: PackTrust;
      store: TrustStore;
      facts: AppliedTrustFacts;
      /** The approvals of each archived generation the chain vouches for (SUP-1428). */
      approvedByGeneration: readonly (readonly ApprovedDigest[])[];
    }
  | { ok: false; reason: string };

/**
 * The applied trust generation, held to an unbroken chain back to the section
 * the officer signed (ADR-010 §4.4, the rule of step 5a applied to trust).
 *
 * The same argument as an applied policy set, about the other signed document.
 * ADR-001 item 4 says roots and approved digests have no runtime way in, and a
 * section signed by the node's own key would be exactly that way in — unless an
 * unbroken chain of records runs back to a section the **officer** signed, each
 * record signed by a key the deployment publishes in `identity.json` and each
 * naming the role, the opaque subject hash and the issuer that authorized it.
 * That chain is the whole of this function, and a section without one is refused
 * rather than read.
 *
 * `undefined` where the bundle archives none, which is a deployment that applies
 * nothing and whose officer-signed section is the whole of its trust.
 */
async function loadAppliedTrust(
  bundle: Bundle,
  organization: string,
  pack: OrganizationPackTrustSection,
): Promise<AppliedLoad | undefined> {
  const generations = bundle.appliedTrustGenerations(organization);
  const generation = generations.at(-1);
  if (generation === undefined) return undefined;

  const key = BUNDLE.appliedTrust(organization, generation);
  const document = bundle.json<AppliedTrustDocument>(key);
  if (document === null || document === undefined) return { ok: false, reason: `${key} is not JSON` };
  if (document.organization !== organization) {
    return { ok: false, reason: `${key} carries the applied trust of ${String(document.organization)}` };
  }
  if (document.generation !== generation) {
    return {
      ok: false,
      reason: `${key} is filed as generation ${generation} and records ${String(document.generation)}`,
    };
  }
  const trust = document.trust;
  if (trust === undefined || typeof trust !== 'object') return { ok: false, reason: `${key} carries no trust section` };
  if (trust.organization !== organization) {
    // The envelope and the section it carries are two documents, and only the
    // second is what the signature covers: a section for another organization
    // inside an envelope that names this one is the edit that check exists for.
    return { ok: false, reason: `${key} carries a trust section of ${String(trust.organization)}` };
  }

  const hash = await sha256OfText(jcs(trust as never));
  if (hash !== document.trustHash) {
    return { ok: false, reason: `${key} canonicalises to ${hash} and names ${String(document.trustHash)}` };
  }

  const records = document.records;
  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, reason: `${key} carries no chain of applied trust records` };
  }

  const anchorHash = await sha256OfText(jcs(pack.trust as never));
  const identity = bundle.json<IdentityDocument>(BUNDLE.identity(organization));
  if (identity === null || identity === undefined) {
    return {
      ok: false,
      reason: `${organization} archives an applied trust generation and ${BUNDLE.identity(organization)} is not in the bundle, so nothing publishes the key its records are signed by`,
    };
  }
  const keys = signingKeysOf(identity);

  const broken = await walkTrustChain({ key, organization, records, pack, anchorHash, keys });
  if (broken !== undefined) return { ok: false, reason: broken };

  const newest = records.at(-1) as SignedTrustRecord;
  if (newest.record.generation !== generation || newest.record.trustHash !== document.trustHash) {
    return {
      ok: false,
      reason: `${key} is generation ${generation} over ${String(document.trustHash)} and its chain ends at generation ${newest.record.generation} over ${newest.record.trustHash}`,
    };
  }

  // And the section's own signature, against the key the record names it was
  // signed with — the officer's at generation 0, a published signing key after it.
  const signature = document.signature;
  if (typeof signature !== 'string' || signature.length === 0) {
    return { ok: false, reason: `${key} carries no signature over its trust section` };
  }
  const sectionKeys = generation === 0 ? [{ kid: pack.officer.kid, jwk: pack.officer.jwk }] : keys;
  if (!(await signatureCovers(signature, jcs(trust as never), sectionKeys))) {
    return {
      ok: false,
      reason: `${key}: the signature over its trust section does not verify with ${generation === 0 ? `officer ${pack.officer.kid}` : `any signing key ${BUNDLE.identity(organization)} lists`}`,
    };
  }

  let store: TrustStore;
  try {
    store = await TrustStore.applied(trust, pack.officer.kid);
  } catch (cause) {
    return { ok: false, reason: `${key}: ${messageOf(cause)}` };
  }

  return {
    ok: true,
    trust,
    store,
    approvedByGeneration: await approvalsOfEveryGeneration(bundle, organization, records),
    facts: {
      generation,
      trustHash: document.trustHash as string,
      signerKid: String(document.signerKid ?? ''),
      ...(newest.record.actor?.issuer === undefined ? {} : { issuer: newest.record.actor.issuer }),
      ...(newest.record.actor?.idpEvidenceDigest === undefined
        ? {}
        : { idpEvidenceDigest: newest.record.actor.idpEvidenceDigest }),
    },
  };
}

/**
 * One chain of applied trust records, link by link — the reason an applied
 * section is readable at all (ADR-010 §4.4).
 *
 * Anchored at generation 0 being the section this bundle's own **officer**
 * signed, contiguous by `previousHash` over trust hashes, every record verifying
 * with a signing key `identity/<org>.json` publishes, and every generation after
 * the first naming the actor that authorized it. Without the anchor the chain
 * proves only that a node agrees with itself, which is the one thing a chain must
 * not be able to mean.
 *
 * One function, because two documents carry the same records and must be held to
 * the same bar: the applied section's own copy (`trust/<org>.applied-trust-gN.json`)
 * and the chain that outlives it (`trust/<org>.provenance.json`). `key` is the
 * file the reason names, so a reader is told which of the two did not hold.
 *
 * The reason, or `undefined` where the chain holds.
 */
async function walkTrustChain(args: {
  key: string;
  organization: string;
  records: readonly SignedTrustRecord[];
  pack: OrganizationPackTrustSection;
  anchorHash: string;
  keys: readonly { kid: string; jwk: JWK }[];
}): Promise<string | undefined> {
  const { key, organization, records, pack, anchorHash, keys } = args;

  const origin = records[0] as SignedTrustRecord;
  if (origin.record.generation !== 0 || origin.record.trustHash !== anchorHash) {
    return `${key} starts at generation ${origin.record.generation} over ${origin.record.trustHash}, and the officer-signed section of ${organization} is ${anchorHash}`;
  }
  if (origin.record.signerKid !== pack.officer.kid) {
    return `${key} anchors its chain at a section signed by ${origin.record.signerKid} and ${organization} publishes officer ${pack.officer.kid}`;
  }

  let previousHash: string | undefined;
  for (const [index, signed] of records.entries()) {
    const { record } = signed;
    if (record.generation !== index) {
      return `${key} holds trust generation ${record.generation} where generation ${index} should be`;
    }
    if (record.previousHash !== previousHash) {
      return `${key}: trust generation ${record.generation} follows ${String(record.previousHash)} and generation ${index - 1} means ${String(previousHash)}`;
    }
    if (!(await recordVerifies(signed, keys))) {
      return `${key}: the record of trust generation ${record.generation} does not verify with any signing key ${BUNDLE.identity(organization)} lists`;
    }
    if (record.generation > 0 && record.actor === undefined) {
      return `${key}: the record of trust generation ${record.generation} names no actor, so nothing says who authorized it`;
    }
    previousHash = record.trustHash;
  }
  return undefined;
}

/**
 * The approvals of every applied trust generation this bundle archives, held to
 * the chain the newest generation carries (SUP-1428).
 *
 * A node archives the document of each generation it applies during a session, so
 * a bundle can hold several — and a decision taken under the second of three was
 * taken against the agents the second approved. Each archived section is
 * authentic iff it canonicalises to the `trustHash` the verified chain records
 * for its generation, which is a hash comparison against a chain whose signatures
 * this function's caller has already checked; there is no second signature to
 * verify and no second anchor to walk back to.
 *
 * A generation whose document is absent or does not match is skipped rather than
 * refused: the chain is what proves the trust, the documents are a convenience for
 * replaying an entity set, and a missing one can only narrow what a snapshot is
 * allowed to name.
 */
async function approvalsOfEveryGeneration(
  bundle: Bundle,
  organization: string,
  records: readonly SignedTrustRecord[],
): Promise<(readonly ApprovedDigest[])[]> {
  const approvals: (readonly ApprovedDigest[])[] = [];
  for (const generation of bundle.appliedTrustGenerations(organization)) {
    const document = bundle.json<AppliedTrustDocument>(BUNDLE.appliedTrust(organization, generation));
    const trust = document?.trust;
    if (document === null || document === undefined || trust === undefined) continue;
    const record = records[generation];
    if (record?.record.generation !== generation) continue;
    if ((await sha256OfText(jcs(trust as never))) !== record.record.trustHash) continue;
    if (Array.isArray(trust.approvedDigests)) approvals.push(trust.approvedDigests);
  }
  return approvals;
}

/** Every approval of several sections, once each, in a stable order. */
function mergeApprovals(lists: readonly (readonly ApprovedDigest[])[]): ApprovedDigest[] {
  const merged = new Map<string, ApprovedDigest>();
  for (const list of lists) {
    for (const approval of list) merged.set(`${approval.hostname}::${approval.digest}`, approval);
  }
  // By code unit, not `localeCompare`: the order reaches a hashed entity set.
  return [...merged.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, approval]) => approval);
}

/**
 * The two fields of `trust.boundary` that `verify` rebuilds a derived agent from.
 *
 * `PackTrust` declares only what `@cohort-agent/peer-attestation` reads, and
 * `boundary` is the node's own half of the same signed object — parsed there by
 * `packages/schemas`. Read defensively, because this one comes out of a bundle,
 * and absent rather than defaulted where it is not a string: an agent derived from
 * a guess is an agent nothing published.
 */
function boundaryFactsOf(trust: PackTrust): { boundaryRole?: string; boundaryEvidenceDigest?: string } {
  const boundary = (trust as { boundary?: { role?: unknown; evidenceDigest?: unknown } }).boundary;
  return {
    ...(typeof boundary?.role === 'string' ? { boundaryRole: boundary.role } : {}),
    ...(typeof boundary?.evidenceDigest === 'string' ? { boundaryEvidenceDigest: boundary.evidenceDigest } : {}),
  };
}

/** The signing keys a node's own document publishes: the one in force and the retired ones. */
function signingKeysOf(document: IdentityDocument): { kid: string; jwk: JWK }[] {
  return [
    ...(document.keys.signing === undefined ? [] : [document.keys.signing]),
    ...(document.keys.retiredSigning ?? []),
  ];
}

/** One record's signature, against the signing keys the node's own document publishes. */
async function recordVerifies(signed: SignedTrustRecord, keys: readonly { jwk: JWK }[]): Promise<boolean> {
  return await signatureCovers(signed.signature, jcs(signed.record as never), keys);
}

async function signatureCovers(signature: string, canonical: string, keys: readonly { jwk: JWK }[]): Promise<boolean> {
  for (const key of keys) {
    try {
      const imported = await importJWK({ ...key.jwk, kid: undefined }, 'ES256');
      const verified = await compactVerify(signature, imported as never, { algorithms: ['ES256'] });
      if (new TextDecoder().decode(verified.payload) === canonical) return true;
    } catch {
      // The next key.
    }
  }
  return false;
}

/** Every organization in the bundle whose pack lists `hostname` as an approved peer. */
export function admittedBy(trusts: readonly LoadedTrust[], hostname: string): LoadedTrust[] {
  return trusts.filter((trust) => trust.peers.some((peer) => peer.hostname === hostname));
}

/** The pack entry one organization holds for a peer host. */
export function peerEntry(trust: LoadedTrust, hostname: string): PackPeer | undefined {
  return trust.peers.find((peer) => peer.hostname === hostname);
}

export { TrustStore };
