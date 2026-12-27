/**
 * Node documents for the composer's tests.
 *
 * These are **documents a node could produce**, not screen state: they are built
 * through the published schemas, so a test cannot assert anything about a board
 * composed from a document the node would never have served. Every hash and
 * digest below is made up, like everything in `src/fixtures/session.ts`, and
 * nothing here is reachable from a deployment.
 *
 * The end-to-end test that drives five real nodes is
 * `apps/dashboard/e2e/three-outcomes.spec.ts`; this is the fast half.
 */
import {
  type HandshakeView,
  type NodeSessionState,
  nodeSessionSchema,
  type PeerVerdictView,
  type PublicNodeStatus,
  publicNodeStatusSchema,
} from '@cohort-agent/schemas';

export const CLOUD_BUILD = 'api-6d36444';
export const SESSION_START = '2026-12-27T14:02:41.000Z';
const HONEST_DIGEST = '45ef61b522120f996faeeacf7f8308650dbd39b27acbce1a116da63f72868942';
const LABC_DIGEST = '9b14d7e0a3c26f58712b4c9d0e6a3f851c7d2e4b09a6f3c15d8e072b4a9c6d31';
const POLICY_HASH = `sha256/${'A'.repeat(43)}`;

export const digests = { honest: HONEST_DIGEST, labC: LABC_DIGEST };

export function host(organization: string): string {
  return `${organization}.conf-apps.superprotocol.dev`;
}

export function spiffe(organization: string, digest = HONEST_DIGEST): string {
  return `spiffe://${host(organization)}/cohort-agent/node/${digest.slice(0, 12)}`;
}

export interface StatusOptions {
  organization: string;
  displayName: string;
  role: string;
  digest?: string;
  datasetId?: string | null;
  withPolicy?: boolean;
  peerVerdicts?: PeerVerdictView[];
  handshakes?: HandshakeView[];
  approvedPeers?: { organization: string; displayName: string; hostname: string; cloudBuild: string }[];
}

export function publicStatus(options: StatusOptions): PublicNodeStatus {
  const digest = options.digest ?? HONEST_DIGEST;
  return publicNodeStatusSchema.parse({
    version: '1',
    sessionId: 's-demo',
    startedAt: SESSION_START,
    observedAt: '2026-12-27T14:04:11.000Z',
    identity: {
      organization: options.organization,
      displayName: options.displayName,
      role: options.role,
      hostname: host(options.organization),
      evidenceDigest: digest,
      cloudBuild: CLOUD_BUILD,
      spiffeId: spiffe(options.organization, digest),
      dataset:
        options.datasetId === undefined || options.datasetId === null
          ? null
          : { id: options.datasetId, synthetic: true },
    },
    ...(options.withPolicy === false
      ? {}
      : {
          policy: {
            hash: POLICY_HASH,
            version: '0.1.0',
            signerKid: 'officer-kid',
            approvedBy: `${options.organization} privacy officer (demonstration)`,
            cedarLangVersion: '4.7',
            rules: [
              {
                id: 'clinic-aggregates',
                text: 'Release aggregates and ranges when the sample is at least 10 people.',
                effect: 'permit',
              },
              { id: 'clinic-no-raw-records', text: 'Never release a raw record.', effect: 'forbid' },
            ],
          },
        }),
    approvedPeers: options.approvedPeers ?? [],
    peerVerdicts: options.peerVerdicts ?? [],
    handshakes: options.handshakes ?? [],
    crossings: [],
  });
}

export type SessionOptions = StatusOptions & Partial<Pick<NodeSessionState, 'perimeter' | 'crossings' | 'psi'>>;

export function session(options: SessionOptions): NodeSessionState {
  return nodeSessionSchema.parse({
    ...publicStatus(options),
    ...(options.crossings === undefined ? {} : { crossings: options.crossings }),
    ...(options.psi === undefined ? {} : { psi: options.psi }),
    ...(options.perimeter === undefined ? {} : { perimeter: options.perimeter }),
  });
}

export function verified(organization: string, overrides: Partial<PeerVerdictView> = {}): PeerVerdictView {
  return {
    hostname: host(organization),
    organization,
    direction: 'outbound',
    outcome: 'VERIFIED',
    tlsFingerprint: `sha256/${'B'.repeat(43)}`,
    observedDigest: HONEST_DIGEST,
    approvedDigests: [HONEST_DIGEST],
    cloudBuild: CLOUD_BUILD,
    signerHardwareBound: true,
    bundleIssuedAt: SESSION_START,
    evidenceFresh: true,
    identityHash: `sha256/${'C'.repeat(43)}`,
    channelEstablished: true,
    at: SESSION_START,
    ...overrides,
  };
}

export function blockedAtDigest(organization: string): PeerVerdictView {
  return verified(organization, {
    outcome: 'BLOCKED',
    stage: 'digest',
    reason: 'digest.not-approved',
    observedDigest: LABC_DIGEST,
    approvedDigests: [HONEST_DIGEST],
    channelEstablished: false,
  });
}

export function handshake(organization: string, overrides: Partial<HandshakeView> = {}): HandshakeView {
  return {
    peerHostname: host(organization),
    direction: 'outbound',
    outcome: 'ADMITTED',
    stage: 'boundary.admitted',
    reason: 'Permitted by clinic-aggregates.',
    exchangeHash: `sha256/${'D'.repeat(43)}`,
    spanId: '4c1a7e9300000001',
    at: SESSION_START,
    ...overrides,
  };
}
