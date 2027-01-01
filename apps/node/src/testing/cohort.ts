import { randomBytes, type webcrypto } from 'node:crypto';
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
  guardrailsConfigHash,
  type JsonValue,
  jcs,
  type PinnedChannelOptions,
  type RecordingReceiptEmitter,
  TrustStore,
} from '@cohort-agent/peer-attestation';
import { buildPack, FakePeer } from '@cohort-agent/peer-attestation/testing';
import type { ReceiptRecorder } from '@cohort-agent/receipts';
import { RECORDS_CONFIG, type RecordsConfig, RecordsMcpModule } from '@cohort-agent/records-mcp';
import {
  type ExchangeProposal,
  type ExchangeRequest,
  type OrganizationPack,
  organizationPackSchema,
  type PackIdentityProvider,
  type PackModel,
  type PassportChain,
} from '@cohort-agent/schemas';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { CompactSign, importJWK } from 'jose';
import { ClinicAgentService } from '../agent/clinic-agent.service.js';
import { CohortDriverService } from '../agent/cohort-driver.service.js';
import { readGuardrailsConfig } from '../agent/model/guardrails.service.js';
import { MODEL, type ModelPort } from '../agent/model/model.port.js';
import { PharmaAgentService } from '../agent/pharma-agent.service.js';
import { SessionStateService } from '../agent/session-state.service.js';
import { attributeClassesOf } from '../agent/vocabulary.js';
import { AppModule } from '../app.module.js';
import { BoundaryService } from '../boundary/boundary.service.js';
import { JSON_BODY_LIMIT } from '../config/body-limit.js';
import { type GuardrailsLocation, NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { EgressService } from '../egress/egress.service.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { OutboundHandshakeService } from '../handshake/outbound-handshake.service.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { PassportService } from '../passport/passport.service.js';
import { PassportStore } from '../passport/passport.store.js';

import { type NodeReceipts, RECEIPT_RECORDER, RECEIPT_SINK } from '../receipts/receipts.port.js';
import { SessionBundleService } from '../receipts/session-bundle.service.js';
import { TracerReceipts } from '../receipts/tracer-receipts.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { SessionViewService } from '../session/session-view.service.js';
import { CHANNEL_OPTIONS, type ChannelOptionsFactory } from '../trust/trust.module.js';
import { RecordingReceipts } from './recording-receipts.js';
import { SigningRecordingReceipts } from './signing-recording-receipts.js';

/** Repository root, from `apps/node/src/testing`. */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export const CLOUD_BUILD = 'api-6d36444';

/** The two reads the gate makes of its own node, which no caller causes. */
const GATE_HOUSEKEEPING = ['/internal/identity', '/internal/trust/applied'];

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
  /**
   * The generation in force, and the engine that holds it.
   *
   * Exposed because a suite that opens the window ADR-010 §2.2 leaves between a
   * decision and what states it has to hook the evaluation itself, and the engine
   * is the only object that is the set a decision was taken under (SUP-1408).
   */
  readonly boundary: BoundaryService;
  /** This workload's SVID — what a passport addressed to it carries as `aud`. */
  readonly svid: string;
  /** Every request that reached this node's localhost surface, path included. */
  readonly nodeRequests: string[];
  /** Where this node's receipt store and session bundle are written (ADR-006 7.1). */
  readonly receiptsDirectory: string;
  /**
   * The bootstrap session id of this node — `COHORT_SESSION_ID`.
   *
   * Exposed because since ADR-010 §5.1 it is one store among several: a suite that
   * asserts "this span is in the session's store and not in the deployment's own"
   * needs to name both.
   */
  readonly sessionId: string;
  /** This node's part of the session bundle: what `verify` is run over (SUP-1250). */
  readonly bundle: SessionBundleService;
  /**
   * The signed pack this node started with — roots, officer key and approved digests.
   *
   * Exposed because `verify` holds a bundle's officer keys and pinned roots to what is published
   * **outside** it, and this harness re-signs the committed packs with the run's own fake roots. A
   * suite that wants the run's own anchor writes it from here; one that wants to prove the anchor
   * bites points `--trust` at the committed `policies/` instead (SUP-1250).
   */
  readonly packDocument: unknown;
  /** The records server of this Pod, where the organization holds a dataset. */
  readonly records: INestApplication | null;
  readonly clinicAgent: ClinicAgentService;
  readonly pharmaAgent: PharmaAgentService;
  readonly sessionState: SessionStateService;
  readonly driver: CohortDriverService;
  readonly egress: EgressService;
  readonly admittedExchanges: AdmittedExchangeStore;
}

