import { basename } from 'node:path';
import { CAMERA_COLUMNS, CAMERA_LINES, type Enumeration, FOLD_ORDER, plural, widthOf } from './brief.js';
import type { Finding, StepStatus, VerifyReport } from './report.js';

/**
 * A line of the terminal, in the shape the demo dashboard streams (`VerifyLine`, SUP-1245/1249).
 *
 * The CLI classifies; the dashboard renders. That split is the design's: the terminal pane carries
 * a mark as well as a colour for every line — `✓`, `!`, `×` — so a grayscale frame of the
 * recording still reads pass from fail, and the component must not have to infer a kind from the
 * text of a line.
 */
export interface VerifyLine {
  kind: 'headline' | 'ok' | 'warn' | 'fail' | 'dim';
  text: string;
  /**
   * The verdict's colour, said rather than inferred.
   *
   * A verdict is **not** a check: it carries the headline's weight, no mark, and a tone of its own,
   * because NOT VERIFIED set in body type under a `×` line is a frame with no headline on it at all
   * (Design Engineer, review of PR #35). `!` and `×` stay the three marks of the three check
   * statuses; this is the fourth channel, and a component reads it instead of deciding a colour
   * from the text of a line.
   */
  tone?: 'ok' | 'warn' | 'fail';
}

/**
 * A classified line with the fold it takes part in, which is the renderer's business and not the
 * dashboard's: `VerifyLine` is the contract a component reads, and an enumeration's group key is
 * spent deciding what reaches the frame before any line is handed over.
 */
interface Classified extends VerifyLine {
  group?: Enumeration;
  collapsed?: string;
}

/**
 * The two characters a line of the transcript is printed behind, mark included.
 *
 * Exported because a frame line is `MARK[kind] + text` and nothing else: a suite measuring the
 * camera form against the frame's columns has to measure the line the terminal prints, and the
 * dashboard draws the same marks from its own table on the other side of the process boundary.
 */
export const MARK: Record<VerifyLine['kind'], string> = {
  headline: '',
  ok: '✓ ',
  warn: '! ',
  fail: '× ',
  dim: '  ',
};

/**
 * Three marks for four statuses, because the visual language fixes three (SUP-1245).
 *
 * `failed` and `missing` share `×`: both say something is wrong with this bundle, and the verdict
 * word — NOT VERIFIED against INCOMPLETE — says which kind. `!` therefore means one thing only,
 * "this was not checked", which is the distinction the marks exist to carry.
 */
const KIND: Record<StepStatus, VerifyLine['kind']> = {
  ok: 'ok',
  failed: 'fail',
  missing: 'fail',
  'not-proven': 'warn',
};

export interface RenderOptions {
  /** Print every check rather than the scene's digest. */
  verbose?: boolean;
  /**
   * The terminal the default form is wrapped to, defaulting to this process's.
   *
   * Capped at the frame's 100 columns and used when there is no terminal to ask — a transcript
   * piped into a file or into a recording is the one the camera gets, not a 400-column paragraph.
   * `--verbose` is never wrapped: its lines carry full digests and keys, and a reader who asked
   * for them is copying them out.
   */
  columns?: number;
}

/**
 * The transcript.
 *
 * The verdict comes first, as one word read from across a room, and nothing that produced it is
 * ever abbreviated: the short form drops passes, never a failure, never a missing part and never a
 * line the run could not prove. The last line is the cost and the anchor, because "about a second"
 * and "against the roots this repository publishes" are both claims the scene makes.
 */
export function linesOf(report: VerifyReport, options: RenderOptions = {}): VerifyLine[] {
  const body: Classified[] = [];
  const said = new Set<string>();

  for (const step of report.steps) {
    for (const finding of step.findings) {
      const text = options.verbose === true ? finding.line : cameraTextOf(finding);
      if (text === undefined) continue;
      const kind = KIND[finding.status];
      // The same sentence, said once.
      //
      // A camera wording is the claim and not the finding: eleven decisions of one organization
      // that could not be replayed because its policy set does not load are eleven findings and one
      // sentence, and eleven copies of that sentence is a frame saying nothing eleven times. Only
      // the default form does this — `--verbose` and `--json` carry every finding, with the span,
      // the probe and the file name that tell them apart (SUP-1289).
      if (options.verbose !== true) {
        if (said.has(`${kind}\u0000${text}`)) continue;
        said.add(`${kind}\u0000${text}`);
      }
      body.push({
        kind,
        text,
        ...(finding.group === undefined ? {} : { group: finding.group }),
        ...(finding.collapsed === undefined ? {} : { collapsed: finding.collapsed }),
      });
    }
  }

  return [
    headlineOf(report),
    ...(options.verbose === true ? body.map(plainLine) : grouped(body)),
    { kind: 'dim', text: summaryOf(report, options) },
  ];
}

/** The line as the dashboard and `--json` get it: no fold bookkeeping. */
function plainLine({ group, collapsed, ...line }: Classified): VerifyLine {
  return line;
}

