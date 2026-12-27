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

export interface PackTrust {
  version: '1';
  organization: string;
  roots: PinnedRoot[];
  peers: PackPeer[];
  approvedDigests: ApprovedDigest[];
  /** The Confidential Router. Not a peer: the hardware-bound signer requirement is waived. */
  modelEndpoint?: ModelEndpointTrust;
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
 * Roots, peers and approved digests, read once from the signed organization pack.
 *
 * A node refuses to start without one (ADR-001 item 4): every lookup here is the only way the
 * verifier learns what to trust, and there is no setter.
 */
export class TrustStore {
  readonly organization: string;
  readonly officerKid: string;
  readonly #roots: Map<string, TrustedRoot[]>;
  readonly #pinnedRoots: Map<string, PinnedRoot[]>;
  readonly #peers: Map<string, PackPeer>;
  readonly #digests: Map<string, string[]>;
  readonly #modelEndpoint: ModelEndpointTrust | null;

  private constructor(trust: PackTrust, officerKid: string) {
    this.organization = trust.organization;
    this.officerKid = officerKid;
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
    this.#modelEndpoint = trust.modelEndpoint ?? null;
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

  peer(hostname: string): PackPeer | null {
    return this.#peers.get(hostname) ?? null;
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

/** A root whose recorded fingerprint is not the fingerprint of the PEM beside it is a tampered pack. */
async function assertRootFingerprints(roots: PinnedRoot[]): Promise<void> {
  for (const root of roots) {
    let fingerprint: string;
    try {
      fingerprint = await sha256Of(new Uint8Array(new X509Certificate(root.pem).rawData));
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
