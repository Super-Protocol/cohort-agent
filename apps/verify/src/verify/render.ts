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
}

const MARK: Record<VerifyLine['kind'], string> = {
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
  const lines: VerifyLine[] = [headlineOf(report)];

  for (const step of report.steps) {
    for (const finding of step.findings) {
      if (!options.verbose && !keepInBrief(finding)) continue;
      lines.push({ kind: KIND[finding.status], text: finding.line });
    }
  }

  const spans = report.steps
    .find((step) => step.id === 'signatures')
    ?.findings.filter((finding) => finding.status === 'ok').length;
  lines.push({
    kind: 'dim',
    text: `${report.participants.length || spans || 0} node(s), ${report.mode} re-check against ${report.trustAnchor}, ${(report.elapsedMs / 1000).toFixed(1)} s`,
  });

  return lines;
}

function keepInBrief(finding: Finding): boolean {
  return finding.status !== 'ok' || finding.brief === true;
}

/**
 * The verdict, as the one word read from across a room.
 *
 * `INCOMPLETE` is amber rather than red because nothing here is wrong: what the bundle carries
 * holds, and what it needs is not all there. It is still a nonzero exit.
 */
function headlineOf(report: VerifyReport): VerifyLine {
  if (report.verdict === 'VERIFIED') return { kind: 'headline', text: 'VERIFIED' };
  if (report.verdict === 'INCOMPLETE') {
    return { kind: 'warn', text: `INCOMPLETE — ${report.missing.length} required part(s) missing` };
  }
  return { kind: 'fail', text: 'NOT VERIFIED' };
}

/** The same transcript as text, one line per entry, with the mark the dashboard draws. */
export function renderText(report: VerifyReport, options: RenderOptions = {}): string {
  return `${linesOf(report, options)
    .map((line) => `${MARK[line.kind]}${line.text}`)
    .join('\n')}\n`;
}

/**
 * `--json`: the whole report, every finding of every step, plus the classified lines.
 *
 * Both, because they answer different questions. The findings are what a machine checks a bundle
 * against; the lines are what a screen shows, and recomputing them from the findings would be a
 * second place that decides what a reader sees.
 */
export function renderJson(report: VerifyReport, options: RenderOptions = {}): string {
  return `${JSON.stringify({ ...report, lines: linesOf(report, { verbose: options.verbose ?? true }) }, null, 2)}\n`;
}
