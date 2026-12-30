/**
 * Where the dashboard reads its state from. All of it from the environment the
 * chart renders, none of it baked into the image (ADR-007 item 5).
 *
 * The dashboard is a container of a node's Pod: it reads its own node over
 * localhost, and the other organizations over their public status pages. It has
 * no database, no cache and no write path — the only thing it can do is read.
 */
export interface DashboardConfig {
  /** The node of this Pod. Localhost, like everything else that talks to it. */
  nodeUrl: string;
  /**
   * The gate of this Pod, for the half of the verdicts the node does not have.
   *
   * A caller the gate blocked never reaches the node — that is the point of the
   * refusal — so the organization's own inbound verifications are the gate's and
   * only the gate's. Without this, the board of an organization that was *called*
   * rather than calling would have no card for the caller.
   */
  gateUrl: string;
  /** Public status pages of the other organizations on the board. */
  peerStatusUrls: string[];
  /** Hostnames in the order the organizations should appear on screen. */
  order: string[];
  /**
   * Where the `cohort-agent verify --json` report of this session is, if there
   * is one. A path the chart mounts, or a URL it can be read from.
   *
   * The dashboard does not run `verify` itself, for two reasons in
   * `src/server/verify-report.ts`: the screen's claim is that the bundle was
   * checked on a machine that was not part of the session, and `apps/verify` is
   * the only package allowed to carry the BUSL-1.1 attestation code. Absent on a
   * deployment nobody has checked yet, and the screen says so.
   */
  verifyReportPath?: string;
  verifyReportUrl?: string;
  /** How often the node is read. The board is as live as this. */
  pollIntervalMs: number;
  /** How long a read may take before the node counts as unreachable. */
  requestTimeoutMs: number;
}

export class DashboardConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DashboardConfigError';
  }
}

export function loadDashboardConfig(env: NodeJS.ProcessEnv = process.env): DashboardConfig {
  return {
    nodeUrl: env.COHORT_NODE_URL ?? 'http://127.0.0.1:8081',
    gateUrl: env.COHORT_GATE_URL ?? 'http://127.0.0.1:8080',
    peerStatusUrls: urls(env.COHORT_PEER_STATUS_URLS),
    order: list(env.COHORT_BOARD_ORDER),
    ...(env.COHORT_VERIFY_REPORT_PATH ? { verifyReportPath: env.COHORT_VERIFY_REPORT_PATH } : {}),
    ...(env.COHORT_VERIFY_REPORT_URL ? { verifyReportUrl: url(env.COHORT_VERIFY_REPORT_URL) } : {}),
    pollIntervalMs: integer(env.COHORT_BOARD_POLL_MS, 1_000, 'COHORT_BOARD_POLL_MS'),
    requestTimeoutMs: integer(env.COHORT_BOARD_TIMEOUT_MS, 2_000, 'COHORT_BOARD_TIMEOUT_MS'),
  };
}

function list(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === '') return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function url(candidate: string): string {
  try {
    return new URL(candidate).toString();
  } catch {
    throw new DashboardConfigError(`COHORT_VERIFY_REPORT_URL holds "${candidate}", which is not a URL`);
  }
}

function urls(raw: string | undefined): string[] {
  return list(raw).map((candidate) => {
    try {
      return new URL(candidate).toString();
    } catch {
      throw new DashboardConfigError(`COHORT_PEER_STATUS_URLS holds "${candidate}", which is not a URL`);
    }
  });
}

function integer(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new DashboardConfigError(`${name} must be a positive integer, got ${raw}`);
  }
  return value;
}