/**
 * The default form's three blocks: what is wrong, what holds, what was not reached.
 *
 * `--verbose` is a transcript and runs in the order the ten steps ran. The default form is a frame
 * somebody reads from across a room, and a reader of a frame asks three questions in that order —
 * so the `×` lines come first whatever step found them, the `✓` lines follow in the steps' order,
 * and the `!` lines close, where "what this run could not reach" belongs (SUP-1287).
 */
function grouped(body: readonly Classified[]): VerifyLine[] {
  const of = (...kinds: Array<VerifyLine['kind']>) => body.filter((line) => kinds.includes(line.kind));
  const failures = of('fail');
  const holds = of('ok');
  const unproven = of('warn', 'headline', 'dim');
  return [
    ...failures.map(plainLine),
    ...abridged(holds, failures.length + unproven.length),
    ...unproven.map(plainLine),
  ];
}

/**
 * The passes a frame has room for: the enumerations folded whole, and a counted line after that.
 *
 * A VERIFIED bundle fits: SUP-1287 measured it, and the wordings are built to the budget. A hostile
 * one need not — a swapped policy set refuses eleven decisions, and an identity document that does
 * not verify takes a node's spans and two passport audiences with it. Something then has to give,
 * and what gives is **never** a `×` or a `!` line: a reader of a NOT VERIFIED frame came for what is
 * wrong and for what this run could not reach, and a transcript that abbreviated those away to keep
 * a pass on screen would be the one failure mode this tool exists to rule out.
 *
 * So the passes give way, and the order they give way in is the claim this function makes
 * (SUP-1290). First the enumerations, each folded **whole** to the one line its step wrote for it,
 * in `FOLD_ORDER`: seven pair-of-parties lines become `7 exchanges replayed: 4 ADMITTED, 2 DECLINED,
 * 1 BLOCKED`, which recovers six lines and is a claim rather than an ellipsis. A single claim — the
 * roots, the span signatures, Cedar, the passports, the PSI hash — is a whole category of check and
 * gives way only after both enumerations have folded and the frame still overruns.
 *
 * Then, and only then, the counted line, which is the honest part: `SceneFrame` hides what does not
 * fit without saying so, and a frame that quietly lost three lines to CSS is a frame nobody can
 * check (Design Engineer, SUP-1289). By the time it appears it is standing in for whole categories,
 * which is exactly the case the reader must be told about.
 *
 * A bundle whose failures alone outrun the frame is left to overflow: at that point the default
 * form is the wrong form for it, and dropping a failure to fit would be worse than a long
 * transcript.
 */
function abridged(holds: readonly Classified[], others: number): VerifyLine[] {
  // The verdict and the closing summary, which are not findings and are never dropped.
  // `Math.max` because a frame the failures have already filled has no room to give: there is then
  // nothing to abridge, and "and 0 more passing checks" is not a line anybody needs.
  const room = Math.max(CAMERA_LINES - 2 - others, 0);
  let block: Pass[] = holds.map((line) => ({ line, stands: 1 }));
  for (const enumeration of FOLD_ORDER) {
    if (block.length <= room) break;
    block = foldedWhole(block, enumeration);
  }
  if (block.length <= room) return block.map((pass) => plainLine(pass.line));

  const kept = block.slice(0, Math.max(room - 1, 0));
  const dropped = block.slice(kept.length).reduce((count, pass) => count + pass.stands, 0);
  return [
    ...kept.map((pass) => plainLine(pass.line)),
    {
      kind: 'dim',
      // "and", because the line's job is to say that the block above it is cut rather than to make
      // an aside about a count. It stays `dim` and unmarked: a `✓` here would be claiming the
      // passes it is standing in for (Design Engineer, review of PR #37).
      text: `and ${plural(dropped, 'more passing check')}; --verbose prints them`,
    },
  ];
}

/** A pass on the frame, and how many of them it speaks for once a fold has happened. */
interface Pass {
  line: Classified;
  stands: number;
}

/**
 * One enumeration, folded to the single line its step wrote for the set.
 *
 * In the place its first instance held, so the pass block stays in step order, and only where there
 * is something to fold: a set of one is already one line, and `1 exchange replayed: 1 ADMITTED` says
 * less than the exchange itself does. A group whose step wrote no collapsed line cannot fold, and
 * the frame then falls through to the counted line.
 */
function foldedWhole(block: readonly Pass[], enumeration: Enumeration): Pass[] {
  const members = block.filter((pass) => pass.line.group === enumeration);
  const collapsed = members.find((pass) => pass.line.collapsed !== undefined)?.line.collapsed;
  if (members.length < 2 || collapsed === undefined) return [...block];
  const fold: Pass = {
    line: { kind: 'ok', text: collapsed },
    stands: members.reduce((count, pass) => count + pass.stands, 0),
  };
  return block.flatMap((pass) => {
    if (pass.line.group !== enumeration) return [pass];
    return pass === members[0] ? [fold] : [];
  });
}

