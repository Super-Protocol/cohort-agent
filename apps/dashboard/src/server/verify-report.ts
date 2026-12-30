import { reportOf, type VerifyReportRead } from '@/lib/verify-report';
import type { DashboardConfig } from './config';

export { reportOf, type VerifyReportRead };

/**
 * The report an **operator** mounted or published for this deployment.
 *
 * The reading and the fetching, and nothing else: what a report is, and whether a
 * given one is a verdict over this node's session, are `src/lib/verify-report.ts`
 * — the browser loads a report with the same code (SUP-1355) and two readings of
 * one JSON would be two screens disagreeing about one run.
 *
 * `COHORT_VERIFY_REPORT_PATH` and `_URL` stay as an operator's convenience: a
 * stand that always shows the same verdict wants the chart to carry it. They are
 * no longer the only way a verdict reaches the screen, which is what they were
 * when the film had to redeploy a container between the session ending and the
 * Receipts screen saying anything (SUP-1355).
 */

/**
 * Reads the report the chart gave this container, or `null`.
 *
 * `null` is "no run has been handed to this deployment", which is the state of a
 * session nobody has checked yet — and the Receipts view says what the session is
 * doing instead of drawing a verdict nobody produced.
 */
export async function readVerifyReport(
  config: DashboardConfig,
  fetcher: typeof fetch,
  readFile: (path: string) => Promise<string> = defaultReadFile,
): Promise<VerifyReportRead | null> {
  const raw = await rawReport(config, fetcher, readFile);
  if (raw === null) return null;
  return reportOf(raw);
}

async function rawReport(
  config: DashboardConfig,
  fetcher: typeof fetch,
  readFile: (path: string) => Promise<string>,
): Promise<unknown | null> {
  if (config.verifyReportPath !== undefined) {
    try {
      return JSON.parse(await readFile(config.verifyReportPath));
    } catch {
      return null;
    }
  }
  if (config.verifyReportUrl === undefined) return null;
  try {
    const response = await fetcher(config.verifyReportUrl, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(config.requestTimeoutMs),
      cache: 'no-store',
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function defaultReadFile(path: string): Promise<string> {
  const { readFile } = await import('node:fs/promises');
  return readFile(path, 'utf8');
}
