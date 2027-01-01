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
   * Every root this organization's officer pinned at **any** generation the
   * bundle's chains vouch for (SUP-1458).
   *
   * A session that spans a re-signing of the pack carries evidence fetched under
   * each lifetime, and each chains to the roots pinned then. `roots` above is the
   * list in force at the end, and holding the whole bundle to it would report a
   * root an officer really pinned as pinned by nobody — and then the evidence of
   * that lifetime as chaining to an untrusted root. Equal to `roots` on a bundle
   * that publishes no history, which is every recording made before this version,
   * and equal to it on a re-signing that left the roots where they were, which is
   * every ordinary one: the cloud PKI is not what a rollout moves.
   */
  rootsEver: readonly PinnedRoot[];
  /**
   * Every peer this organization listed at **any** generation the bundle's chains
   * vouch for (SUP-1458).
   *
   * `peers` above is the list of the generation in force at the end of the
   * session, and a session that spans a re-signing of the pack admitted peers
   * under the list in force *then*. Equal to `peers` on a bundle that carries no
   * published history, which is every recording made before this version.
   */
  peersEver: readonly PackPeer[];
  /**
   * Every generation of every chain this deployment ran under, oldest first
   * (SUP-1458).
   *
   * Each entry is the instant the node's own signed record says the generation
   * came into force, and the store built from its section where the bundle has
   * one. {@link trustInForceAt} is how a step resolves "the list in force when
   * this happened", which is the rule SUP-1452 established — a session is judged
   * against the generation that was in force when it ran, and a session whose
   * receipts span a re-signing ran under more than one.
   *
   * Absent on a bundle whose chain document carries no published sections.
   */
  generations?: readonly TrustGenerationFacts[];
  /**
   * The chain in force is not the one the bundle's officer-signed section anchors
   * (SUP-1458).
   *
   * A re-signed pack is a deliberate reset and wins (ADR-010 §3.4): the node
   * archives the old chain and builds a new generation 0 from the new pack. A
   * session store re-opened at every start keeps the officer section of the
   * lifetime it was **opened** in — the bundle is append-only — so its
   * `approved-digests.json` is the earlier pack's while its chain is the later
   * one's. Both are true about their own moment, and this is what says so.
   */
  reanchored?: { supersededAt: string; officer: { kid: string; jwk: JWK } };
  /**
   * The officer key every chain this bundle publishes is anchored at, the one in
   * force last (SUP-1458).
   *
   * One entry on a bundle that publishes no history, which is the officer of its
   * own section; one per chain otherwise. They are here because **each** of them
   * has to be held to the key the trust anchor publishes, and only the bundle's
   * own section was. A chain the node published, anchored at a key the node also
   * published and checked against that same key, is a node agreeing with itself —
   * and its sections reach {@link LoadedTrust.approvedEver},
   * {@link LoadedTrust.peersEver} and {@link LoadedTrust.generations}, so it is a
   * way in for approvals no officer made. Step 2 is where that is refused,
   * because naming the repository is its business and not this module's.
   */
  officers: readonly PublishedOfficer[];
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

