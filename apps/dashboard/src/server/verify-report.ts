import type { VerifyLine } from '@/lib/session';
import type { DashboardConfig } from './config';

/**
 * What `cohort-agent verify --json` concluded, as this dashboard reads it.
 *
 * ## Why the verdict is read and not run here
 *
 * The screen's own claim is that the bundle was checked "on a machine that was
 * not part of the session and trusts nothing in it except the pinned roots". A
 * verdict computed by the dashboard container — which shares a Pod, a filesystem
 * and a lifetime with the node that wrote the receipts — would make that line
 * false on the one screen whose whole job is not being taken on trust.
 *
 * It is also not available: `apps/verify` is the only package allowed to depend
 * on the BUSL-1.1 attestation packages (ADR-002, SUP-1260), and CI fails the
 * build if either reaches the production closure of a service image —
 * `@cohort-agent/dashboard` is on that list
 * (`.github/scripts/check-busl-closure.sh`).
 *
 * So the report is produced by a run **outside this deployment** — the recording
 * host, CI, an auditor's laptop — and handed to the container as a file or a URL:
 *
 * ```bash
 * cohort-agent verify <bundle> --trust <anchor> --json > verify.json
 * ```
 *
 * The screen renders the verdict, the ten steps and the transcript out of it, and
 * says where it was checked. The report carries the transcript in both the CLI's
 * forms — `camera`, folded to the frame, and `lines`, every finding in full — and
 * which one a screen shows is a decision made here rather than a fold computed
 * here: the fold rules live in `apps/verify` with the rest of the package the
 * BUSL closure keeps out of this image (SUP-1339). The bundle itself is served
 * from the node, so a reader who does not want to take *this* report on trust
 * runs the same command.
 */
export interface VerifyReportRead {
  verdict: 'VERIFIED' | 'INCOMPLETE' | 'NOT VERIFIED';
  /** The CLI's own step ids and their outcome, in the order it ran them. */
  checks: { id: string; state: 'pass' | 'fail' | 'unproven' | 'pending' }[];
  /**
   * The transcript the screen shows: the camera form, as the CLI folded it.
   *
   * At most 24 lines of 100 characters, enumerations folded whole to the line
   * their step wrote for the set — the form the CLI prints to a terminal, and the
   * only one that fits the 1080 frame the closing shot is filmed in (SUP-1339).
   */
  transcript: VerifyLine[];
  /**
   * The same run with nothing abridged: every finding, every value in full.
   *
   * What `--verbose` prints and what a reader copying a digest out of the report
   * needs, so the screen offers it behind one action rather than dropping it.
   */
  everyFinding: VerifyLine[];
  /**
   * Whether `transcript` is the camera form, or the long one standing in for it.
   *
   * `false` for a report from a CLI older than SUP-1339, which carried `lines`
   * alone: the fold rules are `apps/verify`'s and this container cannot apply
   * them (see above), so the only honest thing left is to show the long form and
   * say that is what it is.
   */
  cameraForm: boolean;
  /** Where the officer keys and pinned roots were checked against. */
  anchor: string;
  /** The bundle the run was given, as the command named it. */
  bundlePath: string;
  /** Signed spans in the bundle, and the nodes that wrote them. */
  counts: { receipts: number; nodes: number };
  sessionId: string;
}

/**
 * Reads the report the chart gave this container, or `null`.
 *
 * `null` is "no run has been handed to this deployment", which is the state of a
 * session nobody has checked yet — and the Receipts view says exactly that rather
 * than drawing a verdict nobody produced.
 */
export async function readVerifyReport(
  config: DashboardConfig,
  fetcher: typeof fetch,
  readFile: (path: string) => Promise<string> = defaultReadFile,
): Promise<VerifyReportRead | null> {
  const raw = await rawReport(config, fetcher, readFile);
  if (raw === null) return null;
  return reportOf(raw);
}

