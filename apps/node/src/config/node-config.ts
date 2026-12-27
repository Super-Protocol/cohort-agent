import { readFile } from 'node:fs/promises';

import { type PackPeer, TrustStore } from '@cohort-agent/peer-attestation';
import { type OrganizationPack, organizationPackSchema, type PackBoundary } from '@cohort-agent/schemas';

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
  /** Roots, peers and approved digests, from the pack the officer signed. */
  readonly trust: TrustStore;
  /** The boundary half of the same signed trust section. */
  readonly boundary: PackBoundary;
  /**
   * The approved peers, by organization. `TrustStore` is keyed by hostname
   * because that is what a verification starts from; an outbound handshake
   * starts from "talk to the Clinic", so the node keeps the same signed list in
   * the other direction rather than guessing a hostname from a name.
   */
  readonly peers: readonly PackPeer[];
  readonly organization: string;
  readonly officer: OrganizationPack['officer'];
  /** This node's evidence hostname, which is also its SPIFFE trust domain. */
  readonly hostname: string;
  readonly instance: string;
  readonly policyDirectory: string;
  readonly port: number;
  readonly sessionId: string;
  /** Directory the session's receipt store is written under (ADR-006). */
  readonly receiptsDirectory: string;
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
    peers: pack.trust.peers,
    organization: pack.organization,
    officer: pack.officer,
    hostname: required(env, 'COHORT_HOSTNAME'),
    instance: env.COHORT_INSTANCE ?? 'i-01',
    policyDirectory: required(env, 'COHORT_POLICY_DIR'),
    port: integer(env.NODE_PORT, 8081, 'NODE_PORT'),
    sessionId: env.COHORT_SESSION_ID ?? `s-${pack.organization}`,
    receiptsDirectory: required(env, 'COHORT_RECEIPTS_DIR'),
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