/** The officer key one published chain is anchored at (SUP-1458). */
export interface PublishedOfficer {
  kid: string;
  jwk: JWK;
  /** The start that observed this chain being superseded. Absent on the chain in force. */
  supersededAt?: string;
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

/**
 * One generation of one chain, with the moment it came into force (SUP-1458).
 *
 * `at` is the `at` of the node's own signed record for that generation. The
 * ordering across chains is the order the node published them in — the chains a
 * re-signed pack superseded first, oldest first, then the one in force — and not
 * a sort over `at`: a node's clock is the only witness to either, and the chain
 * document's own order is a statement it signed records into. The residual is
 * stated in ADR-010 §4.4a item 12.
 */
export interface TrustGenerationFacts {
  /** Milliseconds since the epoch, from the record's `at`. */
  at: number;
  generation: number;
  trustHash: string;
  /** Absent where the section of this generation is not reachable in the bundle. */
  store?: TrustStore;
  peers: readonly PackPeer[];
  approvedDigests: readonly ApprovedDigest[];
}

/**
 * Every generation in force at any instant of a span, oldest first (SUP-1458).
 *
 * The one in force at `from`, plus every one that came into force before `to`.
 * Empty where the bundle publishes no history, or where `from` is unreadable or
 * precedes every generation — a caller then holds the section in force at the end
 * of the session, which is what every step did before this and stays correct for
 * the ordinary session that saw no re-signing.
 *
 * A span and not an instant, because the two ends of the comparison are two
 * clocks. What a step holds about an exchange is the **peer's** evidence and its
 * `issuedAt`, minted by the node being checked; what a generation carries is the
 * `at` of a record the **admitting** organization signed. Neither converts to the
 * other, and a point resolved across them would silently pick one side of a
 * boundary it cannot actually see. So the caller names the span the evidence could
 * have been presented in and asks which generations that span covers.
 */
export function trustInForceAcross(
  trust: LoadedTrust,
  from: number | undefined,
  to: number,
): readonly TrustGenerationFacts[] {
  const generations = trust.generations;
  if (generations === undefined || from === undefined || Number.isNaN(from)) return [];
  let before: TrustGenerationFacts | undefined;
  const after: TrustGenerationFacts[] = [];
  for (const entry of generations) {
    if (entry.at <= from) before = entry;
    else if (entry.at <= to) after.push(entry);
  }
  return before === undefined ? after : [before, ...after];
}

/**
 * The generation that was in force at an instant — {@link trustInForceAcross}
 * over a span of none.
 */
export function trustInForceAt(trust: LoadedTrust, at: number | undefined): TrustGenerationFacts | undefined {
  return at === undefined ? undefined : trustInForceAcross(trust, at, at)[0];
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
    officers: [{ kid: raw.officer.kid, jwk: raw.officer.jwk }],
    store,
    roots: raw.trust.roots,
    rootsEver: raw.trust.roots,
    peers: raw.trust.peers,
    peersEver: raw.trust.peers,
    approvedDigests: raw.trust.approvedDigests,
    approvedEver: raw.trust.approvedDigests,
    /* `PackTrust` declares only what `@cohort-agent/peer-attestation` reads, and
       `boundary` is the node's own half of the same signed object — parsed there by
       `packages/schemas`. Read defensively here, because this one comes out of a
       bundle. */
    ...boundaryFactsOf(raw.trust),
    modelEndpoint: raw.trust.modelEndpoint ?? null,
  };

  /* What the chains say was in force, before anything is read about what the
     bundle archives: the gap between the two is the whole of SUP-1452, and it is
     only visible from a document that outlives the section it vouches for. */
  const chains = await loadTrustChains(bundle, organization, raw, store);
  if (chains !== undefined && !chains.ok) return { ok: false, organization, reason: chains.reason };

  /* A document that publishes the sections of every generation of every chain is
     the only one that can be complete for a store spanning a re-signed pack, so
     it is what the trust in force is read from where there is one (SUP-1458). */
  if (chains?.ok === true && chains.history !== undefined) {
    /* The archived sections are still held to what they always were, and that is
       not redundant with reading the trust in force off the chains: a bundle is
       append-only evidence, so an `applied-trust-gN.json` that contradicts the
       chain it names is tampering rather than a file a reader may ignore. */
    const archived = await loadAppliedTrust(bundle, organization, raw, chains.history.epochs);
    if (archived?.ok === false) return { ok: false, organization, reason: archived.reason };
    return fromPublishedHistory(bundle, organization, raw, officerSigned, chains.history);
  }

  const applied = await loadAppliedTrust(bundle, organization, raw);
  const gap = missingGeneration(bundle, organization, chains?.ok === true ? chains.newest : undefined);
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
      rootsEver: applied.trust.roots,
      peers: applied.trust.peers,
      peersEver: applied.trust.peers,
      approvedDigests: applied.trust.approvedDigests,
      approvedEver: mergeApprovals([raw.trust.approvedDigests, ...applied.approvedByGeneration]),
      modelEndpoint: applied.trust.modelEndpoint ?? officerSigned.modelEndpoint,
      applied: applied.facts,
      ...(gap === undefined ? {} : { incomplete: gap }),
    },
  };
}

