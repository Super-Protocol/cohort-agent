import type { webcrypto } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exchangeHash } from '@cohort-agent/boundary';
import {
  CHANNEL_OPTIONS as GATE_CHANNEL_OPTIONS,
  GATE_CONFIG,
  GATE_RECEIPT_SINK,
  type GateConfig,
  GateModule,
  SessionStore,
} from '@cohort-agent/gate';
import {
  type JsonValue,
  jcs,
  type PinnedChannelOptions,
  type RecordingReceiptEmitter,
  TrustStore,
} from '@cohort-agent/peer-attestation';
import { buildPack, FakePeer } from '@cohort-agent/peer-attestation/testing';
import {
  type ExchangeProposal,
  type ExchangeRequest,
  type OrganizationPack,
  organizationPackSchema,
  type PassportChain,
} from '@cohort-agent/schemas';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CompactSign, importJWK } from 'jose';

import { AppModule } from '../app.module.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { OutboundHandshakeService } from '../handshake/outbound-handshake.service.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { PassportService } from '../passport/passport.service.js';
import { PassportStore } from '../passport/passport.store.js';
import { RECEIPT_SINK } from '../receipts/receipts.module.js';
import type { NodeReceipts } from '../receipts/receipts.port.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { SessionViewService } from '../session/session-view.service.js';
import { CHANNEL_OPTIONS, type ChannelOptionsFactory } from '../trust/trust.module.js';
import { RecordingReceipts } from './recording-receipts.js';

/** Repository root, from `apps/node/src/testing`. */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export const CLOUD_BUILD = 'api-6d36444';

/** The proposal the storyboard's Clinic puts to a laboratory (architecture 4.3). */
export const CLINIC_PROPOSAL: ExchangeProposal = {
  outputKind: 'range',
  minSampleSize: 10,
  roundingWidth: 20,
  attributeClasses: ['dx.c50', 'biomarker.x.presence', 'age.band'],
  rawRecords: false,
  freeText: false,
  purpose: 'cohort-feasibility',
};

export interface Peer {
  readonly organization: string;
  readonly hostname: string;
  /** The TLS front and the platform's Deployment Evidence; the gate is behind it. */
  readonly fake: FakePeer;
  readonly node: INestApplication;
  /** Where this node listens on localhost — what the dashboard container reads. */
  readonly nodeOrigin: string;
  readonly gate: INestApplication;
  readonly gateOrigin: string;
  /** The node's localhost surface, which only its own gate can reach. */
  readonly nodeOrigin: string;
  readonly handshake: OutboundHandshakeService;
  readonly receipts: RecordingReceipts;
  /** The session the dashboard reads, projected from this node's own receipts. */
  readonly sessionView: SessionViewService;
  readonly projection: SessionProjection;
  readonly gateReceipts: RecordingReceiptEmitter;
  readonly sessions: SessionStore;
  readonly passports: PassportService;
  readonly passportStore: PassportStore;
  /** This workload's SVID — what a passport addressed to it carries as `aud`. */
  readonly svid: string;
  /** Every request that reached this node's localhost surface, path included. */
  readonly nodeRequests: string[];
  /** Where this node's receipt store and session bundle are written (ADR-006 7.1). */
  readonly receiptsDirectory: string;
}

/**
 * Five organizations, each a real pair of containers: a `gate` the others reach
 * and a `node` only its own gate can reach, with the committed organization pack
 * and the committed, officer-signed policy set.
 *
 * What is a fixture is the platform's Deployment Evidence, which is signed by a
 * cloud's PKI against a hardware quote and cannot be produced by a local
 * process: `FakePeer` serves it, with the committed placeholder digest, and
 * forwards everything else to the real gate behind it. Above that line everything
 * is the application — the pinned channel, the evidence and identity checks, the
 * nonce, the ES256 handshake proof, both Cedar engines and the receipts.
 */
export class Cohort {
  readonly #peers = new Map<string, Peer>();

