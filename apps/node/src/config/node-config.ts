import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { TrustStore } from '@cohort-agent/peer-attestation';
import {
  type OrganizationPack,
  organizationPackSchema,
  type PackBoundary,
  type PackIdentityProvider,
  type PackModel,
} from '@cohort-agent/schemas';

import { attributeClassesOf } from '../agent/vocabulary.js';

/**
 * The node's configuration: the signed organization pack and where to find it.
 *
 * Everything organization-specific is in the pack (ADR-007 item 6). What comes
 * from the environment is where that Secret and the policy set are mounted, which
 * hostname this deployment answers on — the chart renders it and
 * `evidence.exclude` keeps it out of the digest — and the port. The node's own
 * evidence digest is **not** in the environment: an environment value in the
 * Deployment spec is part of what that digest covers.
 */
export interface NodeConfig {
  /**
   * Roots, peers and approved digests: the pack the officer signed, and then the
   * applied trust generation in force (ADR-010 §4.4).
   *
   * The **one** source of all four. There was a second — a `peers` array copied
   * out of the pack at start-up, for the readers that go from "talk to the
   * Clinic" to a hostname rather than the other way about — and it became a lie
   * the moment an officer could approve or revoke a peer at runtime: a screen or
   * an outbound handshake reading the start-up copy would be reading a trust
   * section this node stopped verifying against. `TrustStore.peers` is that list
   * now, in the order the section in force lists it.
   */
  readonly trust: TrustStore;
  /** The boundary half of the same signed trust section. */
  readonly boundary: PackBoundary;
  readonly organization: string;
  readonly officer: OrganizationPack['officer'];
  /**
   * The pack document exactly as this deployment read it, signature and all.
   *
   * Kept rather than the path it came from, because what the session bundle archives has to be
   * the bytes this node actually trusted (ADR-006 decision 5). `verify` loads the archived trust
   * section through `TrustStore.load`, the very loader this node refused to start without, so
   * anything re-derived from the parsed value would be a second document with a first document's
   * signature on it.
   */
  readonly packDocument: unknown;
  /** This node's evidence hostname, which is also its SPIFFE trust domain. */
  readonly hostname: string;
  readonly instance: string;
  readonly policyDirectory: string;
  readonly port: number;
  readonly sessionId: string;
  /** Directory the session's receipt store is written under (ADR-006). */
  readonly receiptsDirectory: string;
  /**
   * The `PersistentVolumeClaim` this node's applied state lives on
   * (ADR-010 §3.1), or `null` where the chart mounts none.
   *
   * `null` and a `null` {@link NodeConfig.stateKey} are the same deployment: one
   * that applies nothing. The directory comes from the environment because it is
   * a mount point the chart renders and not a trust decision; **whether** there
   * is applied state at all is the pack's `trust.identityProvider`, which is
   * signed.
   */
  readonly stateDirectory: string | null;
  /**
   * The key the state volume is sealed under, from the pack's unsigned
   * `credentials` sibling (ADR-010 §3.2).
   *
   * Unsigned for the reason the Router key is: the signed trust section is
   * archived verbatim into the published session bundle, so a credential inside
   * it is a credential nothing downstream may strip. The pack schema requires it
   * exactly where `trust.identityProvider` is present, so this and
   * `identityProvider` are `null` together or present together on a pack the node
   * started with.
   */
  readonly stateKey: string | null;
  /**
   * The Confidential Router, from the signed pack. `null` in a deployment with no
   * model dependency — the laboratories have none and must not be given one.
   *
   * The endpoint, the model name and the sampling settings only: the API key is not in the signed
   * section and therefore not in this type (SUP-1296).
   */
  readonly model: PackModel | null;
  /**
   * The Router API key, from the pack's unsigned `credentials` sibling.
   *
   * Read without a signature and kept apart from `model` on purpose. `trust` is archived verbatim
   * into the session bundle and published with it, so a key inside it would be published too and
   * could not be taken out again without breaking the officer's signature over the section
   * (`SessionBundleService.recordTrust`, SUP-1296). The pack schema requires this exactly when
   * `trust.model` is present, so `null` here and a model dependency cannot both hold on a pack the
   * node started with.
   */
  readonly modelApiKey: string | null;
  /**
   * Where the rails configuration was mounted and where the sidecar answers, or
   * `null` in a deployment that was given neither (ADR-010 §8).
   *
   * Both or nothing on purpose: a directory with no sidecar is a hash somebody
   * can check and no rails anybody runs, and a sidecar with no directory is a
   * server with nothing to serve. The node refuses to start when the pack signs a
   * rails configuration and this is `null`, and runs without rails — saying so —
   * when the pack signs none.
   */
  readonly guardrails: GuardrailsLocation | null;
  /**
   * The identity provider this organization authorizes console changes through,
   * out of the signed pack, or `null`.
   *
   * In the pack and not in the environment for the reason every trust decision is
   * (ADR-010 §1.3): who may authorize a change to this organization's boundary is
   * of the same class as which cloud roots are pinned, and a deployment that
   * could be pointed at another issuer by an environment variable would be a
   * deployment whose officer signature decorates nothing. The listing gains no
   * identity-provider parameter.
   *
   * `null` is the whole of ADR-009's product: no token is required on the console
   * surface, the writes record proposals a human applies out of band, and the
   * dashboard draws no door. That is what every deployment before stage 2 is.
   */
  readonly identityProvider: PackIdentityProvider | null;
  /**
   * The OIDC client secret, from the pack's unsigned `credentials` sibling.
   *
   * Read here so that a node refuses to start on a pack whose halves disagree,
   * and used by nothing in this process: the **dashboard** is the confidential
   * OIDC client and holds the secret, in its own container of this Pod, from the
   * same mounted Secret. The node is the enforcement point and never the client,
   * so it needs a public key set and nothing else.
   */
  readonly oidcClientSecret: string | null;
  /**
   * Where `records-mcp` answers, inside this Pod. `null` where the pack carries no
   * dataset pointer, which is every organization but the Clinic
   * (architecture 1.1).
   */
  readonly recordsMcpUrl: string | null;
  /**
   * The directory of this image's corpus this deployment's dataset is in, or `null`.
   *
   * Resolved the way `records-mcp` resolves the same thing — `COHORT_DATASET_DIR`, else the pack's
   * `trust.boundary.datasetId` under `COHORT_DATA_ROOT` — because it is the same pointer, and the
   * chart gives every container of a Pod the same two values so that only the pack differs
   * (ADR-007 item 6). What `node` reads out of it is a laboratory's identifier set, which MCP does
   * not serve (SUP-1246); the Clinic's notes it still reaches only through `records-mcp`.
   */
  readonly datasetDirectory: string | null;
  /**
   * The typed study brief out of the signed pack, or `null` in a deployment that asks nothing.
   *
   * Unparsed here on purpose: `PharmaAgentService` owns its shape, and the pack schema has no
   * business re-declaring a document another package validates.
   */
  readonly study: Record<string, unknown> | null;
  /** A study brief read from a file instead — development and the suites (SUP-1248). */
  readonly studyBriefFile: string | null;
  /** What drives the opening act on a real deployment (`CohortDriverService`). */
  readonly driver: DriverConfig;
  /**
   * The attribute classes this organization's **signed** entity set declares.
   *
   * Read from the policy set rather than from the environment because the Cedar
   * policies are written against these very entities, so the egress gateway's
   * vocabulary and the boundary engine agree by construction
   * (`apps/node/src/agent/vocabulary.ts`).
   */
  readonly attributeClasses: readonly string[];
}

