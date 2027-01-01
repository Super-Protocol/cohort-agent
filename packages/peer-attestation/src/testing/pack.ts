import { X509Certificate } from '@peculiar/x509';
import { CompactSign } from 'jose';
import { sha256Of } from '../hash.js';
import { type JsonValue, jcsBytes } from '../jcs.js';
import { generateNodeKey, type NodeKey } from '../keys.js';
import type {
  ApprovedDigest,
  IdentityProviderTrust,
  ModelEndpointTrust,
  OrganizationPackTrustSection,
  PackPeer,
  PackTrust,
  PinnedRoot,
} from '../trust-pack.js';

export interface BuildPackOptions {
  organization?: string;
  roots: { cloud: string; name?: string; pem: string; networkType?: string; verified?: boolean }[];
  peers: PackPeer[];
  approvedDigests: ApprovedDigest[];
  modelEndpoint?: ModelEndpointTrust;
  /** The organization's identity provider and the version it approved for it (ADR-010 §6). */
  identityProvider?: { evidence?: IdentityProviderTrust };
  officer?: NodeKey;
  /** Breaks the signature the way a pack edited after signing would. */
  tamper?: (trust: PackTrust) => PackTrust;
  /** Edits the trust section before it is signed: a valid signature over bad content. */
  forge?: (trust: PackTrust) => PackTrust;
}

export interface BuiltPack {
  pack: OrganizationPackTrustSection;
  officer: NodeKey;
}

/** An organization pack as `cohort-agent policy pin-root` and the privacy officer produce one. */
export async function buildPack(options: BuildPackOptions): Promise<BuiltPack> {
  const officer = options.officer ?? (await generateNodeKey());
  const roots: PinnedRoot[] = [];
  for (const root of options.roots) {
    roots.push({
      cloud: root.cloud,
      name: root.name ?? `${root.cloud}-root`,
      pem: root.pem,
      fingerprint: await sha256Of(new Uint8Array(new X509Certificate(root.pem).rawData)),
      quoteVerdict: {
        verified: root.verified ?? true,
        kind: 'tdx',
        networkType: root.networkType ?? 'trusted',
        mrEnclave: 'a'.repeat(96),
        verdictHash: `sha256/${'c'.repeat(43)}`,
      },
      pinnedBy: 'privacy-officer@clinic.example',
      pinnedAt: new Date('2026-12-20T10:00:00Z').toISOString(),
    });
  }

  const built: PackTrust = {
    version: '1',
    organization: options.organization ?? 'clinic',
    roots,
    peers: options.peers,
    approvedDigests: options.approvedDigests,
    ...(options.modelEndpoint ? { modelEndpoint: options.modelEndpoint } : {}),
    ...(options.identityProvider ? { identityProvider: options.identityProvider } : {}),
  };

  const signedTrust = options.forge ? options.forge(built) : built;
  const trustSignature = await new CompactSign(jcsBytes(signedTrust as unknown as JsonValue))
    .setProtectedHeader({ alg: 'ES256', kid: officer.kid })
    .sign(officer.privateKey);

  return {
    pack: {
      version: '1',
      organization: signedTrust.organization,
      officer: { kid: officer.kid, jwk: officer.publicJwk },
      trust: options.tamper ? options.tamper(signedTrust) : signedTrust,
      trustSignature,
    },
    officer,
  };
}
