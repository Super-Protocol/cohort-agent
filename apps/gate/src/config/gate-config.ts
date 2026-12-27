/**
 * The gate's configuration, all of it from the environment the chart renders.
 *
 * Everything organization-specific lives in the signed pack (ADR-007 item 6); what is here is
 * where to find that pack, who this node is, and where `node` listens. A missing value is a
 * startup failure, never a default: a gate that guessed its own hostname would publish an
 * identity document nobody can bind to its evidence.
 */
export interface GateConfig {
  port: number;
  /**
   * This node's evidence hostname — the host its Deployment Evidence is published on, and the
   * `calleeHost` every handshake proof is bound to.
   */
  hostname: string;
  /** Path to the signed organization pack, mounted from the Secret. */
  packFile: string;
  /** When set, the only privacy officer whose signature this node accepts. */
  officerKid?: string;
  /** Where `node` listens. It binds to localhost, so this is never a public address. */
  nodeUrl: string;
  nonceTtlMs: number;
  sessionTtlMs: number;
}

export class GateConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GateConfigError';
  }
}

export function loadGateConfig(env: NodeJS.ProcessEnv = process.env): GateConfig {
  const config: GateConfig = {
    port: integer(env.GATE_PORT, 8080, 'GATE_PORT'),
    // The node's own SPIFFE id and evidence digest are deliberately absent: they belong to the
    // identity document `node` signs, and the digest has to come from the Secret-mounted pack —
    // an env value in the Deployment spec is part of what that digest covers.
    hostname: required(env, 'COHORT_HOSTNAME'),
    packFile: required(env, 'COHORT_PACK_FILE'),
    nodeUrl: env.COHORT_NODE_URL ?? 'http://127.0.0.1:8081',
    nonceTtlMs: integer(env.COHORT_NONCE_TTL_MS, 60_000, 'COHORT_NONCE_TTL_MS'),
    sessionTtlMs: integer(env.COHORT_SESSION_TTL_MS, 15 * 60_000, 'COHORT_SESSION_TTL_MS'),
  };
  if (env.COHORT_OFFICER_KID) config.officerKid = env.COHORT_OFFICER_KID;
  return config;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new GateConfigError(`${name} is required; the gate does not start without it`);
  return value;
}

function integer(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new GateConfigError(`${name} must be a positive integer, got ${raw}`);
  }
  return value;
}
