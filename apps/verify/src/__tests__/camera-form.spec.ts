import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import { CAMERA_COLUMNS, CAMERA_LINES, widthOf } from '../verify/brief.js';
import { cameraTextOf, MARK, renderJson, renderText, type VerifyLine } from '../verify/render.js';
import type { VerifyReport } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';
import { PASSPORT_RING, UNREADABLE_TIMESTAMP, writeBundle } from './fixtures/hostile.js';
import { anchorOf, recordedBundles, repoRoot } from './fixtures/recordings.js';

/**
 * `--json` carries the camera form beside the verbose one, and it is the form the CLI prints
 * (SUP-1339).
 *
 * The dashboard's `/receipts/transcript` is the closing shot of the demonstration, and what it
 * renders is a `verify --json` report produced somewhere else: `apps/verify` is the only package
 * allowed to carry the BUSL-1.1 attestation code (ADR-002, SUP-1260) and the closure check keeps it
 * out of the dashboard image, so the screen cannot run the command and cannot fold a transcript
 * either. The fold rules live here. Therefore the report carries both forms, and this is the gate
 * that the one labelled `camera` really is the frame's — the same budget SUP-1289 put on the
 * terminal form, over the bundles that are not the end-to-end session: the recordings a reader
 * clones, and the bundles built to break the reader.
 */

let policies: TrustAnchor;

beforeAll(async () => {
  policies = await loadTrustAnchor(join(repoRoot, 'policies'));
});

/** The two transcripts a consumer of `--json` reads. */
function formsOf(report: VerifyReport): { lines: VerifyLine[]; camera: VerifyLine[] } {
  return JSON.parse(renderJson(report)) as { lines: VerifyLine[]; camera: VerifyLine[] };
}

/**
 * The claim: `camera` is the default form, line for line, and it fits the frame.
 *
 * Measured against what `renderText` prints rather than against the array alone, because a frame
 * line is `MARK[kind] + text` and the budget is on the printed line: a wording two characters over
 * the width wraps into two lines of the frame and the array would still have counted one.
 */
function expectTheFrame(camera: VerifyLine[], report: VerifyReport, where: string): void {
  const frame = renderText(report, { columns: CAMERA_COLUMNS }).trimEnd().split('\n');
  const transcript = `${where}\n${frame.join('\n')}`;

  expect(
    camera.map((line) => `${MARK[line.kind]}${line.text}`),
    transcript,
  ).toEqual(frame);
  expect(camera.length, transcript).toBeLessThanOrEqual(CAMERA_LINES);
  for (const line of frame) expect(widthOf(line), `${where}: ${line}`).toBeLessThanOrEqual(CAMERA_COLUMNS);
}

describe('the camera form of every committed recording', () => {
  /**
   * Passes with no recordings at all, like the suite that verifies them: the bundle arrives with
   * the recording (SUP-1252) and this is what it has to satisfy when it does.
   */
  it('fits the frame, and is what `--json` labels `camera`', async () => {
    const bundles = await recordedBundles();
    if (bundles.length === 0) {
      expect(bundles).toEqual([]);
      return;
    }

    for (const bundle of bundles) {
      const report = await verifyBundle(bundle, { anchor: await anchorOf(bundle) });
      const { lines, camera } = formsOf(report);

      expectTheFrame(camera, report, bundle);
      // And the long form is still the long form: a consumer reading `lines` after this change
      // gets every finding with every value in full, which is the one thing it may not lose.
      expect(lines.length, bundle).toBeGreaterThanOrEqual(camera.length);
      expect(lines, bundle).toEqual(JSON.parse(renderJson(report, { verbose: true })).lines);
    }
  }, 120_000);
});

/**
 * The frames of a bundle built to break the reader.
 *
 * These are the ones with `×` and `!` lines on them and no honest session behind them, which is
 * where a fold has the most to do: a reader of a broken bundle came for what is wrong and for what
 * the run could not reach, and the camera form may abridge neither.
 */
/**
 * The claims of a defective bundle that have no line on the frame, which must be none.
 *
 * This is the one property the fold may not break, and the reason `abridged()` gives way in passes
 * only: a reader of a NOT VERIFIED frame came for what is wrong and for what the run could not
 * reach, so every `×` and every `!` finding with a camera wording of its own has to be on the
 * frame. Derived from the findings through `cameraTextOf` — the question the renderer asks of each
 * finding, asked again from the outside — rather than from a count, which a form that dropped half
 * the failures would still satisfy.
 *
 * A finding whose `brief` is `false` is excluded because it declares that another finding's camera
 * line carries the same claim; that the carrier is on the frame is the e2e suite's
 * `foldedClaimsCarried`, over the bundles that actually fold.
 */
function claimsOffTheFrame(report: VerifyReport, camera: readonly VerifyLine[]): string[] {
  const onTheFrame = new Set(camera.map((line) => line.text));
  return report.steps
    .flatMap((step) => step.findings)
    .filter((finding) => finding.status !== 'ok')
    .flatMap((finding) => {
      const text = cameraTextOf(finding);
      if (text === undefined || onTheFrame.has(text)) return [];
      return [finding.line];
    });
}

/** The `×` and `!` lines of the frame that are nobody's finding, which must be none. */
function inventedOnTheFrame(report: VerifyReport, checks: readonly VerifyLine[]): string[] {
  const wordings = new Set(
    report.steps.flatMap((step) => step.findings.flatMap((finding) => cameraTextOf(finding) ?? [])),
  );
  return checks.filter((line) => !wordings.has(line.text)).map((line) => line.text);
}

describe('the camera form of a bundle built to break the reader', () => {
  const HOSTILE = { 'a ring of passports': PASSPORT_RING, 'an unreadable timestamp': UNREADABLE_TIMESTAMP };

  it.each(Object.entries(HOSTILE))(
    'fits the frame: %s',
    async (name, files) => {
      const report = await verifyBundle(await writeBundle(files), { anchor: policies });
      const { lines, camera } = formsOf(report);

      expect(report.verdict, name).not.toBe('VERIFIED');
      expectTheFrame(camera, report, name);

      // The frame says that something is wrong, and says it in the run's own words.
      const checks = camera.filter((line) => line.kind === 'fail' || line.kind === 'warn');
      expect(checks.length, name).toBeGreaterThan(0);
      expect(claimsOffTheFrame(report, camera), name).toEqual([]);
      expect(inventedOnTheFrame(report, checks), name).toEqual([]);
      // The long form is the long form: every finding, in the order the steps ran.
      expect(lines.length, name).toBeGreaterThanOrEqual(camera.length);
    },
    20_000,
  );
});
