import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BundleManifest, hashTree, MANIFEST_FILE, sha256Hex } from '@cohort-agent/receipts';
import { describe, expect, it } from 'vitest';

import { Bundle, isSafeBundleKey } from '../verify/bundle.js';
import { linesOf, renderJson, renderText } from '../verify/render.js';
import { reportOf, STEP_IDS, StepRecorder } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';
import { verifyCommand } from '../verify-command.js';

/**
 * The parts of `verify` that do not need a session: what a report says, how it is printed, and what
 * the command does with a directory that is not a bundle.
 *
 * The end-to-end suite checks the ten steps against a real session; these check the shape of the
 * answer, because the demo dashboard streams it as classified lines and the exit code is what a CI
 * job reads (SUP-1245, ADR-007 item 3).
 */
describe('the verify report', () => {
  const report = (findings: (step: StepRecorder) => void) => {
    const step = new StepRecorder(1, 'manifest', 'manifest covers every file');
    findings(step);
    return reportOf({
      bundleDir: '/tmp/bundle',
      sessionId: 's-test',
      participants: ['clinic', 'pharma'],
      startedAt: '2026-12-28T00:00:00.000Z',
      endedAt: '2026-12-28T00:00:10.000Z',
      mode: 'offline',
      steps: [step.result()],
      elapsedMs: 900,
    });
  };

  it('is VERIFIED when nothing was checked and came out wrong', () => {
    const verified = report((step) => {
      step.headline('manifest covers 3 file(s) of session s-test');
      step.absent('root quote for recording-cloud-1: not re-checked');
    });

    // A clause that could not run is printed and does not change the verdict: saying NOT VERIFIED
    // for it would be claiming the clause was refuted (ADR-006 decision 6).
    expect(verified.verdict).toBe('VERIFIED');
    expect(verified.notProven).toEqual(['root quote for recording-cloud-1: not re-checked']);
    expect(verified.failures).toEqual([]);
  });

  it('is FAILED as soon as one check ran and did not hold', () => {
    const failed = report((step) => {
      step.headline('manifest covers 3 file(s) of session s-test');
      step.fail('spans/clinic.otlp.json hashes to beef, where the manifest records cafe');
    });

    expect(failed.verdict).toBe('FAILED');
    expect(failed.failures).toHaveLength(1);
  });

  it('prints the verdict first, with a mark on every line', () => {
    const text = renderText(
      report((step) => {
        step.headline('manifest covers 3 file(s) of session s-test');
        step.absent('root quote for recording-cloud-1: not re-checked');
      }),
    );

    const lines = text.trimEnd().split('\n');
    expect(lines[0]).toBe('VERIFIED');
    expect(lines[1]).toBe('✓ manifest covers 3 file(s) of session s-test');
    expect(lines[2]).toBe('! root quote for recording-cloud-1: not re-checked');
    expect(lines.at(-1)).toContain('offline re-check');
  });

  it('keeps every failure in the short form and drops only passes', () => {
    const mixed = report((step) => {
      step.pass('a detail the closing scene does not need');
      step.fail('something that did not hold');
      step.absent('something that could not be checked');
    });

    expect(linesOf(mixed).map((line) => line.text)).toEqual([
      'NOT VERIFIED',
      'something that did not hold',
      'something that could not be checked',
      expect.stringContaining('offline re-check'),
    ]);
    expect(linesOf(mixed, { verbose: true }).map((line) => line.text)).toContain(
      'a detail the closing scene does not need',
    );
  });

  it('classifies every line for the dashboard terminal', () => {
    const parsed = JSON.parse(
      renderJson(
        report((step) => {
          step.fail('something that did not hold');
        }),
      ),
    ) as { verdict: string; lines: Array<{ kind: string }>; steps: unknown[] };

    expect(parsed.verdict).toBe('FAILED');
    expect(parsed.lines[0]).toEqual({ kind: 'fail', text: 'NOT VERIFIED' });
    expect(parsed.steps).toHaveLength(1);
  });

  it('numbers the ten steps of ADR-006 in order', () => {
    expect(STEP_IDS).toHaveLength(10);
    expect(STEP_IDS[0]).toBe('manifest');
    expect(STEP_IDS.at(-1)).toBe('laboratories');
  });
});