/**
 * The trust in force, read from a chain document that publishes its own sections
 * (SUP-1458).
 *
 * The generation in force is the newest record of the chain in force, and its
 * section is resolved **by hash** — from the sections the chains publish inline,
 * from the `applied-trust-gN.json` files of the bundle where one hashes to the
 * right value, or from the officer-signed section itself. By hash and never by
 * the generation number, which is what the defect turned on: a re-signed pack
 * starts a new chain at generation 0, so `applied-trust-g1.json` of two lifetimes
 * is one name over two documents, and a store that outlives the re-signing keeps
 * the first and drops the second.
 *
 * A generation whose section is not reachable is a gap reported as such
 * (`incomplete`), never a forgery verdict and never a pass — SUP-1452's rule,
 * unchanged.
 */
function fromPublishedHistory(
  bundle: Bundle,
  organization: string,
  pack: OrganizationPackTrustSection,
  officerSigned: LoadedTrust,
  history: PublishedHistory,
): TrustLoad {
  const { epochs, matched, sections, generations } = history;
  const live = epochs[epochs.length - 1] as LoadedEpoch;
  const newest = live.records[live.records.length - 1] as SignedTrustRecord;
  const inForce = sections.get(newest.record.trustHash);

  const reanchored =
    live === matched ? {} : { reanchored: { supersededAt: matched.supersededAt ?? '', officer: live.officer } };

  const base: LoadedTrust = {
    ...officerSigned,
    ...reanchored,
    generations,
    officers: epochs.map((epoch) => ({
      kid: epoch.officer.kid,
      jwk: epoch.officer.jwk,
      ...(epoch.supersededAt === undefined ? {} : { supersededAt: epoch.supersededAt }),
    })),
    rootsEver: mergeRoots([pack.trust.roots, ...[...sections.values()].map((entry) => entry.trust.roots)]),
    peersEver: mergePeers([pack.trust.peers, ...[...sections.values()].map((entry) => entry.trust.peers)]),
    approvedEver: mergeApprovals([
      pack.trust.approvedDigests,
      ...[...sections.values()].map((entry) => entry.trust.approvedDigests),
    ]),
  };

  if (inForce === undefined) {
    return {
      ok: true,
      trust: {
        ...base,
        incomplete: {
          generation: newest.record.generation,
          key: BUNDLE.appliedTrust(organization, newest.record.generation),
        },
      },
    };
  }

  return {
    ok: true,
    trust: {
      ...base,
      store: inForce.store,
      roots: inForce.trust.roots,
      peers: inForce.trust.peers,
      approvedDigests: inForce.trust.approvedDigests,
      modelEndpoint: inForce.trust.modelEndpoint ?? officerSigned.modelEndpoint,
      ...(newest.record.generation === 0
        ? {}
        : {
            applied: {
              generation: newest.record.generation,
              trustHash: newest.record.trustHash,
              signerKid: inForce.signerKid,
              ...(newest.record.actor?.issuer === undefined ? {} : { issuer: newest.record.actor.issuer }),
              ...(newest.record.actor?.idpEvidenceDigest === undefined
                ? {}
                : { idpEvidenceDigest: newest.record.actor.idpEvidenceDigest }),
            },
          }),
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
  /** The officer whose key signed generation 0 of the chain in force (SUP-1458). */
  officer?: { kid?: string; jwk?: JWK };
  /** Every generation of the chain in force, generation 0 first (SUP-1458). */
  sections?: PublishedSection[];
  /** The chains a re-signed pack superseded, oldest first (SUP-1458). */
  superseded?: {
    officer?: { kid?: string; jwk?: JWK };
    records?: SignedTrustRecord[];
    sections?: PublishedSection[];
    supersededAt?: string;
  }[];
}

/** One generation's section, as a chain document publishes it (SUP-1458). */
interface PublishedSection {
  generation?: number;
  trust?: PackTrust;
  trustHash?: string;
  signature?: string;
  signerKid?: string;
}

/** One chain the bundle's node ran under, once its links and signatures have held. */
interface LoadedEpoch {
  /** The hash of the officer-signed section this chain is anchored at. */
  anchorHash: string;
  /** The officer whose key signed that section: the chain's own, or the bundle's where the kid matches. */
  officer: { kid: string; jwk: JWK };
  records: readonly SignedTrustRecord[];
  sections: readonly PublishedSection[];
  /** Absent on the chain in force. */
  supersededAt?: string;
}

/** One generation's section, resolved by its hash out of everything the bundle holds. */
interface ResolvedSection {
  trust: PackTrust;
  signerKid: string;
  store: TrustStore;
}

interface PublishedHistory {
  epochs: readonly LoadedEpoch[];
  /** The chain the bundle's own officer-signed section anchors. */
  matched: LoadedEpoch;
  sections: ReadonlyMap<string, ResolvedSection>;
  generations: readonly TrustGenerationFacts[];
}

type ChainLoad = { ok: true; newest: number; history?: PublishedHistory } | { ok: false; reason: string };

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
async function loadTrustChains(
  bundle: Bundle,
  organization: string,
  pack: OrganizationPackTrustSection,
  officerStore: TrustStore,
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
  const keys = signingKeysOf(identity);
  const packAnchor = await sha256OfText(jcs(pack.trust as never));
  const newest = (records.at(-1) as SignedTrustRecord).record.generation;

  /* A document that publishes none of its sections is a document written before
     SUP-1458, and it says one thing: the chain in force, anchored at the section
     this bundle's officer signed. Held to exactly the bar it always was — the
     reading every recording made before this version gets. */
  if (!Array.isArray(document.sections) || document.sections.length === 0) {
    const broken = await walkTrustChain({
      key,
      organization,
      records,
      officerKid: pack.officer.kid,
      anchorHash: packAnchor,
      anchorOf: `the officer-signed section of ${organization}`,
      keys,
    });
    return broken === undefined ? { ok: true, newest } : { ok: false, reason: broken };
  }

  const raw = [
    ...(Array.isArray(document.superseded) ? document.superseded : []),
    { officer: document.officer, records, sections: document.sections },
  ];
  const epochs: LoadedEpoch[] = [];
  for (const [index, entry] of raw.entries()) {
    const label = index === raw.length - 1 ? key : `${key}: the chain superseded at ${String(entry.supersededAt)}`;
    const epochRecords = entry.records;
    if (!Array.isArray(epochRecords) || epochRecords.length === 0) {
      return { ok: false, reason: `${label} carries no chain of applied trust records` };
    }
    const anchor = (entry.sections ?? []).find((section) => section.generation === 0);
    if (anchor?.trustHash === undefined) {
      return {
        ok: false,
        reason: `${label} publishes no section for its generation 0, so nothing says what it is anchored at`,
      };
    }
    /* The officer the chain names, or — for a chain archived before the key was
       kept beside it — the bundle's own officer where the anchor record names that
       very key. Nothing is guessed: a chain whose officer neither names nor
       matches is a chain with no anchor, which is refused below. */
    const named = entry.officer;
    const officer =
      named?.kid !== undefined && named.jwk !== undefined
        ? { kid: named.kid, jwk: named.jwk }
        : (epochRecords[0] as SignedTrustRecord).record.signerKid === pack.officer.kid
          ? pack.officer
          : undefined;
    if (officer === undefined) {
      return {
        ok: false,
        reason: `${label} is anchored at a section signed by ${(epochRecords[0] as SignedTrustRecord).record.signerKid} and neither the chain nor ${BUNDLE.approvedDigests(organization)} publishes that key`,
      };
    }
    const broken = await walkTrustChain({
      key: label,
      organization,
      records: epochRecords,
      officerKid: officer.kid,
      anchorHash: anchor.trustHash,
      anchorOf:
        anchor.trustHash === packAnchor
          ? `the officer-signed section of ${organization}`
          : `the section this chain publishes for its own generation 0`,
      keys,
    });
    if (broken !== undefined) return { ok: false, reason: broken };

    const unsound = await checkPublishedSections({
      key: label,
      records: epochRecords,
      sections: entry.sections ?? [],
      officer,
      keys,
    });
    if (unsound !== undefined) return { ok: false, reason: unsound };

    epochs.push({
      anchorHash: anchor.trustHash,
      officer,
      records: epochRecords,
      sections: entry.sections ?? [],
      ...(entry.supersededAt === undefined ? {} : { supersededAt: entry.supersededAt }),
    });
  }

  /* One of the chains has to be the one this bundle's own officer-signed section
     anchors. Without it the history is a list a node wrote about itself with
     nothing the trust anchor pins at either end — the same thing `walkTrustChain`
     refuses a single chain for. */
  const matched = epochs.find((epoch) => epoch.anchorHash === packAnchor);
  if (matched === undefined) {
    return {
      ok: false,
      reason: `${key} publishes ${epochs.length} chain(s) and none of them is anchored at ${packAnchor}, the officer-signed section of ${organization}`,
    };
  }

  const sections = await resolveSections(bundle, organization, pack, epochs, packAnchor, officerStore);
  return { ok: true, newest, history: { epochs, matched, sections, generations: generationsOf(epochs, sections) } };
}

/**
 * Every generation's section the bundle can reach, by its `trustHash` (SUP-1458).
 *
 * Three sources, in the order a reader should trust them: the sections the chains
 * publish inline, which is the one place a store spanning a re-signed pack can be
 * complete; the `applied-trust-gN.json` files, which is where a recording made
 * before this version carries them; and the officer-signed section itself. A
 * section is taken only where it canonicalises to a `trustHash` a **verified**
 * chain records — there is no second signature to check and no second anchor to
 * walk back to, which is the argument SUP-1428 made for the same comparison.
 */
async function resolveSections(
  bundle: Bundle,
  organization: string,
  pack: OrganizationPackTrustSection,
  epochs: readonly LoadedEpoch[],
  packAnchor: string,
  /** The store `TrustStore.load` built from the pack, roots and signature included. */
  officerStore: TrustStore,
): Promise<Map<string, ResolvedSection>> {
  const recorded = new Set<string>();
  for (const epoch of epochs) for (const signed of epoch.records) recorded.add(signed.record.trustHash);

  const sections = new Map<string, ResolvedSection>();
  const take = async (trust: PackTrust, signerKid: string, officerKid: string): Promise<void> => {
    const hash = await sha256OfText(jcs(trust as never));
    if (!recorded.has(hash) || sections.has(hash)) return;
    if (hash === packAnchor) {
      /* The officer's own section, with the store `TrustStore.load` already built
         from it — and it goes in the map like every other, because a session that
         spans a re-signing may have been admitted under it at one end and under
         another generation at the other. Leaving it storeless read as "the
         generation in force then is not in the bundle" over the one section that
         certainly is. */
      sections.set(hash, { trust, signerKid, store: officerStore });
      return;
    }
    try {
      sections.set(hash, { trust, signerKid, store: await TrustStore.applied(trust, officerKid) });
    } catch {
      // A section `TrustStore.applied` will not load is a section no step may read;
      // the chain still records the generation, so it stays a gap rather than a pass.
    }
  };

  for (const epoch of epochs) {
    for (const section of epoch.sections) {
      if (section.trust === undefined || typeof section.trust !== 'object') continue;
      await take(section.trust, String(section.signerKid ?? ''), epoch.officer.kid);
    }
  }
  for (const generation of bundle.appliedTrustGenerations(organization)) {
    const document = bundle.json<AppliedTrustDocument>(BUNDLE.appliedTrust(organization, generation));
    const trust = document?.trust;
    if (document === null || document === undefined || trust === undefined) continue;
    await take(trust, String(document.signerKid ?? ''), pack.officer.kid);
  }
  await take(pack.trust, pack.officer.kid, pack.officer.kid);
  return sections;
}

/**
 * Every generation of every chain, in the order the node published them, with the
 * instant its own record says it came into force (SUP-1458).
 */
function generationsOf(
  epochs: readonly LoadedEpoch[],
  sections: ReadonlyMap<string, ResolvedSection>,
): TrustGenerationFacts[] {
  const facts: TrustGenerationFacts[] = [];
  for (const epoch of epochs) {
    for (const signed of epoch.records) {
      const resolved = sections.get(signed.record.trustHash);
      facts.push({
        at: Date.parse(signed.record.at),
        generation: signed.record.generation,
        trustHash: signed.record.trustHash,
        ...(resolved === undefined ? {} : { store: resolved.store }),
        peers: resolved?.trust.peers ?? [],
        approvedDigests: resolved?.trust.approvedDigests ?? [],
      });
    }
  }
  return facts;
}

/**
 * The sections a chain publishes inline, each against the record it claims to be
 * (SUP-1458).
 *
 * Both halves, because they are two claims: the hash says the section is the one
 * the verified chain records for that generation, and the signature says the key
 * the record names actually signed it — the officer's at generation 0, one the
 * node's own `identity.json` publishes after it. A published section that is
 * neither is a FAIL and not a gap: a chain that vouches for a section it does not
 * hold is a different thing from a bundle that simply left one out.
 */
async function checkPublishedSections(args: {
  key: string;
  records: readonly SignedTrustRecord[];
  sections: readonly PublishedSection[];
  officer: { kid: string; jwk: JWK };
  keys: readonly { kid: string; jwk: JWK }[];
}): Promise<string | undefined> {
  for (const section of args.sections) {
    const generation = section.generation;
    const record = args.records.find((signed) => signed.record.generation === generation);
    if (record === undefined) {
      return `${args.key} publishes a section for generation ${String(generation)}, which its chain has no record of`;
    }
    const trust = section.trust;
    if (trust === undefined || typeof trust !== 'object') {
      return `${args.key} publishes no trust section for generation ${String(generation)}`;
    }
    const hash = await sha256OfText(jcs(trust as never));
    if (hash !== record.record.trustHash || hash !== section.trustHash) {
      return `${args.key}: the section it publishes for generation ${String(generation)} canonicalises to ${hash} and its chain records ${record.record.trustHash}`;
    }
    const signature = section.signature;
    if (typeof signature !== 'string' || signature.length === 0) {
      return `${args.key} publishes no signature over the section of generation ${String(generation)}`;
    }
    const against = generation === 0 ? [args.officer] : args.keys;
    if (!(await signatureCovers(signature, jcs(trust as never), against))) {
      return `${args.key}: the signature over the section of generation ${String(generation)} does not verify with ${generation === 0 ? `officer ${args.officer.kid}` : 'any signing key the node publishes'}`;
    }
  }
  return undefined;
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
  /**
   * The chains the bundle publishes, where it publishes any (SUP-1458).
   *
   * What they change is only **which** officer-signed section this document's own
   * chain has to be anchored at: a node that re-signed its pack writes these files
   * under the chain in force, and a store that outlived the re-signing keeps the
   * first lifetime's under the colliding names. Anchoring every one of them at the
   * section the bundle carries would refuse a document that is entirely correct
   * about its own lifetime — which is the defect. Every other check here is the
   * same, because a file in an append-only bundle that contradicts the chain is
   * tampering whichever lifetime it belongs to.
   */
  epochs?: readonly LoadedEpoch[],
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

  const packAnchor = await sha256OfText(jcs(pack.trust as never));
  /* The chain whose generation 0 this document's own chain starts at, where the
     bundle publishes more than one; the pack's own section otherwise, which is
     every bundle recorded before SUP-1458. */
  const origin = (records[0] as SignedTrustRecord).record.trustHash;
  const epoch = epochs?.find((candidate) => candidate.anchorHash === origin);
  const anchorHash = epoch?.anchorHash ?? packAnchor;
  const officerKid = epoch?.officer.kid ?? pack.officer.kid;
  const officerKey = epoch?.officer ?? pack.officer;
  const identity = bundle.json<IdentityDocument>(BUNDLE.identity(organization));
  if (identity === null || identity === undefined) {
    return {
      ok: false,
      reason: `${organization} archives an applied trust generation and ${BUNDLE.identity(organization)} is not in the bundle, so nothing publishes the key its records are signed by`,
    };
  }
  const keys = signingKeysOf(identity);

  const broken = await walkTrustChain({
    key,
    organization,
    records,
    officerKid,
    anchorHash,
    anchorOf:
      anchorHash === packAnchor
        ? `the officer-signed section of ${organization}`
        : `the section ${BUNDLE.trustProvenance(organization)} publishes as the generation 0 of this chain`,
    keys,
  });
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
  const sectionKeys = generation === 0 ? [{ kid: officerKey.kid, jwk: officerKey.jwk }] : keys;
  if (!(await signatureCovers(signature, jcs(trust as never), sectionKeys))) {
    return {
      ok: false,
      reason: `${key}: the signature over its trust section does not verify with ${generation === 0 ? `officer ${officerKey.kid}` : `any signing key ${BUNDLE.identity(organization)} lists`}`,
    };
  }

  let store: TrustStore;
  try {
    store = await TrustStore.applied(trust, officerKid);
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
  /** The officer whose key this chain's generation 0 must name. */
  officerKid: string;
  anchorHash: string;
  /**
   * What `anchorHash` is, for the reader of a failure.
   *
   * "the officer-signed section of <org>" where the chain is anchored at the
   * section this bundle carries, and "the section the chain superseded at <when>
   * is anchored at" where it is one of the chains a re-signed pack replaced — the
   * two are different claims and a reader told only a hash cannot tell them apart.
   */
  anchorOf: string;
  keys: readonly { kid: string; jwk: JWK }[];
}): Promise<string | undefined> {
  const { key, organization, records, officerKid, anchorHash, anchorOf, keys } = args;

  const origin = records[0] as SignedTrustRecord;
  if (origin.record.generation !== 0 || origin.record.trustHash !== anchorHash) {
    return `${key} starts at generation ${origin.record.generation} over ${origin.record.trustHash}, and ${anchorOf} is ${anchorHash}`;
  }
  if (origin.record.signerKid !== officerKid) {
    return `${key} anchors its chain at a section signed by ${origin.record.signerKid} and ${organization} publishes officer ${officerKid}`;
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

/** Every root of several sections, once each per fingerprint. */
function mergeRoots(lists: readonly (readonly PinnedRoot[])[]): PinnedRoot[] {
  const merged = new Map<string, PinnedRoot>();
  for (const list of lists) for (const root of list) merged.set(root.fingerprint, root);
  return [...merged.values()];
}

/** Every peer of several sections, once each per hostname, newest section winning. */
function mergePeers(lists: readonly (readonly PackPeer[])[]): PackPeer[] {
  const merged = new Map<string, PackPeer>();
  for (const list of lists) for (const peer of list) merged.set(peer.hostname, peer);
  return [...merged.values()];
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

/**
 * Every organization in the bundle whose pack lists `hostname` as an approved
 * peer, at any generation it ran under.
 *
 * Any generation, not only the one in force at the end of the session: a session
 * that spans a re-signed pack admitted peers under the list in force *then*, and
 * holding it to the list in force *now* would report a correct admission as an
 * unlisted host (SUP-1458). Which list a given exchange is judged against is
 * {@link trustInForceAt}, at the instant the exchange happened; this is only who
 * has anything to say about the host at all. Equal to the section in force on a
 * bundle that publishes no history.
 */
export function admittedBy(trusts: readonly LoadedTrust[], hostname: string): LoadedTrust[] {
  return trusts.filter((trust) => trust.peersEver.some((peer) => peer.hostname === hostname));
}

export { TrustStore };
