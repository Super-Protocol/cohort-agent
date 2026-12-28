/**
 * What `verify` concluded, as a value rather than as printed text.
 *
 * Four statuses, and the difference between the last three is the whole point of the tool:
 *
 * - `ok` — a check that ran and holds.
 * - `failed` — a check that ran and does **not** hold. Something in the bundle is wrong.
 * - `missing` — a part the bundle has to carry and does not. A receipt that names a document, a
 *   participant with no spans file, an organization with no signed trust section: each is a
 *   **defect of the bundle**, not an unknown, and a reader cannot be asked to take the
 *   surrounding claims on trust because the evidence for them was left out.
 * - `not-proven` — a clause this run could not reach: the root quotes' TCB status, revocation
 *   lists, Super Protocol's measurement registry and Microsoft Azure Attestation need a network
 *   that `--collateral` turns on (SUP-1268), and the Confidential Router's signer binding is the
 *   one waiver the design grants and prints (ADR-001 item 6). Nothing a bundle could carry ends
 *   up here.
 *
 * Three verdicts follow, and each has its own exit code, because the first word and the exit code
 * are what a camera and a `verify … && echo ok` actually read:
 *
 * - **FAILED** (exit 1) — something was checked and came out wrong.
 * - **INCOMPLETE** (exit 3) — nothing is wrong with what is here, and what is here is not enough.
 *   A stripped bundle and a tampered one are different accusations and read differently.
 * - **VERIFIED** (exit 0) — every required part is present and every check over it holds, with a
 *   "not proven" section naming the clauses this run did not reach.
 *
 * On screen `failed` and `missing` share the `×` mark: both mean something is wrong with the
 * bundle, and the verdict word says which kind. `!` means "this was not checked" and nothing else
 * (the three marks are fixed by the visual language, SUP-1245).
 */
export type StepStatus = 'ok' | 'failed' | 'missing' | 'not-proven';

export type Verdict = 'VERIFIED' | 'INCOMPLETE' | 'FAILED';

/** The ten steps of ADR-006 decision 6, in the order they are checked and printed. */
export const STEP_IDS = [
  'manifest',
  'evidence',
  'identity',
  'signatures',
  'cedar',
  'passports',
  'messages',
  'psi',
  'model',
  'laboratories',
] as const;

export type StepId = (typeof STEP_IDS)[number];

export interface Finding {
  status: StepStatus;
  /** One line, as it is printed. Written for a reader, not for a parser. */
  line: string;
  /**
   * Whether this line belongs in the short form.
   *
   * The last scene of the storyboard is a terminal pane read from across a room, so the default
   * output is a digest: the facts the scene turns on, plus **every** failure, every missing part
   * and every "not proven" line, because none of those is ever abbreviated. `--verbose` prints
   * each of the hundreds of individual checks.
   */
  brief?: true;
  /** Anything a machine would rather have than the line. */
  detail?: Readonly<Record<string, unknown>>;
}

export interface StepResult {
  /** 1-based, as ADR-006 numbers them. */
  number: number;
  id: StepId;
  /** The step's own line on screen. */
  title: string;
  status: StepStatus;
  findings: Finding[];
}

export interface VerifyReport {
  verdict: Verdict;
  bundleDir: string;
  sessionId: string;
  participants: readonly string[];
  startedAt: string;
  endedAt: string;
  /** Whether the clauses that need Intel's collateral, the registry and MAA were attempted. */
  mode: 'offline' | 'online';
  /** Where the officer keys and pinned roots were checked against. */
  trustAnchor: string;
  steps: readonly StepResult[];
  /** Every `failed` line, flattened — what makes the verdict FAILED. */
  failures: readonly string[];
  /** Every `missing` line — what makes the verdict INCOMPLETE when nothing failed. */
  missing: readonly string[];
  /** Every `not-proven` line, flattened — the section the ADR insists on. */
  notProven: readonly string[];
  elapsedMs: number;
}

/** `0` VERIFIED, `1` FAILED, `3` INCOMPLETE. `2` belongs to the command, not to a bundle. */
export const EXIT_CODES: Readonly<Record<Verdict, number>> = Object.freeze({
  VERIFIED: 0,
  FAILED: 1,
  INCOMPLETE: 3,
});

/**
 * Collects the findings of one step.
 *
 * A step with no findings at all is `ok` and says what it found nothing of: a session with no
 * `psi.run` span has nothing to compare, and a step that silently printed `ok` over an empty set
 * would read as a check that passed. Each `pass`/`fail`/`missing`/`notProven` call is one line.
 */
export class StepRecorder {
  readonly findings: Finding[] = [];

  constructor(
    readonly number: number,
    readonly id: StepId,
    readonly title: string,
  ) {}

  pass(line: string, detail?: Readonly<Record<string, unknown>>): void {
    this.findings.push({ status: 'ok', line, ...(detail ? { detail } : {}) });
  }

  /** A pass the short form keeps: one of the facts the closing scene is about. */
  headline(line: string, detail?: Readonly<Record<string, unknown>>): void {
    this.findings.push({ status: 'ok', line, brief: true, ...(detail ? { detail } : {}) });
  }

  fail(line: string, detail?: Readonly<Record<string, unknown>>): void {
    this.findings.push({ status: 'failed', line, ...(detail ? { detail } : {}) });
  }

  /** A part the bundle has to carry and does not. The verdict cannot be VERIFIED. */
  missing(line: string, detail?: Readonly<Record<string, unknown>>): void {
    this.findings.push({ status: 'missing', line, ...(detail ? { detail } : {}) });
  }

  /** A clause this run could not reach: the network ones, and the printed waiver. */
  notProven(line: string, detail?: Readonly<Record<string, unknown>>): void {
    this.findings.push({ status: 'not-proven', line, ...(detail ? { detail } : {}) });
  }

  get status(): StepStatus {
    if (this.findings.some((finding) => finding.status === 'failed')) return 'failed';
    if (this.findings.some((finding) => finding.status === 'missing')) return 'missing';
    if (this.findings.some((finding) => finding.status === 'not-proven')) return 'not-proven';
    return 'ok';
  }

  result(): StepResult {
    return { number: this.number, id: this.id, title: this.title, status: this.status, findings: this.findings };
  }
}

export function reportOf(args: {
  bundleDir: string;
  sessionId: string;
  participants: readonly string[];
  startedAt: string;
  endedAt: string;
  mode: 'offline' | 'online';
  trustAnchor: string;
  steps: readonly StepResult[];
  elapsedMs: number;
}): VerifyReport {
  const findings = args.steps.flatMap((step) => step.findings);
  const linesOfStatus = (status: StepStatus): string[] =>
    findings.filter((finding) => finding.status === status).map((finding) => finding.line);
  const failures = linesOfStatus('failed');
  const missing = linesOfStatus('missing');
  return {
    verdict: failures.length > 0 ? 'FAILED' : missing.length > 0 ? 'INCOMPLETE' : 'VERIFIED',
    ...args,
    failures,
    missing,
    notProven: linesOfStatus('not-proven'),
  };
}
