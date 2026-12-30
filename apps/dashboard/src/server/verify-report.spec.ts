import { describe, expect, it } from 'vitest';

import type { DashboardConfig } from './config';
import { readVerifyReport, reportOf } from './verify-report';

const base = {
  nodeUrl: 'http://127.0.0.1:8081',
  gateUrl: 'http://127.0.0.1:8080',
  peerStatusUrls: [],
  order: [],
  pollIntervalMs: 1_000,
  requestTimeoutMs: 100,
} satisfies DashboardConfig;

/** What `cohort-agent verify --json` writes, trimmed to the fields read here. */
const report = {
  verdict: 'VERIFIED',
  bundleDir: 'recordings/2026-12-28/s-cohort',
  sessionId: 's-cohort',
  participants: ['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'],
  spans: 286,
  mode: 'offline',
  trustAnchor: 'recordings/2026-12-28/anchor',
  steps: [
    { number: 1, id: 'manifest', title: 'Every file…', status: 'ok', findings: [] },
    { number: 8, id: 'psi', title: 'The sealed count…', status: 'not-proven', findings: [] },
  ],
  lines: [
    { kind: 'headline', text: 'VERIFIED', tone: 'ok' },
    { kind: 'ok', text: 'manifest: 286 spans over 5 nodes' },
  ],
};

describe('reading a verify report', () => {
  it('reads the verdict, the steps and the transcript the CLI wrote', () => {
    const read = reportOf(report);

    expect(read?.verdict).toBe('VERIFIED');
    expect(read?.checks).toEqual([
      { id: 'manifest', state: 'pass' },
      { id: 'psi', state: 'unproven' },
    ]);
    expect(read?.transcript[0]).toEqual({ kind: 'headline', text: 'VERIFIED', tone: 'ok' });
    expect(read?.counts).toEqual({ receipts: 286, nodes: 5 });
    expect(read?.anchor).toBe('recordings/2026-12-28/anchor');
  });

  /** The CLI's word is the exit code's; the screen's is the design's. */
  it('renders FAILED as the screen’s NOT VERIFIED', () => {
    expect(reportOf({ ...report, verdict: 'FAILED' })?.verdict).toBe('NOT VERIFIED');
  });

  /**
   * A defect of the bundle and a clause this run could not reach are different
   * facts, and the verdict word is what tells them apart. At the level of one
   * step both are "could not be checked either way".
   */
  it('maps a missing part and a not-proven clause to the same step state', () => {
    const states = reportOf({
      ...report,
      steps: [
        { id: 'messages', status: 'missing' },
        { id: 'model', status: 'not-proven' },
        { id: 'cedar', status: 'failed' },
      ],
    })?.checks;
    expect(states).toEqual([
      { id: 'messages', state: 'unproven' },
      { id: 'model', state: 'unproven' },
      { id: 'cedar', state: 'fail' },
    ]);
  });

  /** A report with a hole in it is no report, never a verdict with a hole in it. */
  it('is absent for anything that is not a report', () => {
    expect(reportOf({ verdict: 'MAYBE', steps: [] })).toBeNull();
    expect(reportOf({ verdict: 'VERIFIED' })).toBeNull();
    expect(reportOf(null)).toBeNull();
  });
});

describe('where the report comes from', () => {
  it('is absent on a deployment that was handed none', async () => {
    expect(await readVerifyReport(base, fetch, async () => '')).toBeNull();
  });

  it('reads the file the chart mounted', async () => {
    const config: DashboardConfig = { ...base, verifyReportPath: '/anchor/verify.json' };
    const read = await readVerifyReport(config, fetch, async (path) => {
      expect(path).toBe('/anchor/verify.json');
      return JSON.stringify(report);
    });
    expect(read?.verdict).toBe('VERIFIED');
  });

  it('reads a report that is served over HTTP', async () => {
    const config: DashboardConfig = { ...base, verifyReportUrl: 'https://recordings.example/verify.json' };
    const fetcher = (async () => new Response(JSON.stringify(report))) as unknown as typeof fetch;
    expect((await readVerifyReport(config, fetcher))?.sessionId).toBe('s-cohort');
  });

  it('is absent when the file is not there or does not parse', async () => {
    const config: DashboardConfig = { ...base, verifyReportPath: '/anchor/verify.json' };
    expect(
      await readVerifyReport(config, fetch, async () => {
        throw new Error('ENOENT');
      }),
    ).toBeNull();
    expect(await readVerifyReport(config, fetch, async () => 'not json')).toBeNull();
  });
});