/**
 * How long the opening act waits for a deployment to appear, and how often it looks.
 *
 * A deployment that is not serving yet is a retry; the deadline is what keeps the retry from being
 * forever, and it bounds the handshake retries too — a refusal the environment produced is asked
 * again inside the same window (`CohortDriverService`, SUP-1279). Nothing re-arms the act past it,
 * so the window has to be long enough for a human to publish the cluster spaces of one recording:
 * SUP-1252 stands up five deployments across two clouds, which is why the default is half an hour
 * and not the ten minutes a two-node stand needed. The cost of the wait is one HTTPS GET per host
 * per interval, and a Pod is ready on `/healthz` throughout.
 *
 * `exchangeTimeoutMs` is the same window for a handshake made **mid-arc** — the laboratory leg and
 * the one a cohort result travels back over — and it is shorter on purpose. By then every
 * deployment of the arc has been handshaked at least once, so what is being waited out is a
 * transient inside the cluster and not a human publishing a space: on `cohort-dev` a `pin.transport`
 * refusal mid-run cleared in minutes while the same endpoint answered 200 from outside throughout
 * (SUP-1285). Short also because something is waiting on this one — the next laboratory of the pack,
 * and a sponsor's screen that shows nothing until the result arrives — where the opening act keeps
 * nobody waiting but itself.
 *
 * `autostart: false` is for the suites, which drive the act by hand so they can assert on its
 * outcome.
 */