  static async start(organizations: readonly string[]): Promise<Cohort> {
    const cohort = new Cohort();
    const fakes = new Map<string, FakePeer>();
    const packs = new Map<string, OrganizationPack>();

    for (const organization of organizations) {
      const pack = readCommittedPack(organization);
      packs.set(organization, pack);
      // The fixture attests to the digest the committed pack declares, so the
      // approved-digest list and the entity store that the policies are written
      // against are the ones this suite exercises.
      fakes.set(
        organization,
        await FakePeer.create({
          hostname: hostnameOf(organization),
          evidenceDigest: pack.trust.boundary.evidenceDigest,
        }),
      );
    }

    const channelOptions: ChannelOptionsFactory = (hostname) => {
      const fake = [...fakes.values()].find((peer) => peer.hostname === hostname);
      if (fake === undefined) return {};
      return {
        port: fake.port,
        tlsCa: [fake.tlsRootPem],
        connectAddress: '127.0.0.1',
      } satisfies Partial<PinnedChannelOptions>;
    };

    for (const organization of organizations) {
      const pack = packs.get(organization);
      const fake = fakes.get(organization);
      if (pack === undefined || fake === undefined) throw new Error(`${organization} did not start`);

      const trust = await loadRunTrust(pack, fakes);
      const nodeRequests: string[] = [];
      const receiptsDirectory = mkdtempSync(join(tmpdir(), `cohort-receipts-${organization}-`));
      const node = await startNode({ organization, pack, trust, channelOptions, nodeRequests, receiptsDirectory });
      const gate = await startGate({ organization, trust, nodeUrl: originOf(node), channelOptions });

      // The cloud gateway in front of the gate: TLS and the platform's evidence.
      fake.forwardTo(originOf(gate));

      cohort.#peers.set(organization, {
        organization,
        hostname: fake.hostname,
        fake,
        node,
        nodeOrigin: originOf(node),
        gate,
        gateOrigin: originOf(gate),
        nodeOrigin: originOf(node),
        handshake: node.get(OutboundHandshakeService),
        // The sink, not `RECEIPTS`: the tap that feeds the session projection
        // wraps it, so a suite that replaced `RECEIPTS` would drive the protocol
        // with the dashboard's state left empty (SUP-1249).
        receipts: node.get<NodeReceipts>(RECEIPT_SINK) as RecordingReceipts,
        sessionView: node.get(SessionViewService),
        projection: node.get(SessionProjection),
        gateReceipts: gate.get<RecordingReceiptEmitter>(GATE_RECEIPT_SINK),
        sessions: gate.get(SessionStore),
        passports: node.get(PassportService),
        passportStore: node.get(PassportStore),
        svid: node.get(NodeIdentityService).svid,
        nodeRequests,
        receiptsDirectory,
      });
    }

    return cohort;
  }

  peer(organization: string): Peer {
    const peer = this.#peers.get(organization);
    if (peer === undefined) throw new Error(`${organization} is not part of this cohort`);
    return peer;
  }

  async stop(): Promise<void> {
    for (const peer of this.#peers.values()) {
      await peer.gate.close();
      await peer.node.close();
      await peer.fake.close();
    }
  }
}

/**
 * A real root passport from one node to another, for a request built by hand.
 *
 * The cases that drive a gate over HTTP need a chain a correct caller would have sent, and the
 * issuer is the caller's own `PassportService` — the same code the outbound handshake uses — so
 * nothing here is a second implementation of what a passport is.
 */
export async function rootPassportFor(args: {
  from: Peer;
  to: Peer;
  request: ExchangeRequest;
}): Promise<PassportChain> {
  const { context } = args.request;
  const plan = args.from.passports.plan({
    proposal: {
      outputKind: context.outputKind,
      minSampleSize: context.minSampleSize,
      roundingWidth: context.roundingWidth,
      attributeClasses: [...context.attributeClasses],
      rawRecords: context.rawRecords,
      freeText: context.freeText,
      purpose: context.purpose,
    },
  });
  if ('error' in plan) throw new Error(plan.error);
  const presented = await args.from.passports.present({
    plan,
    audience: args.to.svid,
    exchangeHash: await exchangeHash(args.request),
    purpose: context.purpose,
  });
  return presented.chain;
}

export function hostnameOf(organization: string): string {
  return `${organization}.conf-apps.superprotocol.dev`;
}

export function readCommittedPack(organization: string): OrganizationPack {
  return organizationPackSchema.parse(
    JSON.parse(readFileSync(join(repoRoot, 'policies', organization, 'pack.json'), 'utf8')),
  );
}

/**
 * The pack this run uses: the committed one with the roots of the clouds the
 * fixtures stood up, re-signed with the organization's committed demonstration
 * officer key.
 *
 * Only the roots are per-run, because a pinned root is a certificate a human
 * verified a TEE quote for against a live control plane and no template can
 * carry one. The peers, the approved digests and the boundary section are the
 * committed ones, so what the suite exercises is what the repository declares.
 */
