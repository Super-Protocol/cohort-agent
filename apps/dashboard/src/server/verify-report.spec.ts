import { describe, expect, it } from 'vitest';

import type { DashboardConfig } from './config';
import { readVerifyReport } from './verify-report';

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
  trustAnchor: 'recordings/2026-12-28/anchor',
  steps: [{ number: 1, id: 'manifest', title: 'Every file…', status: 'ok', findings: [] }],
  lines: [{ kind: 'headline', text: 'VERIFIED', tone: 'ok' }],
  camera: [{ kind: 'headline', text: 'VERIFIED', tone: 'ok' }],
};

/**
 * The operator's path to a verdict: a file the chart mounts or a URL it names.
 *
 * What a report *is* — and whether a given one is a verdict over this node's
 * session — is `src/lib/verify-report.ts` and is tested there, because the browser
 * reads a loaded report with exactly that code (SUP-1355). What is left here is the
 * reading itself.
 */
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