/** The two halves of the rails sidecar: what it reads, and where it answers. */
/**
 * How long a node waits for the rails sidecar to say which library version it
 * runs before refusing to start, where nothing names a deadline.
 *
 * Exported so `GuardrailsService` reads the same number this module gives a
 * configuration built from the environment: two copies of it would be two answers
 * to "how long does a cold Pod have" (CTO review of #116).
 */
export const DEFAULT_GUARDRAILS_START_TIMEOUT_MS = 120_000;

export interface GuardrailsLocation {
  /** The mounted rails configuration, hashed at start-up against the signed value. */
  readonly directory: string;
  /** The sidecar's loopback origin inside this Pod, e.g. `http://127.0.0.1:8083`. */
  readonly url: string;
  /**
   * How long the node waits for the sidecar to say which library version it runs
   * before refusing to start (ADR-010 §8a, closed by SUP-1384).
   *
   * There is a window to wait out rather than a fact to read once: the two
   * containers start together, and the sidecar's own start-up was measured at 4 s
   * on the CPU the listing gives it and 22 s at a tenth of it (Q22). The default
   * is an order of magnitude above the measured figure because the cost of
   * waiting is a few seconds of a Pod coming up and the cost of giving up early
   * is a node that will not start.
   *
   * Absent in a configuration that was built in a test:
   * `DEFAULT_GUARDRAILS_START_TIMEOUT_MS` applies.
   */
  readonly startTimeoutMs?: number;
}

export interface DriverConfig {
  readonly autostart: boolean;
  readonly readinessIntervalMs: number;
  readonly readinessTimeoutMs: number;
  readonly exchangeTimeoutMs: number;
}

export const NODE_CONFIG = Symbol('NODE_CONFIG');

export class NodeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NodeConfigError';
  }
}

/**
 * Read the pack, verify the officer's signature over its trust section, and only
 * then read the boundary half out of it.
 *
 * The order is the point: `TrustStore.load` refuses a pack that is unsigned,
 * signed by the wrong officer or edited after signing, so by the time the
 * boundary section is parsed it is covered by a signature this deployment
 * accepts. A node refuses to start otherwise — there is no degraded mode.
 */
