import { X509Certificate } from '@peculiar/x509';
import type { TrustedRoot } from '@super-protocol/swarm-attestation';
import { compactVerify, type JWK } from 'jose';
import { sha256Of } from './hash.js';
import { type JsonValue, jcs } from './jcs.js';
import { importPublicKey } from './keys.js';
import type { CryptoKey } from './webcrypto.js';

/**
 * A cloud root a human pinned.
 *
 * `cohort-agent policy pin-root` verifies the TEE quote embedded in the root certificate and
 * the network-type extension before the privacy officer signs the pack; the verdict and the
 * collateral used travel with the root so `verify` can re-check it offline (ADR-001 item 4,
 * ADR-006 decision 6). No runtime path adds a root, and nothing here records one on first
 * sight: trust-on-first-use is not implemented.
 */
export interface PinnedRoot {
  cloud: string;
  name: string;
  pem: string;
  /** `sha256/<base64url>` over the root certificate DER. */
  fingerprint: string;
  quoteVerdict: {
    verified: boolean;
    kind: string;
    networkType: string;
    mrEnclave?: string;
    /** Every policy clause `pin-root` evaluated, by name, as the officer signed it off. */
    checks?: Record<string, boolean | 'not-evaluated'>;
    /**
     * `sha256/<base64url>` over the canonical form of the verifier's verdict at pin time.
     *
     * Not the collateral: `attestation-wasm` fetches Intel's collateral inside the WASM module
     * and does not hand the bytes back, so a pack cannot carry them (SUP-1268). This pins what
     * the verifier concluded, which is what the officer signed off on.
     */
    verdictHash?: string;
  };
  pinnedBy: string;
  pinnedAt: string;
}

export interface PackPeer {
  hostname: string;
  organization: string;
  /** What to call this peer on screen; approved with the rest of the pack (SUP-1249). */
  displayName: string;
  /**
   * The role this organization's officer gives that peer — `laboratory`,
   * `sponsor`, `clinic` (SUP-1428).
   *
   * Here because it is the officer's own statement about a peer and belongs under
   * their signature, beside `trust.boundary.role`, which is the same statement
   * about this deployment. It is the `role` attribute of the `Cohort::Agent` the
   * node derives for each approved version of that host, and it is what the
   * Session Room names a laboratory by before it has spoken to one (SUP-1352:
   * never a peer's word about itself).
   *
   * Optional, because a pack signed before this existed carries none and such a
   * pack still verifies: no policy dereferences `principal.role`, so its absence
   * costs a label on a screen and never a decision, and `peerRoleOf` answers
   * `undefined` for it exactly as it does for an entry that never had one.
   */
  role?: string;
  cloud: string;
  /** API build of the cloud that collects this peer's evidence; the digest depends on it. */
  cloudBuild: string;
}

export interface ApprovedDigest {
  hostname: string;
  cloudBuild: string;
  listingVersion: string;
  /** Lower-case hex. */
  digest: string;
}

export interface ModelEndpointTrust {
  hostname: string;
  cloud: string;
  cloudBuild: string;
}

/**
 * The organization's identity provider, as much of it as this package reads
 * (ADR-010 §6).
 *
 * The rest of `trust.identityProvider` — the issuer, the client, the role claim —
 * is the node's enforcement point's business and is parsed by
 * `packages/schemas`. What is here is the part that makes the provider an
 * *attested deployment* rather than a URL: the host its Deployment Evidence is
 * served on, the cloud whose pinned root that evidence is checked against, and
 * the one digest this organization's officer approved for it.
 *
 * It is not a `PackPeer` and is deliberately not indexed as one. A peer is a
 * party this node sends records to and asks for an identity document; the
 * provider is a deployment this node reads keys from and that serves no such
 * document. Putting it in `peers` would have made every path that iterates the
 * approved peers iterate the provider too.
 */
export interface IdentityProviderTrust {
  hostname: string;
  cloud: string;
  cloudBuild: string;
  /** Lower-case hex, or `sha256/<base64url>`, as `hexDigest` normalises either. */
  digest: string;
}

