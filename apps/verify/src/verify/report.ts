import type { Enumeration } from './brief.js';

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
  /** One line, as `--verbose` prints it: every value in full. Written for a reader, not a parser. */
  line: string;
  /**
   * What the default form does with this finding.
   *
   * The last scene of the storyboard is a terminal pane filmed at 1920x1080, so the default form
   * is held to 24 lines of 100 characters (SUP-1287): the facts the scene turns on, plus **every**
   * failure, every missing part and every "not proven" reason, because none of those is ever
   * abbreviated away. The budget is met by saying the same thing in fewer words, never by
   * dropping a claim — so a finding may carry a second, shorter wording for the camera:
   *
   * - `undefined` — a pass is printed only by `--verbose`; anything else is printed in full.
   * - `true` — this line is camera-ready as it stands.
   * - a string — print this instead in the default form. The full line stays in `--verbose`.
   * - `false` — another finding's camera line carries this one's claim, so printing both would
   *   say it twice. Only a `not-proven` finding may do this: a failure and a missing part are
   *   never folded into somebody else's sentence.
   */
  brief?: true | string | false;
  /**
   * The fold this finding takes part in, where one camera line stands for several findings.
   *
   * The same key on both sides of the fold: on a `brief: false` finding it names the camera line
   * that carries its claim, and on the finding printing that line it names what it carries. Which
   * makes the fold a thing the suite checks rather than a thing a comment asserts — the carrier of
   * step 2's folded absence is written by step 3, and a bundle where step 3 never reached that node
   * used to take the folded claim off the frame with it (SUP-1289).
   */
  fold?: string;
  /**
   * The enumeration this finding is one instance of, where a step enumerates a set (SUP-1290).
   *
   * Two kinds of line share the pass block, and a frame that runs out has to tell them apart: a
   * single claim is a whole category of check, while these are instances of one. Saying which is
   * the step's job and not the renderer's — `abridged()` sees a string and a kind, and recognising
   * a pair-of-parties line by its text is exactly what this field exists to make unnecessary.
   */
  group?: Enumeration;
  /**
   * The one line that stands for this finding's whole enumeration, where the frame cannot hold it.
   *
   * Written by the step, over the set, and only once the set is known: `4 nodes, hardware-bound
   * signers, one digest 45ef61b52212` is not a claim the second node's line could have made. Every
   * member of the group carries it, so the fold does not depend on which of them is read.
   */
  collapsed?: string;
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
  /** Signed spans the bundle carries, over every node. The closing scene counts them out loud. */
  spans: number;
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

  /**
   * A pass the short form keeps: one of the facts the closing scene is about.
   *
   * `brief` is how that fact is put on camera when the full line is longer than a frame: the line
   * itself keeps every value, the camera wording says the same thing in the budget (SUP-1287).
   */
  headline(line: string, detail?: Readonly<Record<string, unknown>>, brief?: string, group?: Enumeration): void {
    this.findings.push({
      status: 'ok',
      line,
      brief: brief ?? true,
      ...(group === undefined ? {} : { group }),
      ...(detail ? { detail } : {}),
    });
  }

  /**
   * The line a whole enumeration folds to, for the frame that cannot hold its lines (SUP-1290).
   *
   * Said after the lines it stands for, because it is a claim about the set rather than about any
   * one of them — how many exchanges were replayed and how they came out is not knowable while the
   * second one is still being checked. A group whose step never collapses it is an enumeration the
   * frame cannot fold, and the frame then gives way the way it did before: a counted line.
   */
  collapse(group: Enumeration, collapsed: string): void {
    for (const finding of this.findings) if (finding.group === group) finding.collapsed = collapsed;
  }

  /**
   * A check that ran and does not hold.
   *
   * `brief` is the camera wording, the same way `headline` takes one: the line keeps every value in
   * full for `--verbose` and `--json`, and the frame gets the party's display name and 8-character
   * handles (SUP-1289). What a failure may **not** do is fold — there is no `false` here, because a
   * claim nobody printed is a claim this tool did not make, and the one kind of line that is never
   * allowed to go missing is the kind that says something is wrong.
   */
  fail(line: string, detail?: Readonly<Record<string, unknown>>, brief?: string): void {
    this.findings.push({
      status: 'failed',
      line,
      ...(brief === undefined ? {} : { brief }),
      ...(detail ? { detail } : {}),
    });
  }

  /** A part the bundle has to carry and does not. The verdict cannot be VERIFIED. `brief` as `fail`. */
  missing(line: string, detail?: Readonly<Record<string, unknown>>, brief?: string): void {
    this.findings.push({
      status: 'missing',
      line,
      ...(brief === undefined ? {} : { brief }),
      ...(detail ? { detail } : {}),
    });
  }

  /**
   * A clause this run could not reach: the network ones, and the printed waiver.
   *
   * `brief` is the camera wording, or `false` where another finding's camera line already carries
   * this reason — a family of roots that could not be re-checked prints its reason and its count
   * once, not once per root. `fold` names that line, from both sides, so the suite can check that
   * the carrier is on the frame rather than trusting that it is (`Finding.fold`).
   */
  notProven(line: string, detail?: Readonly<Record<string, unknown>>, brief?: string | false, fold?: string): void {
    this.findings.push({
      status: 'not-proven',
      line,
      ...(brief === undefined ? {} : { brief }),
      ...(fold === undefined ? {} : { fold }),
      ...(detail ? { detail } : {}),
    });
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
  spans: number;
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
