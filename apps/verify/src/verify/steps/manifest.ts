import { sha256Hex } from '@cohort-agent/receipts';
import { type DisplayNames, fit, handle } from '../brief.js';
import { BUNDLE, type Bundle, isSafeBundleKey } from '../bundle.js';
import type { StepRecorder } from '../report.js';

/**
 * Step 1 — the manifest covers every file, with the hash the file has now.
 *
 * Both directions, and the order matters for what a failure means: a file on disk that the
 * manifest does not list is something added after the session was closed, and a file the
 * manifest lists and the directory lacks is something removed. Neither is a bundle anyone
 * should read further, which is why this step runs first and why every later step reads through
 * the same `Bundle` object rather than the filesystem.
 *
 * A manifest key that escapes the directory is refused before it is resolved: a bundle is a
 * document a stranger hands you, and `../../.ssh/authorized_keys` must be a finding rather than
 * a path this tool hashes.
 */
export function checkManifest(bundle: Bundle, step: StepRecorder, names: DisplayNames): void {
  const listed = bundle.manifest.files ?? {};
  const unsafe = Object.keys(listed).filter((key) => !isSafeBundleKey(key));
  for (const key of unsafe) {
    step.fail(
      `the manifest names ${JSON.stringify(key)}, which is not a path inside the bundle`,
      undefined,
      fit(`the manifest names ${JSON.stringify(key)}, outside the bundle`),
    );
  }

  let mismatched = 0;
  for (const [key, expected] of Object.entries(listed)) {
    if (!isSafeBundleKey(key)) continue;
    const bytes = bundle.bytes(key);
    if (bytes === undefined) {
      step.fail(
        `${key} is in the manifest and not in the bundle`,
        undefined,
        fit(`${key} is in the manifest and not in the bundle`),
      );
      mismatched += 1;
      continue;
    }
    const actual = sha256Hex(bytes);
    if (actual !== expected) {
      step.fail(
        `${key} hashes to ${actual} where the manifest records ${expected}`,
        undefined,
        fit(`${key} hashes to ${handle(actual)}, the manifest records ${handle(expected)}`),
      );
      mismatched += 1;
    }
  }

  for (const key of bundle.files) {
    if (listed[key] === undefined) {
      step.fail(
        `${key} is in the bundle and not in the manifest`,
        undefined,
        fit(`${key} is in the bundle and not in the manifest`),
      );
      mismatched += 1;
    }
  }

  if (unsafe.length === 0 && mismatched === 0) {
    // A pass rather than one of the scene's lines: step 1 holding is what makes every later line
    // mean anything, and a reader of the frame learns that from the ten steps under it, not from a
    // file count. `--verbose` prints it, and a manifest that does not cover the directory fails.
    step.pass(`manifest covers ${bundle.files.length} file(s) of session ${bundle.manifest.sessionId}`);
  }

  // The participants the recording host wrote against the parts actually merged into the
  // directory. A participant with no spans file is a node whose half of the session is missing,
  // which every later step would otherwise report as nine separate absences.
  const participants = bundle.participants;
  const nodes = bundle.spanNodes;
  for (const participant of participants) {
    if (!nodes.includes(participant)) {
      step.missing(
        `the manifest names participant ${participant}, whose ${BUNDLE.spans(participant)} is not here`,
        undefined,
        fit(`${names.ofNode(participant)}: its spans file is not in the bundle`),
      );
    }
  }
  for (const node of nodes) {
    if (participants.length > 0 && !participants.includes(node)) {
      step.fail(
        `${BUNDLE.spans(node)} is in the bundle and ${node} is not a participant of this session`,
        undefined,
        fit(`${names.ofNode(node)}: a spans file of a node this session does not name`),
      );
    }
  }
  if (participants.length === 0) {
    step.missing('the manifest names no participants, so there is no list to check the parts against');
  }
}