describe('the bundle a stranger hands you', () => {
  it('refuses a manifest key that would be read outside the directory', () => {
    for (const key of ['../escaped', '/etc/passwd', 'a/../../b', 'spans\\clinic.json', '']) {
      expect(isSafeBundleKey(key), key).toBe(false);
    }
    expect(isSafeBundleKey('spans/clinic.otlp.json')).toBe(true);
  });

  it('reports an escaping manifest key as a finding rather than reading it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        sessionId: 's-test',
        participants: [],
        startedAt: '2026-12-28T00:00:00.000Z',
        endedAt: '2026-12-28T00:00:01.000Z',
        files: { '../../etc/passwd': sha256Hex('nope') },
      } satisfies BundleManifest),
      'utf8',
    );

    const report = await verifyBundle(dir);
    expect(report.verdict).toBe('FAILED');
    expect(report.failures.join('\n')).toContain('which is not a path inside the bundle');
  });

  it('notices a file the manifest does not cover', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    await mkdir(join(dir, 'spans'), { recursive: true });
    await writeFile(join(dir, 'spans', 'clinic.otlp.json'), '{}', 'utf8');
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        sessionId: 's-test',
        participants: ['clinic'],
        startedAt: '2026-12-28T00:00:00.000Z',
        endedAt: '2026-12-28T00:00:01.000Z',
        files: {},
      } satisfies BundleManifest),
      'utf8',
    );

    const report = await verifyBundle(dir);
    expect(report.failures.join('\n')).toContain('spans/clinic.otlp.json is in the bundle and not in the manifest');
  });

  it('reads a directory once and answers about files it does not hold', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    await mkdir(join(dir, 'messages'), { recursive: true });
    await writeFile(join(dir, 'messages', 'a.json'), '{"messageType":"CohortResult"}', 'utf8');
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        sessionId: 's-test',
        participants: [],
        startedAt: '2026-12-28T00:00:00.000Z',
        endedAt: '2026-12-28T00:00:01.000Z',
        files: await hashTree(dir),
      } satisfies BundleManifest),
      'utf8',
    );

    const bundle = await Bundle.open(dir);
    expect(bundle.has('messages/a.json')).toBe(true);
    expect(bundle.json('messages/nothing.json')).toBeUndefined();
    expect(bundle.under('messages')).toEqual(['messages/a.json']);
  });
});

describe('the verify command', () => {
  const run = async (argv: readonly string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await verifyCommand(argv, { out: (text) => out.push(text), err: (text) => err.push(text) });
    return { code, out: out.join(''), err: err.join('') };
  };

  it('needs a bundle directory or --from', async () => {
    const { code, err } = await run([]);
    expect(code).toBe(2);
    expect(err).toContain('a bundle directory or --from <hostnames> is required');
  });

  it('refuses a directory and --from together, because only one of them is the bundle', async () => {
    const { code, err } = await run(['./somewhere', '--from', 'clinic.example']);
    expect(code).toBe(2);
    expect(err).toContain('not both');
  });

  it('exits 2 when the directory is not a bundle at all', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    const { code, err } = await run([dir]);
    expect(code).toBe(2);
    expect(err).toContain('cannot be read');
  });

  it('exits 1 on a bundle that fails, and prints the transcript on stdout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        sessionId: 's-test',
        participants: ['clinic'],
        startedAt: '2026-12-28T00:00:00.000Z',
        endedAt: '2026-12-28T00:00:01.000Z',
        files: { 'spans/clinic.otlp.json': sha256Hex('missing') },
      } satisfies BundleManifest),
      'utf8',
    );

    const { code, out } = await run([dir]);
    expect(code).toBe(1);
    expect(out).toContain('NOT VERIFIED');
    expect(out).toContain('spans/clinic.otlp.json is in the manifest and not in the bundle');
  });
});