/**
 * What the default form prints for one finding, or nothing.
 *
 * A pass is a detail unless a step marked it as one of the scene's facts; everything else is
 * printed, in the step's camera wording where it wrote one. `brief: false` is the one case a
 * claim is not printed here, and only because another finding's camera line carries it — the one
 * that declares the same `Finding.fold`.
 *
 * Exported because the suite asks the same question the renderer does: for every folded claim, is
 * the line that carries it on the frame (SUP-1289)?
 */
export function cameraTextOf(finding: Finding): string | undefined {
  if (finding.brief === false) return undefined;
  if (typeof finding.brief === 'string') return finding.brief;
  if (finding.brief === true) return finding.line;
  return finding.status === 'ok' ? undefined : finding.line;
}

/**
 * The cost and the anchor: "about a second" and "against the roots this repository publishes" are
 * both claims the closing scene makes, and the only way to read them is off this line.
 *
 * The anchor is named rather than pathed in the default form — `policies/` is what a reader can
 * clone, and the absolute path it had on the machine that ran `verify` is noise on a frame.
 * `--verbose` and `--json` keep the path.
 */
function summaryOf(report: VerifyReport, options: RenderOptions): string {
  const nodes = report.participants.length;
  const anchor = options.verbose === true ? report.trustAnchor : `${basename(report.trustAnchor)}/`;
  return `${nodes} ${nodes === 1 ? 'node' : 'nodes'}, ${report.spans} spans, ${report.mode} re-check against ${anchor}, ${(report.elapsedMs / 1000).toFixed(1)} s`;
}

/**
 * The verdict, as the one word read from across a room.
 *
 * All three are headlines and none of them carries a mark: a reader who cannot see the colour reads
 * the word, and the word is the verdict. `INCOMPLETE` is amber rather than red because nothing here
 * is wrong — what the bundle carries holds, and what it needs is not all there. It is still a
 * nonzero exit.
 */
function headlineOf(report: VerifyReport): VerifyLine {
  if (report.verdict === 'VERIFIED') return { kind: 'headline', tone: 'ok', text: 'VERIFIED' };
  if (report.verdict === 'INCOMPLETE') {
    return {
      kind: 'headline',
      tone: 'warn',
      text: `INCOMPLETE — ${plural(report.missing.length, 'required part')} missing`,
    };
  }
  return { kind: 'headline', tone: 'fail', text: 'NOT VERIFIED' };
}

/**
 * The same transcript as text, one line per entry, with the mark the dashboard draws.
 *
 * The default form is wrapped to the frame's 100 columns with a two-space hanging indent, so the
 * mark keeps its column on a line that needed two. A word longer than the terminal — a digest a
 * reader is about to copy — is left to overflow rather than broken in half.
 */
export function renderText(report: VerifyReport, options: RenderOptions = {}): string {
  const columns = options.verbose === true ? undefined : columnsOf(options);
  return `${linesOf(report, options)
    .flatMap((line) => wrap(MARK[line.kind], line.text, columns))
    .join('\n')}\n`;
}

function columnsOf(options: RenderOptions): number {
  const asked = options.columns ?? process.stdout.columns;
  return asked === undefined || !Number.isFinite(asked) || asked <= 0
    ? CAMERA_COLUMNS
    : Math.min(asked, CAMERA_COLUMNS);
}

function wrap(mark: string, text: string, columns: number | undefined): string[] {
  const line = `${mark}${text}`;
  if (columns === undefined || widthOf(line) <= columns) return [line];
  // Two spaces, which is the width of every mark: a wrapped line reads as the one above it
  // continued, and the column the marks are in stays a column.
  const indent = '  ';
  const wrapped: string[] = [];
  let current = '';
  for (const word of text.split(' ')) {
    if (current.length === 0) {
      current = (wrapped.length === 0 ? mark : indent) + word;
      continue;
    }
    if (widthOf(current) + 1 + widthOf(word) <= columns) {
      current = `${current} ${word}`;
      continue;
    }
    wrapped.push(current);
    current = indent + word;
  }
  wrapped.push(current);
  return wrapped;
}

/**
 * `--json`: the whole report, every finding of every step, and the transcript in both its forms.
 *
 * All three, because they answer different questions. The findings are what a machine checks a
 * bundle against. `lines` is the long transcript — every finding, every value in full — and is what
 * a reader copying a digest out of a report needs. `camera` is the default form, the one the CLI
 * prints to a terminal: at most `CAMERA_LINES` lines of `CAMERA_COLUMNS` characters, enumerations
 * folded whole, which is what a screen being filmed shows (SUP-1339).
 *
 * Both are carried rather than one, because neither can be derived from the other by a consumer:
 * the fold rules are this module's, and the BUSL closure keeps this package out of the dashboard
 * image (ADR-002, SUP-1260), so a screen that wanted the camera form could only re-implement them —
 * a second place deciding what a reader sees. `lines` keeps its shape and its meaning for the
 * consumers that already read it.
 */
export function renderJson(report: VerifyReport, options: RenderOptions = {}): string {
  return `${JSON.stringify(
    {
      ...report,
      lines: linesOf(report, { verbose: options.verbose ?? true }),
      camera: linesOf(report, { verbose: false }),
    },
    null,
    2,
  )}\n`;
}