/**
 * What a particular suite needs on top of a bare pair of containers.
 *
 * The defaults are a node with no dataset, no study brief and no model — which is
 * what the handshake suites want, and what three of the five organizations are in
 * production. A suite that drives the local agent names the Clinic here and gets
 * the real `records-mcp` in the same process, over the real MCP transport.
 */
export interface CohortOptions {
  /** Organization to dataset directory, for the Pod's records server. */
  readonly datasets?: Readonly<Record<string, string>>;
  /** Organization to study brief file (the typed question the driver puts). */
  readonly studyBriefs?: Readonly<Record<string, string>>;
  /** Organization to the model its agent reasons with. */
  readonly models?: Readonly<Record<string, ModelPort>>;
  /** Organization to the Confidential Router its pack declares. */
  readonly modelEndpoints?: Readonly<Record<string, { trust: PackModelEndpoint; model: PackModel; apiKey: string }>>;
  /**
   * Organization to the rails sidecar its Pod runs (ADR-010 §8).
   *
   * The harness hashes the directory and writes the result into the pack's
   * `trust.model.guardrails`, so a suite cannot get the signed hash and the
   * mounted configuration out of step — which is the one failure the node's
   * start-up check exists to catch, and therefore the one a suite must be able to
   * produce on purpose and never by accident.
   */
  readonly guardrails?: Readonly<Record<string, { directory: string; url: string; version: string }>>;
  /**
   * Organization to policy-set directory, where a suite needs a boundary the repository does not
   * commit (`policySetWithout`). The committed set of `policies/<org>` otherwise.
   */
  readonly policySets?: Readonly<Record<string, string>>;
  /**
   * Let the opening act start itself on bootstrap.
   *
   * Off by default: a suite that asserts on an outcome has to be holding the promise, and a
   * handshake that began during `Cohort.start` would race the peer that has not been created yet
   * (`CohortDriverService.openingAct` is what a suite calls instead).
   */
  readonly autostartDriver?: boolean;
  /**
   * Sign every span into each node's receipt store, instead of only keeping it in memory.
   *
   * Off by default because signing is the one part of a session that costs real time per span and
   * most suites assert on attributes rather than on files. A suite that checks a session bundle —
   * `verify` over a merged directory — turns it on and gets the production transport
   * (`TracerReceipts` over `SigningSpanProcessor`) with the in-memory copy kept alongside.
   */
  readonly signedReceipts?: boolean;
  /**
   * One session id for every node of the run, instead of `s-<organization>` each.
   *
   * A recorded session **is** one session id: ADR-006's recording host merges the parts by it, and
   * `verify` refuses a span that belongs to another session (decision 6 step 4). On a deployment
   * that is `sessionId` in the chart's values, set once for the whole recording; here it is an
   * option so the suites that assert on a single node keep their own ids.
   */
  readonly sessionId?: string;
  /**
   * Organization to the identity provider its signed pack names (ADR-010 §1.3).
   *
   * Absent for every organization by default, which is the deployment every suite
   * but the console's own is about: a node whose pack names no provider enforces
   * nothing on its loopback console and behaves exactly as it did before stage 2.
   * A suite that wants the door stands up `startIdentityProvider` and names it
   * here, and the provider then travels inside the officer's signature like any
   * other trust decision.
   */
  readonly identityProviders?: Readonly<Record<string, PackIdentityProvider>>;
  /** Organization to the OIDC client secret in its pack's unsigned `credentials`. */
  readonly oidcClientSecrets?: Readonly<Record<string, string>>;
  /**
   * Organization to the state directory its applied generations are sealed into
   * (ADR-010 §3.1).
   *
   * A directory per organization is created for every organization that names an
   * identity provider, because the two go together on a real pack — the schema
   * requires `credentials.stateKey` exactly where `trust.identityProvider` is
   * present. Naming one here is for the suites that need the **same** directory
   * across two `Cohort.start` calls, which is how a restart is exercised.
   */
  readonly stateDirectories?: Readonly<Record<string, string>>;
  /**
   * Organization to the directory its session receipt stores are written under.
   *
   * A temporary directory per organization otherwise, as `COHORT_RECEIPTS_DIR` is
   * a directory on the claim on a deployment. Naming one here is for the suites
   * that need the **same** stores across two `Cohort.start` calls, which is how a
   * restart over a claim that already holds sessions is exercised (SUP-1438).
   */
  readonly receiptsDirectories?: Readonly<Record<string, string>>;
  /** Organization to its `credentials.stateKey`. Generated per run otherwise. */
  readonly stateKeys?: Readonly<Record<string, string>>;
}