export interface PackTrust {
  version: '1';
  organization: string;
  roots: PinnedRoot[];
  peers: PackPeer[];
  approvedDigests: ApprovedDigest[];
  /**
   * Peers whose every approved version an officer withdrew (ADR-010 §4.4).
   *
   * Only an **applied** generation carries this; a pack never does, because a
   * pack is written rather than edited. The entry stays in `peers` with no digest
   * against it, and this is what tells the verifier that the empty list is a
   * decision about the peer and not a pack somebody forgot to fill in — the
   * difference between BLOCKED at the digest stage and an ERROR at the pre-check.
   */
  revoked?: string[];
  /** The Confidential Router. Not a peer: the hardware-bound signer requirement is waived. */
  modelEndpoint?: ModelEndpointTrust;
  /**
   * The identity provider, where the pack names one and pins its evidence.
   *
   * Only `evidence` is declared, because only `evidence` is read here: the
   * signed section carries the whole provider document and
   * `packages/schemas`'s `identityProviderSchema` is what parses it. Declaring
   * the rest would have meant two schemas for one document.
   */
  identityProvider?: { evidence?: IdentityProviderTrust };
}

export interface OrganizationPackTrustSection {
  version: '1';
  organization: string;
  officer: { kid: string; jwk: JWK };
  trust: PackTrust;
  /** Compact JWS by the officer key over the canonical form of `trust`. */
  trustSignature: string;
}

export class UnsignedPackError extends Error {
  constructor(detail: string) {
    super(`organization pack is not usable: ${detail}`);
    this.name = 'UnsignedPackError';
  }
}

export interface LoadTrustStoreOptions {
  /**
   * The officer key id this deployment was configured with. The key inside the pack records who
   * signed it; this is what makes the signature an anchor rather than a self-assertion, so a
   * deployment that sets it refuses a pack signed by anyone else.
   */
  expectedOfficerKid?: string;
}

/**
 * Roots, peers and approved digests, read from the signed organization pack and
 * replaced by an applied trust generation.
 *
 * A node refuses to start without a pack (ADR-001 item 4): every lookup here is the only way the
 * verifier learns what to trust, and {@link TrustStore.replace} is the one way it moves.
 *
 * ## Why there is a setter now
 *
 * There was none until ADR-010 §4.4, and the reason is still true: nothing on a
 * request path may widen trust. What changed is that an organization's officer
 * can now authorize a change through the console, the node signs the new trust
 * section into a generation of its sealed state, and the gate **pulls** that
 * document over loopback and replaces its store with it. So the setter exists,
 * takes a whole trust section rather than an addition, and is called by exactly
 * two callers — the node's own apply path and the gate's reader of
 * `GET /internal/trust/applied`. The document both of them hand it has been
 * verified against the signing key before it gets here, and the roots in it are
 * re-checked by `replace` itself: a replacement is held to the same bar as a load.
 */
export class TrustStore {
  readonly organization: string;
  readonly officerKid: string;
  #trust: PackTrust;
  #roots: Map<string, TrustedRoot[]>;
  #pinnedRoots: Map<string, PinnedRoot[]>;
  #peers: Map<string, PackPeer>;
  #digests: Map<string, string[]>;
  #revoked: Set<string>;
  #modelEndpoint: ModelEndpointTrust | null;
  #identityProvider: IdentityProviderTrust | null;

  private constructor(trust: PackTrust, officerKid: string) {
    this.organization = trust.organization;
    this.officerKid = officerKid;
    this.#trust = trust;
    this.#roots = new Map();
    this.#pinnedRoots = new Map();
    this.#peers = new Map();
    this.#digests = new Map();
    this.#revoked = new Set();
    this.#modelEndpoint = null;
    this.#identityProvider = null;
    this.#index(trust);
  }

