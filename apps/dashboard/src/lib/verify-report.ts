import type { VerifyLine } from '@/lib/session';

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
 * host, CI, an auditor's laptop:
 *
 * ```bash
 * cohort-agent verify <bundle> --trust <anchor> --json > verify.json
 * ```
 *
 * and reaches the screen one of two ways: a file or a URL the chart handed the
 * container (`src/server/verify-report.ts`), or a reader loading that JSON into
 * the browser on the Receipts screen (SUP-1355). The second is the one the film
 * takes, because it needs no redeploy between the session ending and the verdict
 * appearing — which is why the **matching** below is part of this module rather
 * than of either caller: a report is a verdict over one bundle, and the screen
 * has to refuse one that read somebody else's.
 *
 * The screen renders the verdict, the ten steps and the transcript out of it, and
 * says where it was checked. The report carries the transcript in both the CLI's
 * forms — `camera`, folded to the frame, and `lines`, every finding in full — and
 * which one a screen shows is a decision made here rather than a fold computed
 * here: the fold rules live in `apps/verify` with the rest of the package the
 * BUSL closure keeps out of this image (SUP-1339). The bundle itself is served
 * from the node, so a reader who does not want to take *this* report on trust
 * runs the same command.
 *
 * This module is in `src/lib` rather than `src/server` because both of those
 * callers need it: the browser parses and matches a loaded report with exactly
 * the code the server parses a mounted one with, and a second reading of the same
 * JSON shaped for the client is how two surfaces come to disagree about one
 * report. `src/server/verify-report.ts` is the file reading and the fetching, and
 * nothing else.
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
  /**
   * The window of the bundle the run read, as its manifest names it.
   *
   * Absent on a report from a CLI that did not carry the two instants, in which
   * case the screen checks what it has and says nothing about what it does not.
   */
  window?: { startedAt: string; endedAt: string };
  /**
   * The organizations the run anchored, as the bundle manifest names them.
   *
   * An anchor in this application is a directory of `<organization>/pack.json`
   * (`apps/verify/src/verify/anchor.ts`), one per participant, so these names
   * *are* what the run was anchored to — which is what makes them the thing a
   * screen can check a loaded report against.
   */
  organizations: string[];
}

/**
 * The session a loaded report has to be a verdict over, as this node serves it.
 *
 * Both facts come from the node and neither is composed here: the session id is
 * the name the node gave the session it is running, and the organizations are the
 * ones its own published bundle manifest carries. A report is checked against
 * these two and against nothing else — the trust anchor's *path* says whose
 * machine the run happened on and cannot be compared with anything this node
 * holds, so the screen prints it rather than pretending to check it.
 */
export interface SessionUnderVerify {
  sessionId: string;
  participants: readonly string[];
  /**
   * When this node's own receipts begin, out of the same manifest field the report
   * reads its window from. Empty where the node publishes no bundle.
   */
  startedAt: string;
}

/**
 * Why a loaded report is not a verdict over the session on screen.
 *
 * A code and the two sides of the comparison, rather than a sentence: the words
 * belong in `src/copy/product.ts` with every other word a reader sees, and
 * `refusalOf` in `src/lib/product/compose.ts` turns one of these into the line
 * the screen shows.
 */
export interface ReportRefusal {
  reason: 'not-a-report' | 'other-session' | 'other-anchor' | 'other-run' | 'no-bundle';
  /** What the report says, where the two disagree. */
  theirs?: string;
  /** What this node says. */
  ours?: string;
}

export type ReportMatch = { report: VerifyReportRead } | { refused: ReportRefusal };

/**
 * A report a reader loaded, matched against the session this node is serving.
 *
 * Two questions, and a report that cannot answer both is refused rather than
 * rendered. They are the two the screen would otherwise be asserting on the
 * reader's behalf:
 *
 * - **Is this a verdict over this session?** The report names the session it
 *   read. Session ids are *names* — `s-clinic` is what a node with no
 *   `COHORT_SESSION_ID` calls its session — so a report from a different
 *   deployment of the same chart is caught by the second question and not by
 *   this one.
 * - **Does the bundle it read carry this node's receipts?** The anchor is
 *   per-organization, so the organizations the report names are what it was
 *   anchored to; every organization this node's own bundle carries has to be
 *   among them. A node publishes its own receipts and a recording merges every
 *   node's, so this is containment and not equality: a verdict over the merged
 *   bundle of five organizations is exactly the verdict this screen wants, and
 *   one over a cohort this node was not in is not a verdict about anything on it.
 * - **Was this node's first receipt inside the run's bundle?** The report carries
 *   the window of the bundle it read, and this node carries the instant its own
 *   receipts begin — both out of the same manifest field. A run whose bundle had
 *   closed before this node wrote anything did not read any of these receipts,
 *   whatever it is called. That is the check that survives a redeploy: a session
 *   id is a *name*, `s-clinic` is what every deployment of this chart calls its
 *   session, and the organizations do not change either — so without it, a tab
 *   left open across a redeploy would keep yesterday's VERIFIED over today's
 *   unchecked receipts, which is the one failure this screen exists to prevent.
 *   Merged bundles still pass, because a window over five nodes contains each
 *   node's own; a report from a CLI that carried no window is checked on the two
 *   facts above and the screen says nothing about the one it does not have.
 *
 * It deliberately does **not** ask whether the report is recent, whether its span
 * count matches the receipt list, or whether the anchor is one this node approves
 * of. The first two are false the moment a session writes one more receipt than
 * the run read, and the third is not a question a node can answer: the whole
 * point of the anchor is that the *reader* chose it.
 */
