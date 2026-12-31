import {
  buildIdentityDocument,
  generateNodeKeys,
  type HandshakeBinding,
  type IdentityDocument,
  type NodeKeys,
  NonceStore,
  sha256OfJson,
  signHandshakeProof,
  TrustStore,
} from '@cohort-agent/peer-attestation';
import {
  buildPack,
  type FakePeer,
  type FakePeerOptions,
  FakePeer as Peer,
} from '@cohort-agent/peer-attestation/testing';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../app.module.js';
import type { GateConfig } from '../config/gate-config.js';
import { GATE_CONFIG } from '../config/gate-config.token.js';
import type { VerifiedCaller } from '../handshake/handshake.service.js';
import { CHANNEL_OPTIONS } from '../trust/channel-options.token.js';
import { StubNode } from './stub-node.js';

export const CALLEE_HOST = 'pharma.conf-apps.superprotocol.dev';
export const CLOUD = 'recording-cloud-2';
export const CLOUD_BUILD = 'build-523-release';

/** The AuthZEN exchange request the storyboard's caller proposes (architecture section 4.3). */
export const EXCHANGE_REQUEST = {
  subject: { type: 'agent', id: 'spiffe://localhost/cohort-agent/node/45ef61b52212', properties: { instance: 'i-01' } },
  action: { name: 'exchange' },
  resource: { type: 'dataset', id: 'clinic-records' },
  context: { outputKind: 'range', minSampleSize: 10, roundingWidth: 20, purpose: 'cohort-feasibility' },
};

/**
 * The clock the gate's nonce store reads.
 *
 * A test that needs a nonce to expire moves this rather than waiting: a short TTL and two calls
 * that both land in the same millisecond is a coin flip, and CI lost it.
 */
export interface TestClock {
  now: number;
}

export interface Harness {
  app: INestApplication;
  caller: FakePeer;
  node: StubNode;
  clock: TestClock;
  /** The store the gate verifies against, which an applied generation replaces. */
  trust: TrustStore;
  /** The document the stub `node` publishes — the gate must serve exactly this. */
  nodeIdentity: IdentityDocument;
  exchangeHash: string;
  close(): Promise<void>;
}

export interface HarnessOptions {
  peerOptions?: FakePeerOptions;
  /** What the pack approves for the caller. Defaults to what it attests to. */
  approvedDigest?: string;
  nodeAnswer?: (path: string, body: unknown) => unknown;
  /** A status code the stub node answers a path with, e.g. 503 for "no session yet". */
  nodeStatusFor?: (path: string) => number | undefined;
  /** Start with a node that has published nothing, as it is before its keys exist. */
  withoutNodeIdentity?: boolean;
  nonceTtlMs?: number;
  /** How long this gate's sessions live, which also bounds how stale its trust may be. */
  sessionTtlMs?: number;
}

export async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const caller = await Peer.create(options.peerOptions ?? {});
  // `node` owns the keys and signs the document; the gate only publishes it (architecture 1.1).
  const nodeKeys = await generateNodeKeys();
  const nodeIdentity = await buildIdentityDocument({
    hostname: CALLEE_HOST,
    evidenceDigest: 'd'.repeat(64),
    spiffeId: `spiffe://${CALLEE_HOST}/cohort-agent/node/dddddddddddd`,
    instance: 'i-01',
    keys: nodeKeys,
  });
  const node = await StubNode.create(
    options.nodeAnswer,
    options.withoutNodeIdentity ? null : nodeIdentity,
    options.nodeStatusFor,
  );

  const { pack } = await buildPack({
    organization: 'pharma',
    roots: [{ cloud: CLOUD, pem: caller.rootPem }],
    peers: [
      {
        hostname: caller.hostname,
        organization: 'clinic',
        displayName: 'Clinic',
        cloud: CLOUD,
        cloudBuild: CLOUD_BUILD,
      },
    ],
    approvedDigests: [
      {
        hostname: caller.hostname,
        cloudBuild: CLOUD_BUILD,
        listingVersion: 'v0.1.0',
        digest: options.approvedDigest ?? caller.evidenceDigestHex,
      },
    ],
  });
  const trust = await TrustStore.load(pack);

  const config: GateConfig = {
    port: 0,
    hostname: CALLEE_HOST,
    packFile: '/does/not/exist',
    nodeUrl: node.url,
    nonceTtlMs: options.nonceTtlMs ?? 60_000,
    sessionTtlMs: options.sessionTtlMs ?? 900_000,
  };

  const clock: TestClock = { now: Date.now() };

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(GATE_CONFIG)
    .useValue(config)
    .overrideProvider(NonceStore)
    .useValue(new NonceStore<VerifiedCaller>({ ttlMs: config.nonceTtlMs, now: () => clock.now }))
    .overrideProvider(TrustStore)
    .useValue(trust)
    .overrideProvider(CHANNEL_OPTIONS)
    .useValue(() => ({ port: caller.port, tlsCa: [caller.tlsRootPem] }))
    .compile();

  const app = moduleRef.createNestApplication();
  await app.init();

  return {
    app,
    caller,
    node,
    clock,
    trust,
    nodeIdentity,
    exchangeHash: await sha256OfJson(EXCHANGE_REQUEST),
    async close(): Promise<void> {
      await app.close();
      await node.close();
      await caller.close();
    },
  };
}

export function helloBody(caller: FakePeer, exchangeHash: string, overrides: Record<string, unknown> = {}) {
  return {
    callerHost: caller.hostname,
    callerKeyId: caller.keys.identity.kid,
    callerPolicyHash: 'sha256/cG9saWN5',
    callerPolicySigner: 'officer-kid',
    exchangeHash,
    ...overrides,
  };
}

export async function proveBody(
  keys: NodeKeys,
  binding: HandshakeBinding,
  exchangeRequest: unknown = EXCHANGE_REQUEST,
): Promise<{ nonce: string; jws: string; exchangeRequest: unknown }> {
  return {
    nonce: binding.nonce,
    jws: await signHandshakeProof(binding, keys.identity),
    exchangeRequest,
  };
}