  /** Build every lookup off one trust section. The only writer of the fields above. */
  #index(trust: PackTrust): void {
    this.#trust = trust;
    this.#roots = new Map();
    this.#pinnedRoots = new Map();
    for (const root of trust.roots) {
      const trusted = this.#roots.get(root.cloud) ?? [];
      trusted.push({ name: root.name, pem: root.pem });
      this.#roots.set(root.cloud, trusted);
      const pinned = this.#pinnedRoots.get(root.cloud) ?? [];
      pinned.push(root);
      this.#pinnedRoots.set(root.cloud, pinned);
    }
    this.#peers = new Map(trust.peers.map((peer) => [peer.hostname, peer]));
    this.#digests = new Map();
    for (const approved of trust.approvedDigests) {
      const key = digestKey(approved.hostname, approved.cloudBuild);
      const digests = this.#digests.get(key) ?? [];
      digests.push(approved.digest.toLowerCase());
      this.#digests.set(key, digests);
    }
    this.#revoked = new Set(trust.revoked ?? []);
    this.#modelEndpoint = trust.modelEndpoint ?? null;
    this.#identityProvider = trust.identityProvider?.evidence ?? null;
  }

  static async load(raw: unknown, options: LoadTrustStoreOptions = {}): Promise<TrustStore> {
    const pack = parsePack(raw);

    if (options.expectedOfficerKid && options.expectedOfficerKid !== pack.officer.kid) {
      throw new UnsignedPackError(
        `signed by officer ${pack.officer.kid}, but this deployment only accepts ${options.expectedOfficerKid}`,
      );
    }

    let officerKey: CryptoKey;
    try {
      officerKey = await importPublicKey(pack.officer.jwk, pack.officer.kid);
    } catch (error) {
      throw new UnsignedPackError(`officer key is unusable: ${(error as Error).message}`);
    }

    try {
      const verified = await compactVerify(pack.trustSignature, officerKey, { algorithms: ['ES256'] });
      const signed = new TextDecoder().decode(verified.payload);
      if (signed !== jcs(pack.trust as unknown as JsonValue)) {
        throw new Error('the signature does not cover the trust section it travels with');
      }
    } catch (error) {
      throw new UnsignedPackError((error as Error).message);
    }

    await assertRootFingerprints(pack.trust.roots);
    assertRootQuoteVerdicts(pack.trust.roots);

    return new TrustStore(pack.trust, pack.officer.kid);
  }

  /**
   * A store over an applied trust generation, for a reader that is not the
   * deployment that applied it (ADR-010 §4.4).
   *
   * `verify` is the caller: it finds an applied trust document in a session
   * bundle, checks its signature against a signing key `identity/<org>.json`
   * lists and walks the chain of records back to the section the pack's officer
   * signed, and then needs the same lookups a node makes. The **signature is the
   * caller's to check** — this takes a section whose provenance has already been
   * established and holds it to the root assertions, exactly as `replace` does.
   * `officerKid` is the anchor the chain was walked back to.
   */
  static async applied(trust: PackTrust, officerKid: string): Promise<TrustStore> {
    if (trust.version !== '1') {
      throw new UnsignedPackError(`unsupported applied trust version ${String(trust.version)}`);
    }
    if (typeof trust.organization !== 'string' || trust.organization.length === 0) {
      // The one field `replace` can compare against a store that already exists
      // and this cannot: there is no store yet. So it is checked for being there
      // at all — a section with no organization on it is a section a reader
      // cannot attribute, and `verify` names organizations when it reports.
      throw new UnsignedPackError('the applied trust section names no organization');
    }
    await assertRootFingerprints(trust.roots);
    assertRootQuoteVerdicts(trust.roots);
    return new TrustStore(trust, officerKid);
  }

  /**
   * Put an applied trust generation in force (ADR-010 §4.4).
   *
   * The whole section, never an addition: a store that could be handed one more
   * approved digest would be a store a bug can widen, while a store that takes a
   * document somebody signed is only ever as wide as that document. The roots are
   * re-checked here with the very assertions `load` runs, because a generation is
   * written by this node and read back off a volume outside the TEE — "we wrote
   * it" is not a reason to check it less.
   *
   * The officer kid is **not** replaced. It is the anchor of the chain every
   * applied generation descends from, and a deployment that accepted a new one
   * here would have accepted a new officer from a document the old officer's
   * signature no longer covers.
   */
  async replace(trust: PackTrust): Promise<void> {
    if (trust.version !== '1') {
      throw new UnsignedPackError(`unsupported applied trust version ${String(trust.version)}`);
    }
    if (trust.organization !== this.organization) {
      throw new UnsignedPackError(
        `applied trust names organization ${trust.organization}, and this deployment is ${this.organization}`,
      );
    }
    await assertRootFingerprints(trust.roots);
    assertRootQuoteVerdicts(trust.roots);
    this.#index(trust);
  }

  /**
   * The trust section in force, as it is signed, served and archived.
   *
   * A copy of the structure rather than the indexes above, because what the node
   * signs into a generation and the gate reads back has to be one document with
   * one canonical form — a section re-assembled from three maps would hash
   * differently for the same trust.
   */
  get trust(): PackTrust {
    return this.#trust;
  }

  /** Every approved peer, in the order the trust section lists them. */
  get peers(): readonly PackPeer[] {
    return this.#trust.peers;
  }

  /** Every approved version, in the order the trust section lists them. */
  get approvals(): readonly ApprovedDigest[] {
    return this.#trust.approvedDigests;
  }

  peer(hostname: string): PackPeer | null {
    return this.#peers.get(hostname) ?? null;
  }

  /**
   * Whether an officer withdrew every approved version of this peer.
   *
   * The verifier asks before it reads "no approved digest" as a misconfigured
   * pack: a revoked peer is a decision this organization took, and the next
   * handshake has to reach the digest stage and be BLOCKED there with the digest
   * it observed in its span (ADR-010 §4.2 — no new outcome and no new stage).
   */
  isRevoked(hostname: string): boolean {
    return this.#revoked.has(hostname);
  }

  rootsFor(cloud: string): TrustedRoot[] {
    return this.#roots.get(cloud) ?? [];
  }

  pinnedRootsFor(cloud: string): PinnedRoot[] {
    return this.#pinnedRoots.get(cloud) ?? [];
  }

  /** The digests approved for this peer on this collecting-cloud API build (ADR-007 item 6). */
  approvedDigests(hostname: string, cloudBuild: string): string[] {
    return this.#digests.get(digestKey(hostname, cloudBuild)) ?? [];
  }

  get modelEndpoint(): ModelEndpointTrust | null {
    return this.#modelEndpoint;
  }

  /**
   * The identity provider's own deployment, where this organization pinned it.
   *
   * `null` on a pack that names no provider and on one that names a provider
   * without pinning its evidence, which are different facts about the
   * deployment and the same fact here: there is no digest to hold the running
   * provider to. The node says which of the two it is (ADR-010 §6) and `verify`
   * prints `identity provider: not attested` for both.
   */
  get identityProvider(): IdentityProviderTrust | null {
    return this.#identityProvider;
  }
}