export function matchReport(raw: unknown, session: SessionUnderVerify): ReportMatch {
  const report = reportOf(raw);
  if (report === null) return { refused: { reason: 'not-a-report' } };
  if (report.sessionId !== session.sessionId) {
    return { refused: { reason: 'other-session', theirs: report.sessionId, ours: session.sessionId } };
  }
  if (session.participants.length === 0) return { refused: { reason: 'no-bundle' } };
  const anchored = new Set(report.organizations);
  if (session.participants.some((participant) => !anchored.has(participant))) {
    return {
      refused: {
        reason: 'other-anchor',
        theirs: report.organizations.join(', '),
        ours: session.participants.join(', '),
      },
    };
  }
  if (!covers(report.window, session.startedAt)) {
    return {
      refused: {
        reason: 'other-run',
        theirs: `${report.window?.startedAt ?? ''} – ${report.window?.endedAt ?? ''}`,
        ours: session.startedAt,
      },
    };
  }
  return { report };
}

/**
 * Whether the bundle the run read was open when this node's receipts began.
 *
 * `true` for a report that carries no window or an unparseable one, and for a node
 * that serves no start: a check that cannot be made is not a check that failed,
 * and the other two still have to hold.
 */
function covers(window: VerifyReportRead['window'], startedAt: string): boolean {
  if (window === undefined || startedAt === '') return true;
  const [from, to, ours] = [window.startedAt, window.endedAt, startedAt].map((at) => Date.parse(at));
  if (Number.isNaN(from) || Number.isNaN(to) || Number.isNaN(ours)) return true;
  return from <= ours && ours <= to;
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
    startedAt?: unknown;
    endedAt?: unknown;
  };
  const verdict = VERDICTS.get(String(report.verdict));
  if (verdict === undefined || !Array.isArray(report.steps)) return null;

  const everyFinding = transcriptOf(report.lines);
  const cameraForm = Array.isArray(report.camera);
  const organizations = Array.isArray(report.participants)
    ? report.participants.filter((participant): participant is string => typeof participant === 'string')
    : [];

  return {
    verdict,
    checks: report.steps.flatMap((step) =>
      typeof step.id === 'string' ? [{ id: step.id, state: STATES.get(String(step.status)) ?? 'pending' }] : [],
    ),
    transcript: cameraForm ? transcriptOf(report.camera) : everyFinding,
    everyFinding,
    cameraForm,
    anchor: typeof report.trustAnchor === 'string' ? report.trustAnchor : '',
    bundlePath: typeof report.bundleDir === 'string' ? report.bundleDir : '',
    counts: {
      receipts: typeof report.spans === 'number' ? report.spans : 0,
      nodes: organizations.length,
    },
    sessionId: typeof report.sessionId === 'string' ? report.sessionId : '',
    ...(typeof report.startedAt === 'string' && typeof report.endedAt === 'string'
      ? { window: { startedAt: report.startedAt, endedAt: report.endedAt } }
      : {}),
    organizations,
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

/**
 * Maps rather than object literals, because the keys come from a file a reader
 * chose: `{"verdict":"constructor"}` indexes an object literal to `Object`'s own
 * constructor, which is not `undefined` and would pass the guard above as a
 * verdict with no word (`"toString"`, `"__proto__"` and the rest likewise).
 */
const VERDICTS = new Map<string, VerifyReportRead['verdict']>([
  ['VERIFIED', 'VERIFIED'],
  ['INCOMPLETE', 'INCOMPLETE'],
  ['FAILED', 'NOT VERIFIED'],
]);

const STATES = new Map<string, VerifyReportRead['checks'][number]['state']>([
  ['ok', 'pass'],
  ['failed', 'fail'],
  ['missing', 'unproven'],
  ['not-proven', 'unproven'],
]);

const KINDS = new Set(['ok', 'warn', 'fail', 'dim', 'headline']);
const TONES = new Set(['ok', 'warn', 'fail']);

function isKind(value: unknown): value is VerifyLine['kind'] {
  return typeof value === 'string' && KINDS.has(value);
}

function isTone(value: unknown): value is NonNullable<VerifyLine['tone']> {
  return typeof value === 'string' && TONES.has(value);
}