async function loadRunTrust(pack: OrganizationPack, fakes: Map<string, FakePeer>): Promise<TrustStore> {
  const officer = JSON.parse(
    readFileSync(join(repoRoot, 'policies', pack.organization, 'officer-key.demo.json'), 'utf8'),
  ) as Record<string, unknown>;

  // One root per fixture rather than one per cloud: in a real cloud every
  // deployment chains to the same PKI root, while each `FakePeer` stands up its
  // own. A pack may pin several roots for one cloud — it has to, during a root
  // rotation — so this is a shape the store already supports.
  const roots: { cloud: string; pem: string }[] = [];
  for (const peer of pack.trust.peers) {
    const fake = fakes.get(peer.organization);
    if (fake !== undefined) roots.push({ cloud: peer.cloud, pem: fake.rootPem });
  }
  const own = fakes.get(pack.organization);
  if (own !== undefined) roots.push({ cloud: pack.trust.boundary.cloud, pem: own.rootPem });

  const { pack: signed } = await buildPack({
    organization: pack.organization,
    roots,
    peers: [...pack.trust.peers],
    approvedDigests: pack.trust.approvedDigests as never,
    officer: {
      kid: String(officer.kid),
      publicJwk: { ...officer, d: undefined, _warning: undefined, _officer: undefined } as never,
      privateKey: await importOfficerKey(officer),
    },
  });

  // `buildPack` writes only the trust section it was given, so the boundary half
  // of the committed pack is put back and signed with it.
  const trust = { ...signed.trust, boundary: pack.trust.boundary };
  const trustSignature = await signWithOfficer(trust, officer);
  return await TrustStore.load({ ...signed, trust, trustSignature }, { expectedOfficerKid: String(officer.kid) });
}

async function importOfficerKey(officer: Record<string, unknown>): Promise<webcrypto.CryptoKey> {
  const { _warning, _officer, ...jwk } = officer;
  return (await importJWK(jwk as never, 'ES256')) as webcrypto.CryptoKey;
}

async function signWithOfficer(payload: unknown, officer: Record<string, unknown>): Promise<string> {
  return await new CompactSign(new TextEncoder().encode(jcs(payload as JsonValue)))
    .setProtectedHeader({ alg: 'ES256', kid: String(officer.kid), typ: 'JOSE' })
    .sign(await importOfficerKey(officer));
}

async function startNode(args: {
  organization: string;
  pack: OrganizationPack;
  trust: TrustStore;
  channelOptions: ChannelOptionsFactory;
  nodeRequests: string[];
  receiptsDirectory: string;
}): Promise<INestApplication> {
  const config: NodeConfig = {
    trust: args.trust,
    boundary: args.pack.trust.boundary,
    organization: args.organization,
    officer: args.pack.officer,
    peers: args.pack.trust.peers,
    hostname: hostnameOf(args.organization),
    instance: 'i-01',
    policyDirectory: join(repoRoot, 'policies', args.organization),
    port: 0,
    sessionId: `s-${args.organization}`,
    receiptsDirectory: args.receiptsDirectory,
  };

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(NODE_CONFIG)
    .useValue(config)
    .overrideProvider(CHANNEL_OPTIONS)
    .useValue(args.channelOptions)
    .overrideProvider(RECEIPT_SINK)
    .useValue(new RecordingReceipts())
    .compile();

  const app = moduleRef.createNestApplication();
  // Counting what reached the node is the only way to assert that a BLOCKED peer
  // caused nothing to answer: the gate refuses before it forwards, so the proof
  // is that nothing arrived here at all.
  app.use((request: { url?: string }, _response: unknown, next: () => void) => {
    args.nodeRequests.push(request.url ?? '');
    next();
  });
  await app.init();
  await app.listen(0, '127.0.0.1');
  return app;
}

async function startGate(args: {
  organization: string;
  trust: TrustStore;
  nodeUrl: string;
  channelOptions: ChannelOptionsFactory;
}): Promise<INestApplication> {
  const config: GateConfig = {
    port: 0,
    hostname: hostnameOf(args.organization),
    // The store is provided directly, so nothing reads a file.
    packFile: '/does/not/exist',
    nodeUrl: args.nodeUrl,
    nonceTtlMs: 60_000,
    sessionTtlMs: 900_000,
  };

  const moduleRef = await Test.createTestingModule({ imports: [GateModule] })
    .overrideProvider(GATE_CONFIG)
    .useValue(config)
    .overrideProvider(TrustStore)
    .useValue(args.trust)
    .overrideProvider(GATE_CHANNEL_OPTIONS)
    .useValue(args.channelOptions)
    .compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  await app.listen(0, '127.0.0.1');
  return app;
}

function originOf(app: INestApplication): string {
  const address = app.getHttpServer().address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}
