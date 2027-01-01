import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import type { StepId, StepStatus } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';
import { writeLateStopSession } from './fixtures/session-window.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
let anchor: TrustAnchor;

beforeAll(async () => {
  anchor = await loadTrustAnchor(join(repoRoot, 'policies'));
});

/**
 * The clock a passport chain is judged by (SUP-1441).
 *
 * `verify` used to evaluate every chain at the end of the session window, which is the extent of
 * every signed span in the bundle. A passport link lives fifteen minutes, so one span written
 * later than that — the `session.stopped` of a session an operator stopped by hand, which has
 * nothing to do with any exchange — expired every chain in the bundle. The chains below are
 * correct in every other respect: the same fixture with no late span always verified.
 */
describe('a session stopped long after its last exchange', () => {
  const linesOf = async (dir: string, step: StepId, status: StepStatus): Promise<string[]> => {
    const report = await verifyBundle(dir, { anchor });
    const findings = report.steps.find((entry) => entry.id === step)?.findings ?? [];
    return findings.filter((finding) => finding.status === status).map((finding) => finding.line);
  };

  const failuresOf = (dir: string, step: StepId): Promise<string[]> => linesOf(dir, step, 'failed');
  const passesOf = (dir: string, step: StepId): Promise<string[]> => linesOf(dir, step, 'ok');

  it('verifies the chain that was valid at the exchange the bundle records it in', async () => {
    // Twenty minutes, against a link that lives fifteen: the arithmetic of the defect.
    const session = await writeLateStopSession({ stoppedAfterSeconds: 20 * 60 });
    expect(session.endedAt).toBeGreaterThan(session.expiresAt * 1000);

    expect(await failuresOf(session.dir, 'passports')).toEqual([]);
    expect((await passesOf(session.dir, 'passports')).join('\n')).toContain('1 link(s), depth 0');
  }, 30_000);

  it('judges it as of the last receipt that names it, not the end of the window', async () => {
    const session = await writeLateStopSession({ stoppedAfterSeconds: 20 * 60, presentedAfterSeconds: 60 });

    const passes = (await passesOf(session.dir, 'passports')).join('\n');
    expect(passes).toContain(`as of ${new Date(1798444800000 + 60 * 1000).toISOString()}`);
  }, 30_000);

  it('still refuses a chain whose own receipts record it presented after it lapsed', async () => {
    // The check is load-bearing, and this is what it is for: the audience wrote its
    // `passport.verify` sixteen minutes after the link was issued, so the bundle itself says the
    // chain was used past its expiry.
    const session = await writeLateStopSession({ stoppedAfterSeconds: 20 * 60, presentedAfterSeconds: 16 * 60 });

    const failures = (await failuresOf(session.dir, 'passports')).join('\n');
    expect(failures).toContain('passport.expired');
    expect(failures).toContain(`the link expired at ${session.expiresAt}`);
  }, 30_000);

  it('judges a delegated chain at its leaf, not at a later exchange of the link above it', async () => {
    // The same root, delegated again twenty minutes on — a session store outlives one exchange,
    // and a parent named later is not the exchange this chain was presented in.
    const session = await writeLateStopSession({
      delegate: true,
      stoppedAfterSeconds: 25 * 60,
      reissuedRootAfterSeconds: 20 * 60,
    });

    expect(await failuresOf(session.dir, 'passports')).toEqual([]);
    expect((await passesOf(session.dir, 'passports')).join('\n')).toContain('2 link(s), depth 1');
  }, 30_000);

  it('falls back to the end of the window when no receipt names the chain', async () => {
    // Nothing in the bundle says when the chain was used, so the strongest instant there is is
    // the one the whole session covers — and the step already reports the absent receipts.
    const late = await writeLateStopSession({ stoppedAfterSeconds: 20 * 60, passportReceipts: false });
    expect((await failuresOf(late.dir, 'passports')).join('\n')).toContain('passport.expired');

    const prompt = await writeLateStopSession({ stoppedAfterSeconds: 0, passportReceipts: false });
    expect(await failuresOf(prompt.dir, 'passports')).toEqual([]);
  }, 60_000);
});