function digestKey(hostname: string, cloudBuild: string): string {
  return `${hostname}::${cloudBuild}`;
}

function parsePack(raw: unknown): OrganizationPackTrustSection {
  if (raw === null || typeof raw !== 'object') throw new UnsignedPackError('pack is not a JSON object');
  const pack = raw as Record<string, unknown>;
  if (pack.version !== '1') throw new UnsignedPackError(`unsupported pack version ${String(pack.version)}`);
  if (typeof pack.trustSignature !== 'string' || pack.trustSignature.length === 0) {
    throw new UnsignedPackError('no officer signature over the trust section');
  }
  const officer = pack.officer as Record<string, unknown> | undefined;
  if (!officer || typeof officer.kid !== 'string' || officer.jwk === null || typeof officer.jwk !== 'object') {
    throw new UnsignedPackError('no privacy officer key');
  }
  const trust = pack.trust as Record<string, unknown> | undefined;
  if (!trust || trust.version !== '1') throw new UnsignedPackError('no trust section');
  for (const field of ['roots', 'peers', 'approvedDigests'] as const) {
    if (!Array.isArray(trust[field])) throw new UnsignedPackError(`trust.${field} must be an array`);
  }
  if (typeof trust.organization !== 'string' || trust.organization.length === 0) {
    throw new UnsignedPackError('trust.organization is missing');
  }
  return pack as unknown as OrganizationPackTrustSection;
}

/**
 * `sha256/<base64url>` over a root certificate's DER, which is what a pinned root records as its
 * `fingerprint`.
 *
 * Exported because the node's root import checks the same number before it signs a generation
 * carrying the root (ADR-010 §4.4), and a second hasher over one certificate would be a second
 * answer to whether a document is about the certificate beside it. Throws what `X509Certificate`
 * throws for a PEM that is not one.
 */
export async function fingerprintOfRootPem(pem: string): Promise<string> {
  return await sha256Of(new Uint8Array(new X509Certificate(pem).rawData));
}

/** A root whose recorded fingerprint is not the fingerprint of the PEM beside it is a tampered pack. */
async function assertRootFingerprints(roots: PinnedRoot[]): Promise<void> {
  for (const root of roots) {
    let fingerprint: string;
    try {
      fingerprint = await fingerprintOfRootPem(root.pem);
    } catch (error) {
      throw new UnsignedPackError(`root ${root.name} of ${root.cloud} does not parse: ${(error as Error).message}`);
    }
    if (fingerprint !== root.fingerprint) {
      throw new UnsignedPackError(
        `root ${root.name} of ${root.cloud} records fingerprint ${root.fingerprint} but its PEM is ${fingerprint}`,
      );
    }
  }
}

/**
 * A root is in the pack because a human verified its embedded TEE quote. A root carrying a
 * failed verdict, or one from an untrusted network, is refused at load time rather than at the
 * first handshake — the node has no business starting with it.
 */
function assertRootQuoteVerdicts(roots: PinnedRoot[]): void {
  for (const root of roots) {
    if (!root.quoteVerdict?.verified) {
      throw new UnsignedPackError(`root ${root.name} of ${root.cloud} carries no verified TEE quote verdict`);
    }
    if (root.quoteVerdict.networkType !== 'trusted') {
      throw new UnsignedPackError(
        `root ${root.name} of ${root.cloud} was pinned on network type "${root.quoteVerdict.networkType}"`,
      );
    }
  }
}
