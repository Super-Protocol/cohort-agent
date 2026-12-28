/**
 * What `verify` concluded, as a value rather than as printed text.
 *
 * Three statuses, and the difference between the last two is the whole point of the tool. `ok`
 * is a check that ran and holds. `failed` is a check that ran and does **not** hold. `not-proven`
 * is a check that could not run here — the bundle does not carry what it needs, or the clause
 * needs a network this run was told not to reach. ADR-006 decision 6 asks for exactly that
 * separation: "anything it cannot prove it prints as *not proven*, never as silence", and the
 * verdict is FAILED only when something was checked and came out wrong.
 *
 * So an offline run over a complete bundle is VERIFIED with a "not proven" section listing the
 * clauses that need Intel's collateral — which is the state the storyboard's last scene is in,
 * and saying VERIFIED there is not a claim about those clauses because they are printed.
 */
export type StepStatus = 'ok' | 'failed' | 'not-proven';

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
   * output is a digest: the facts the scene turns on, plus **every** failure and every "not
   * proven" line, because those are never abbreviated. `--verbose` prints each of the hundreds of
   * individual checks. A failure and an absence are always in both forms (SUP-1245).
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
  verdict: 'VERIFIED' | 'FAILED';
  bundleDir: string;
  sessionId: string;
  participants: readonly string[];
  startedAt: string;
  endedAt: string;
  /** Whether the clauses that need Intel's collateral, the registry and MAA were attempted. */
  mode: 'offline' | 'online';
  steps: readonly StepResult[];
  /** Every `failed` line, flattened — what makes the verdict FAILED. */
  failures: readonly string[];
  /** Every `not-proven` line, flattened — the section the ADR insists on. */
  notProven: readonly string[];
  elapsedMs: number;
}

/**
 * Collects the findings of one step.
 *
 * A step with no findings at all is `ok` and says what it found nothing of: a session with no
 * `psi.run` span has nothing to compare, and a step that silently printed `ok` over an empty set
 * would read as a check that passed. Each `pass`/`fail`/`absent` call is one printed line.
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

  /** The bundle does not carry what this check needs, or the clause needs the network. */
  absent(line: string, detail?: Readonly<Record<string, unknown>>): void {
    this.findings.push({ status: 'not-proven', line, ...(detail ? { detail } : {}) });
  }

  get status(): StepStatus {
    if (this.findings.some((finding) => finding.status === 'failed')) return 'failed';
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
  steps: readonly StepResult[];
  elapsedMs: number;
}): VerifyReport {
  const findings = args.steps.flatMap((step) => step.findings);
  const failures = findings.filter((finding) => finding.status === 'failed').map((finding) => finding.line);
  return {
    verdict: failures.length === 0 ? 'VERIFIED' : 'FAILED',
    ...args,
    failures,
    notProven: findings.filter((finding) => finding.status === 'not-proven').map((finding) => finding.line),
  };
}