export async function loadNodeConfig(env: NodeJS.ProcessEnv = process.env): Promise<NodeConfig> {
  const packFile = required(env, 'COHORT_PACK_FILE');
  const raw: unknown = JSON.parse(await readFile(packFile, 'utf8'));
  const officerKid = env.COHORT_OFFICER_KID;
  const trust = await TrustStore.load(raw, officerKid ? { expectedOfficerKid: officerKid } : {});

  const parsed = organizationPackSchema.safeParse(raw);
  if (!parsed.success) {
    throw new NodeConfigError(
      `${packFile} is signed but its boundary section does not match the published schema:\n${parsed.error.issues
        .map((issue) => `  - ${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('\n')}`,
    );
  }
  const pack = parsed.data;
  if (pack.organization !== trust.organization) {
    throw new NodeConfigError(`${packFile} names "${pack.organization}" outside its signed trust section`);
  }

  return {
    trust,
    boundary: pack.trust.boundary,
    model: pack.trust.model ?? null,
    modelApiKey: pack.credentials?.modelApiKey ?? null,
    guardrails: guardrailsLocationOf(env),
    identityProvider: pack.trust.identityProvider ?? null,
    oidcClientSecret: pack.credentials?.oidcClientSecret ?? null,
    stateKey: pack.credentials?.stateKey ?? null,
    recordsMcpUrl: env.COHORT_RECORDS_MCP_URL ?? null,
    datasetDirectory: datasetDirectoryOf(env, pack.trust.boundary.datasetId ?? null),
    study: (pack.trust.study as Record<string, unknown> | undefined) ?? null,
    studyBriefFile: env.COHORT_STUDY_BRIEF ?? null,
    driver: {
      autostart: env.COHORT_DRIVER_AUTOSTART !== 'false',
      readinessIntervalMs: integer(env.COHORT_DRIVER_INTERVAL_MS, 5_000, 'COHORT_DRIVER_INTERVAL_MS'),
      readinessTimeoutMs: integer(env.COHORT_DRIVER_TIMEOUT_MS, 30 * 60_000, 'COHORT_DRIVER_TIMEOUT_MS'),
      exchangeTimeoutMs: integer(
        env.COHORT_DRIVER_EXCHANGE_TIMEOUT_MS,
        2 * 60_000,
        'COHORT_DRIVER_EXCHANGE_TIMEOUT_MS',
      ),
    },
    attributeClasses: await readAttributeClasses(required(env, 'COHORT_POLICY_DIR')),
    organization: pack.organization,
    officer: pack.officer,
    packDocument: raw,
    hostname: required(env, 'COHORT_HOSTNAME'),
    instance: env.COHORT_INSTANCE ?? 'i-01',
    policyDirectory: required(env, 'COHORT_POLICY_DIR'),
    port: integer(env.NODE_PORT, 8081, 'NODE_PORT'),
    sessionId: env.COHORT_SESSION_ID ?? `s-${pack.organization}`,
    receiptsDirectory: required(env, 'COHORT_RECEIPTS_DIR'),
    stateDirectory: env.COHORT_STATE_DIR ?? null,
  };
}

/**
 * The attribute classes out of `entities.json`.
 *
 * `BoundaryService` verifies the officer's signature over the same directory at
 * start-up and a node refuses to start when it does not hold, so by the time any
 * of this is used the file it came from is signed. Read here as JSON rather than
 * through the Cedar engine because the configuration is needed before the engine
 * is built, and a malformed entity set fails the engine's own load a moment later
 * with a far better message than this could give.
 */
async function readAttributeClasses(policyDirectory: string): Promise<string[]> {
  const path = `${policyDirectory}/entities.json`;
  let entities: unknown;
  try {
    entities = JSON.parse(await readFile(path, 'utf8'));
  } catch (cause) {
    throw new NodeConfigError(`${path} cannot be read: ${(cause as Error).message}`);
  }
  if (!Array.isArray(entities)) throw new NodeConfigError(`${path} must be a Cedar entity array`);
  return attributeClassesOf(entities);
}

/**
 * The rails sidecar, from the two values the chart gives every Pod.
 *
 * The loopback check is here rather than only in the sidecar: the node is what
 * hands the sidecar an address to call back on, and a relay URL pointing off
 * localhost would be this Pod reaching the network from the one container that
 * must never do so (architecture 1.1). A node refuses to start on it rather than
 * discovering it on the first completion.
 */
function guardrailsLocationOf(env: NodeJS.ProcessEnv): GuardrailsLocation | null {
  const directory = env.COHORT_GUARDRAILS_DIR;
  const url = env.COHORT_GUARDRAILS_URL;
  if (!directory && !url) return null;
  if (!directory || !url) {
    throw new NodeConfigError(
      'COHORT_GUARDRAILS_DIR and COHORT_GUARDRAILS_URL come as a pair: a mounted rails configuration ' +
        'with no sidecar runs no rails, and a sidecar with no configuration serves none',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new NodeConfigError(`COHORT_GUARDRAILS_URL is not a URL: ${url}`);
  }
  if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
    throw new NodeConfigError(`COHORT_GUARDRAILS_URL must be http:// on 127.0.0.1, got ${url}`);
  }
  return {
    directory,
    url,
    startTimeoutMs: integer(
      env.COHORT_GUARDRAILS_START_TIMEOUT_MS,
      DEFAULT_GUARDRAILS_START_TIMEOUT_MS,
      'COHORT_GUARDRAILS_START_TIMEOUT_MS',
    ),
  };
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new NodeConfigError(`${name} is required; the node does not start without it`);
  return value;
}

function integer(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0)
    throw new NodeConfigError(`${name} must be a non-negative integer, got ${raw}`);
  return value;
}

/**
 * Where this organization's dataset lives inside the image.
 *
 * The same resolution `records-mcp` makes, including the check on the id: a dataset id is a
 * boundary token, and `join` *normalises* `..` rather than refusing it, so the pattern is what
 * keeps a pointer inside the corpus root and not the path arithmetic. The two components have to
 * agree about which packs are acceptable, or one would serve a dataset the other refuses.
 */
function datasetDirectoryOf(env: NodeJS.ProcessEnv, datasetId: string | null): string | null {
  const explicit = env.COHORT_DATASET_DIR;
  if (explicit !== undefined && explicit !== '') return explicit;
  const dataRoot = env.COHORT_DATA_ROOT;
  if (datasetId === null || dataRoot === undefined || dataRoot === '') return null;
  if (!/^[a-z0-9][a-z0-9._:-]{0,63}$/.test(datasetId)) {
    throw new NodeConfigError(`the pack names a dataset this node will not look for: ${datasetId}`);
  }
  return join(dataRoot, datasetId);
}