async function rawReport(
  config: DashboardConfig,
  fetcher: typeof fetch,
  readFile: (path: string) => Promise<string>,
): Promise<unknown | null> {
  if (config.verifyReportPath !== undefined) {
    try {
      return JSON.parse(await readFile(config.verifyReportPath));
    } catch {
      return null;
    }
  }
  if (config.verifyReportUrl === undefined) return null;
  try {
    const response = await fetcher(config.verifyReportUrl, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(config.requestTimeoutMs),
      cache: 'no-store',
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * The CLI's report, as the screen needs it.
 *
 * Read defensively and never completed: the shape is `VerifyReport` in
 * `apps/verify/src/verify/report.ts` plus the two transcripts the renderer adds,
 * and a report missing a field it should have is read as no report at all rather
 * than as a verdict with a hole in it.
 *
 * Three mappings are decisions rather than renamings:
 *
 * - `camera` is the transcript, and `lines` is only the fallback. Both are the
 *   CLI's, because the fold is the CLI's: a report that carries `camera` is read
 *   by a screen that renders it, and a report from a CLI older than SUP-1339 is
 *   shown as the long transcript it is, with `cameraForm` false so the screen can
 *   say so. Reading `lines` and calling it the camera form is the one thing this
 *   function must not do — it is how 60 lines ended up in a 24-line frame.
 *
 * - `FAILED` is the screen's `NOT VERIFIED`. The CLI's word is the exit code's;
 *   the screen's is the design's (SUP-1309), and all three verdicts keep their
 *   own tone and their own sentence.
 * - `missing` and `not-proven` are both `unproven` on screen. They are different
 *   facts — a defect of the bundle against a clause this run could not reach —
 *   and the verdict word is what tells them apart: a missing part makes the run
 *   INCOMPLETE, while a not-proven clause leaves it VERIFIED. The check list has
 *   four states and the design gives `unproven` to "could not be checked either
 *   way", which is what both of them are at the level of one step.
 */
export function reportOf(raw: unknown): VerifyReportRead | null {
  if (raw === null || typeof raw !== 'object') return null;
  const report = raw as {
    verdict?: unknown;
    steps?: { id?: unknown; status?: unknown }[];
    lines?: { kind?: unknown; text?: unknown; tone?: unknown }[];
    camera?: { kind?: unknown; text?: unknown; tone?: unknown }[];
    trustAnchor?: unknown;
    bundleDir?: unknown;
    spans?: unknown;
    participants?: unknown;
    sessionId?: unknown;
  };
  const verdict = VERDICTS[String(report.verdict)];
  if (verdict === undefined || !Array.isArray(report.steps)) return null;

  const everyFinding = transcriptOf(report.lines);
  const cameraForm = Array.isArray(report.camera);

  return {
    verdict,
    checks: report.steps.flatMap((step) =>
      typeof step.id === 'string' ? [{ id: step.id, state: STATES[String(step.status)] ?? 'pending' }] : [],
    ),
    transcript: cameraForm ? transcriptOf(report.camera) : everyFinding,
    everyFinding,
    cameraForm,
    anchor: typeof report.trustAnchor === 'string' ? report.trustAnchor : '',
    bundlePath: typeof report.bundleDir === 'string' ? report.bundleDir : '',
    counts: {
      receipts: typeof report.spans === 'number' ? report.spans : 0,
      nodes: Array.isArray(report.participants) ? report.participants.length : 0,
    },
    sessionId: typeof report.sessionId === 'string' ? report.sessionId : '',
  };
}

/** One classified line per entry the CLI wrote, and nothing this container composed. */
function transcriptOf(lines: { kind?: unknown; text?: unknown; tone?: unknown }[] | undefined): VerifyLine[] {
  return (lines ?? []).flatMap((line) =>
    typeof line.text === 'string' && isKind(line.kind)
      ? [{ kind: line.kind, text: line.text, ...(isTone(line.tone) ? { tone: line.tone } : {}) }]
      : [],
  );
}

const VERDICTS: Record<string, VerifyReportRead['verdict'] | undefined> = {
  VERIFIED: 'VERIFIED',
  INCOMPLETE: 'INCOMPLETE',
  FAILED: 'NOT VERIFIED',
};

const STATES: Record<string, VerifyReportRead['checks'][number]['state'] | undefined> = {
  ok: 'pass',
  failed: 'fail',
  missing: 'unproven',
  'not-proven': 'unproven',
};

const KINDS = new Set(['ok', 'warn', 'fail', 'dim', 'headline']);
const TONES = new Set(['ok', 'warn', 'fail']);

function isKind(value: unknown): value is VerifyLine['kind'] {
  return typeof value === 'string' && KINDS.has(value);
}

function isTone(value: unknown): value is NonNullable<VerifyLine['tone']> {
  return typeof value === 'string' && TONES.has(value);
}

async function defaultReadFile(path: string): Promise<string> {
  const { readFile } = await import('node:fs/promises');
  return readFile(path, 'utf8');
}
