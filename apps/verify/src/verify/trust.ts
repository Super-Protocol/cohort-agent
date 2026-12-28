import {
  type ApprovedDigest,
  type ModelEndpointTrust,
  type OrganizationPackTrustSection,
  type PackPeer,
  type PinnedRoot,
  TrustStore,
} from '@cohort-agent/peer-attestation';
import type { JWK } from 'jose';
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

  return {
    ok: true,
    trust: {
      organization,
      officer: raw.officer,
      store,
      roots: raw.trust.roots,
      peers: raw.trust.peers,
      approvedDigests: raw.trust.approvedDigests,
      modelEndpoint: raw.trust.modelEndpoint ?? null,
    },
  };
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