/** The `trust.modelEndpoint` half of a pack: what a verification needs. */
export interface PackModelEndpoint {
  readonly hostname: string;
  readonly cloud: string;
  readonly cloudBuild: string;
  /** The root of the cloud the endpoint runs in, as the pack pins it. */
  readonly rootPem: string;
  /** Lower-case hex, as the pack approves a digest. */
  readonly evidenceDigest: string;
  /**
   * Where this endpoint actually listens, for a suite that makes a real call.
   *
   * Absent in the suites that declare an endpoint only so that step 9 of `verify`
   * has a host to check against a pack — they override the model port and nothing
   * connects. A suite that drives the real `RouterModelClient` gives the
   * `FakePeer`'s port and TLS root here, and the pinned channel then reaches it the
   * way it reaches a peer (`guardrails.e2e.spec.ts`).
   */
  readonly channel?: { readonly port: number; readonly tlsRootPem: string };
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

  static async start(organizations: readonly string[], options: CohortOptions = {}): Promise<Cohort> {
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

    // The model endpoints a suite stood up itself, reachable on the same terms as a
    // peer: a pinned channel is a pinned channel whatever is behind it.
    const endpointChannels = new Map<string, { port: number; tlsRootPem: string }>();
    for (const declared of Object.values(options.modelEndpoints ?? {})) {
      if (declared.trust.channel !== undefined) endpointChannels.set(declared.trust.hostname, declared.trust.channel);
    }

    const channelOptions: ChannelOptionsFactory = (hostname) => {
      const endpoint = endpointChannels.get(hostname);
      if (endpoint !== undefined) {
        return { port: endpoint.port, tlsCa: [endpoint.tlsRootPem], connectAddress: '127.0.0.1' };
      }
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

      const guardrails = options.guardrails?.[organization] ?? null;
      const declared = options.modelEndpoints?.[organization];
      const endpoint =
        declared === undefined || guardrails === null
          ? declared
          : {
              ...declared,
              model: {
                ...declared.model,
                guardrails: {
                  version: guardrails.version,
                  configHash: (await guardrailsConfigHash(readGuardrailsConfig(guardrails.directory))).hash,
                },
              },
            };
      const identityProvider = options.identityProviders?.[organization] ?? null;
      const oidcClientSecret = options.oidcClientSecrets?.[organization] ?? null;
      const stateKeyOf =
        identityProvider === null ? null : (options.stateKeys?.[organization] ?? randomBytes(32).toString('base64'));
      const { store: trust, document: packDocument } = await loadRunTrust(pack, fakes, endpoint, {
        identityProvider,
        oidcClientSecret,
        stateKey: stateKeyOf,
      });
      const nodeRequests: string[] = [];
      const datasetDirectory = options.datasets?.[organization];
      const records = datasetDirectory === undefined ? null : await startRecords(datasetDirectory);
      const receiptsDirectory =
        options.receiptsDirectories?.[organization] ?? mkdtempSync(join(tmpdir(), `cohort-receipts-${organization}-`));
      // A state volume exactly where a real pack would have one: with a provider
      // and therefore with a state key. A node without a provider gets neither,
      // which is the deployment every suite but the console's own is about.
      const stateDirectory =
        identityProvider === null
          ? null
          : (options.stateDirectories?.[organization] ?? mkdtempSync(join(tmpdir(), `cohort-state-${organization}-`)));
      const stateKey = stateKeyOf;
      const node = await startNode({
        organization,
        pack,
        packDocument,
        trust,
        channelOptions,
        nodeRequests,
        receiptsDirectory,
        stateDirectory,
        stateKey,
        recordsMcpUrl: records === null ? null : `${originOf(records)}/mcp`,
        // The same pointer both containers get on a deployment: `records-mcp` serves it when it
        // holds notes and stays inert when it holds identifiers, and `node` reads the identifier
        // set out of it (SUP-1246).
        datasetDirectory: datasetDirectory ?? null,
        studyBriefFile: options.studyBriefs?.[organization] ?? null,
        policyDirectory: options.policySets?.[organization] ?? join(repoRoot, 'policies', organization),
        signedReceipts: options.signedReceipts === true,
        sessionId: options.sessionId ?? `s-${organization}`,
        model: endpoint?.model ?? null,
        modelApiKey: endpoint?.apiKey ?? null,
        guardrails:
          guardrails === null
            ? null
            : // Seconds rather than the Pod's two minutes: a stand-in sidecar is
              // listening before the node starts, so a suite that waits at all is a
              // suite whose stand-in does not answer, and it should say so quickly.
              { directory: guardrails.directory, url: guardrails.url, startTimeoutMs: 15_000 },
        identityProvider,
        oidcClientSecret,
        autostartDriver: options.autostartDriver === true,
        ...(options.models?.[organization] === undefined ? {} : { modelPort: options.models[organization] }),
      });
      const gate = await startGate({ organization, trust, nodeUrl: originOf(node), channelOptions });

      // The cloud gateway in front of the gate: TLS and the platform's evidence.
      fake.forwardTo(originOf(gate));

      cohort.#peers.set(organization, {
        organization,
        hostname: fake.hostname,
        fake,
        node,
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
        boundary: node.get(BoundaryService),
        svid: node.get(NodeIdentityService).svid,
        nodeRequests,
        receiptsDirectory,
        sessionId: options.sessionId ?? `s-${organization}`,
        bundle: node.get(SessionBundleService),
        packDocument,
        records,
        clinicAgent: node.get(ClinicAgentService),
        pharmaAgent: node.get(PharmaAgentService),
        sessionState: node.get(SessionStateService),
        driver: node.get(CohortDriverService),
        egress: node.get(EgressService),
        admittedExchanges: node.get(AdmittedExchangeStore),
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
      await peer.records?.close();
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
  // No evaluation precedes this one — the helper builds the request by hand — so the
  // boundary the passport states is the one in force as it is issued, which is the
  // only true answer available here. The production path states its evaluation's
  // instead (SUP-1402).
  const boundary = args.from.node.get(BoundaryService);
  const presented = await args.from.passports.present({
    plan,
    audience: args.to.svid,
    exchangeHash: await exchangeHash(args.request),
    purpose: context.purpose,
    policy: { hash: boundary.policyHash, signer: boundary.signerKid },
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
/**
 * The run's trust store and the pack document it was loaded from.
 *
 * Both, because a node archives the document it actually trusted into its session bundle
 * (SUP-1250) and this harness re-signs the committed pack with the run's own fake roots. Handing
 * the store back without the document would leave the bundle carrying a pack that pins roots the
 * run never used.
 */
async function loadRunTrust(
  pack: OrganizationPack,
  fakes: Map<string, FakePeer>,
  endpoint?: { trust: PackModelEndpoint; model: PackModel; apiKey: string },
  identity: {
    identityProvider: PackIdentityProvider | null;
    oidcClientSecret: string | null;
    stateKey: string | null;
  } = {
    identityProvider: null,
    oidcClientSecret: null,
    stateKey: null,
  },
): Promise<{ store: TrustStore; document: unknown }> {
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
  // The Confidential Router's cloud, pinned like any other: the waiver in
  // architecture 5.3 is about the *signer binding*, not about the root, so an
  // endpoint whose cloud this pack does not pin is still refused.
  if (endpoint !== undefined) roots.push({ cloud: endpoint.trust.cloud, pem: endpoint.trust.rootPem });

  const { pack: signed } = await buildPack({
    organization: pack.organization,
    roots,
    peers: [...pack.trust.peers],
    approvedDigests: [
      ...(pack.trust.approvedDigests as unknown[]),
      ...(endpoint === undefined
        ? []
        : [
            {
              hostname: endpoint.trust.hostname,
              cloudBuild: endpoint.trust.cloudBuild,
              listingVersion: 'router',
              digest: endpoint.trust.evidenceDigest,
            },
          ]),
    ] as never,
    officer: {
      kid: String(officer.kid),
      publicJwk: { ...officer, d: undefined, _warning: undefined, _officer: undefined } as never,
      privateKey: await importOfficerKey(officer),
    },
  });

  // `buildPack` writes only the trust section it was given, so the boundary half
  // of the committed pack is put back and signed with it, together with the model
  // dependency a suite asked for.
  const trust = {
    ...signed.trust,
    boundary: pack.trust.boundary,
    // Inside the officer's signature, where ADR-010 §1.3 puts it: a suite that
    // pointed a node at an issuer outside the signed section would be exercising
    // a shape no deployment can have.
    ...(identity.identityProvider === null ? {} : { identityProvider: identity.identityProvider }),
    ...(endpoint === undefined
      ? {}
      : {
          modelEndpoint: {
            hostname: endpoint.trust.hostname,
            cloud: endpoint.trust.cloud,
            cloudBuild: endpoint.trust.cloudBuild,
          },
          model: endpoint.model,
        }),
  };
  const trustSignature = await signWithOfficer(trust, officer);
  // The Router key is an unsigned sibling of `trust`, as a deployed pack carries it: a credential
  // under the officer's signature would be copied into the session bundle verbatim and could not be
  // taken out again without breaking the signature `verify` re-checks (SUP-1296). The suites that
  // assert on a published anchor depend on this being the real shape.
  const document = {
    ...signed,
    trust,
    trustSignature,
    ...(endpoint === undefined && identity.oidcClientSecret === null && identity.stateKey === null
      ? {}
      : {
          credentials: {
            ...(endpoint === undefined ? {} : { modelApiKey: endpoint.apiKey }),
            ...(identity.oidcClientSecret === null ? {} : { oidcClientSecret: identity.oidcClientSecret }),
            ...(identity.stateKey === null ? {} : { stateKey: identity.stateKey }),
          },
        }),
  };
  return {
    store: await TrustStore.load(document, { expectedOfficerKid: String(officer.kid) }),
    document,
  };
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
  /** The signed pack as this run produced it; archived into the session bundle. */
  packDocument: unknown;
  trust: TrustStore;
  channelOptions: ChannelOptionsFactory;
  nodeRequests: string[];
  receiptsDirectory: string;
  stateDirectory: string | null;
  stateKey: string | null;
  recordsMcpUrl: string | null;
  datasetDirectory: string | null;
  studyBriefFile: string | null;
  policyDirectory: string;
  model: PackModel | null;
  modelApiKey: string | null;
  guardrails: GuardrailsLocation | null;
  identityProvider: PackIdentityProvider | null;
  oidcClientSecret: string | null;
  autostartDriver: boolean;
  signedReceipts: boolean;
  sessionId: string;
  modelPort?: ModelPort;
}): Promise<INestApplication> {
  const config: NodeConfig = {
    trust: args.trust,
    boundary: args.pack.trust.boundary,
    organization: args.organization,
    officer: args.pack.officer,
    packDocument: args.packDocument,
    hostname: hostnameOf(args.organization),
    instance: 'i-01',
    policyDirectory: args.policyDirectory,
    port: 0,
    sessionId: args.sessionId,
    receiptsDirectory: args.receiptsDirectory,
    stateDirectory: args.stateDirectory,
    stateKey: args.stateKey,
    model: args.model,
    modelApiKey: args.modelApiKey,
    guardrails: args.guardrails,
    identityProvider: args.identityProvider,
    oidcClientSecret: args.oidcClientSecret,
    recordsMcpUrl: args.recordsMcpUrl,
    datasetDirectory: args.datasetDirectory,
    study: null,
    studyBriefFile: args.studyBriefFile,
    driver: {
      autostart: args.autostartDriver,
      readinessIntervalMs: 25,
      readinessTimeoutMs: 1_500,
      exchangeTimeoutMs: 1_500,
    },
    attributeClasses: attributeClassesOf(
      // The entity store of the set this node actually loads, not of the committed one: a suite
      // that points an organization at another policy set points it at that set's entities too.
      JSON.parse(readFileSync(join(args.policyDirectory, 'entities.json'), 'utf8')) as unknown[],
    ),
  };

  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(NODE_CONFIG)
    .useValue(config)
    .overrideProvider(CHANNEL_OPTIONS)
    .useValue(args.channelOptions)
    .overrideProvider(RECEIPT_SINK)
    .useFactory({
      inject: [RECEIPT_RECORDER],
      factory: (recorder: ReceiptRecorder): NodeReceipts =>
        args.signedReceipts ? new SigningRecordingReceipts(new TracerReceipts(recorder)) : new RecordingReceipts(),
    });
  // Only the model is ever stood in for, and only when a suite asks: the records
  // server, the gateway, both Cedar engines and the pinned channel are the real
  // ones in every suite.
  if (args.modelPort !== undefined) builder = builder.overrideProvider(MODEL).useValue(args.modelPort);
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  // Counting what reached the node is the only way to assert that a BLOCKED peer
  // caused nothing to answer: the gate refuses before it forwards, so the proof
  // is that nothing arrived here at all.
  //
  // The gate's own housekeeping is left out, because it is not the gate
  // forwarding anything: `GET /internal/identity` is how it obtains the document
  // it publishes, and `GET /internal/trust/applied` is how it keeps its trust
  // level with the generation its node applied (ADR-010 §4.4). Both happen
  // whether or not a caller was admitted, so counting them would make "nothing
  // reached the node" false for every refusal in every suite.
  app.use((request: { url?: string }, _response: unknown, next: () => void) => {
    const url = request.url ?? '';
    if (!GATE_HOUSEKEEPING.includes(url)) args.nodeRequests.push(url);
    next();
  });
  // The same limit `main.ts` gives the deployment, so a suite cannot pass on a
  // body a real node would answer 413 to — which is exactly what an import
  // archive is (ADR-010 §3.7).
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  await app.init();
  await app.listen(0, '127.0.0.1');
  return app;
}

/** The Pod's records server: the real `records-mcp`, over the committed corpus. */
async function startRecords(datasetDirectory: string): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [RecordsMcpModule] })
    .overrideProvider(RECORDS_CONFIG)
    // The corpus root is the dataset's own parent, which is what a deployment is
    // given: the suites point at `data/synthetic/<dataset>` inside the very corpus
    // the image carries, so `list_datasets` lists what a deployment would list.
    .useValue({
      datasetDirectory,
      dataRoot: dirname(datasetDirectory),
      host: '127.0.0.1',
      port: 0,
    } satisfies RecordsConfig)
    .compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  app.useBodyParser('json', { limit: '1mb' });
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
