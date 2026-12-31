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
  /**
   * The origin a browser reaches this console on, as the chart renders it.
   *
   * The OIDC redirect is built from it — `<publicUrl>/auth/callback` — and it
   * cannot be derived from the request: a `Host` header is the caller's claim, and
   * a redirect URI the provider accepts is a value somebody registered. Absent on
   * a deployment with no identity provider, which needs no redirect at all.
   */
  publicUrl?: string;
  /**
   * Where the organization pack is mounted in **this** container.
   *
   * The dashboard reads exactly one field out of it — `credentials.oidcClientSecret`
   * — because it is the confidential OIDC client and the node is not (ADR-010
   * §1.3). It does not verify the officer's signature over `trust`: the signed
   * half is the node's to enforce, and a second verifier of the same signature
   * would be a second answer to one question.
   */
  packFile?: string;
  /**
   * Whether the session cookie carries `Secure`. Absent is secure.
   *
   * Only `COHORT_INSECURE_COOKIES=true` takes it off, and only a suite driving
   * the real server over loopback sets that: there is no TLS there to be secure
   * over, and a browser refuses to store a `Secure` cookie from `http://`. The
   * default is the deployment's, which is served over TLS, and the spelling is
   * deliberately the awkward one — a value named `insecure` is a value a reviewer
   * notices in a chart.
   */
  secureCookies?: boolean;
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
    ...(env.COHORT_CONSOLE_PUBLIC_URL ? { publicUrl: origin(env.COHORT_CONSOLE_PUBLIC_URL) } : {}),
    ...(env.COHORT_PACK_FILE ? { packFile: env.COHORT_PACK_FILE } : {}),
    secureCookies: env.COHORT_INSECURE_COOKIES !== 'true',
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

/** The origin of a URL, with any path, query or fragment taken off it. */
function origin(candidate: string): string {
  try {
    return new URL(candidate).origin;
  } catch {
    throw new DashboardConfigError(`COHORT_CONSOLE_PUBLIC_URL holds "${candidate}", which is not a URL`);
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
