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
 *
 * What the clock may be read from is as much of the rule as what it may not: the acceptance the
 * receiving node wrote, and never the issuer's `passport.issue`, which sits at `iat` and would
 * make a chain unexpirable at its own issuance. The last three cases hold that line.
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

  it('judges it as of the acceptance the receiving node wrote, not the end of the window', async () => {
    const session = await writeLateStopSession({ stoppedAfterSeconds: 20 * 60, acceptedAfterSeconds: 60 });

    const passes = (await passesOf(session.dir, 'passports')).join('\n');
    expect(passes).toContain(`as of ${new Date(1798444800000 + 60 * 1000).toISOString()}`);
    expect(passes).toContain('when this chain was last accepted');
  }, 30_000);

  it('does not let the issuer’s own receipt set the clock, which would make a chain unexpirable', async () => {
    // The shape the acceptance rule is for: `passport.issue` is in the bundle and the audience's
    // `passport.verify` is not. The issue receipt sits at `iat`, so a clock that read it would
    // hold every chain valid at its own issuance — weaker than the end of the window, which is
    // what a bundle that records no acceptance is held to instead.
    const session = await writeLateStopSession({ stoppedAfterSeconds: 20 * 60, acceptanceReceipt: false });

    expect((await failuresOf(session.dir, 'passports')).join('\n')).toContain('passport.expired');
    // And the step says which instant it fell back to, once for however many chains it holds.
    expect((await linesOf(session.dir, 'passports', 'not-proven')).join('\n')).toContain(
      '1 of 1 passport chain(s) carry no passport.verify receipt accepting them',
    );
  }, 30_000);

  it('still refuses a chain whose own receipts record it presented after it lapsed', async () => {
    // The check is load-bearing, and this is what it is for: the audience wrote its
    // `passport.verify` sixteen minutes after the link was issued, so the bundle itself says the
    // chain was used past its expiry.
    const session = await writeLateStopSession({ stoppedAfterSeconds: 20 * 60, acceptedAfterSeconds: 16 * 60 });

    const failures = (await failuresOf(session.dir, 'passports')).join('\n');
    expect(failures).toContain('passport.expired');
    expect(failures).toContain(`the link expired at ${session.expiresAt}`);
  }, 30_000);

  it('judges a delegated chain at its leaf, not at a later acceptance of the link above it', async () => {
    // The same root, delegated again twenty minutes on — a session store outlives one exchange,
    // and a parent accepted later is not the exchange this chain was served for.
    const session = await writeLateStopSession({
      delegate: true,
      stoppedAfterSeconds: 25 * 60,
      reissuedRootAfterSeconds: 20 * 60,
    });

    expect(await failuresOf(session.dir, 'passports')).toEqual([]);
    expect((await passesOf(session.dir, 'passports')).join('\n')).toContain('2 link(s), depth 1');
  }, 30_000);

  it('falls back to the end of the window when no receipt names the chain', async () => {
    // Nothing in the bundle says when the chain was served, so it is held to the instant the whole
    // session covers, which is the stricter one — and the step reports the absent receipts.
    const late = await writeLateStopSession({ stoppedAfterSeconds: 20 * 60, passportReceipts: false });
    expect((await failuresOf(late.dir, 'passports')).join('\n')).toContain('passport.expired');

    const prompt = await writeLateStopSession({ stoppedAfterSeconds: 0, passportReceipts: false });
    expect(await failuresOf(prompt.dir, 'passports')).toEqual([]);
  }, 60_000);
});

/**
 * The clock of a chain **nobody accepted** (SUP-1448).
 *
 * SUP-1441 left one case on the window's end: a chain a peer refused, or one a retry superseded
 * before it was ever presented, records no `passport.verify` accepting it — so it was still judged
 * at the extent of every span in the bundle, and one late span expired it. `s-cohort`, the opening
 * act each node runs at start-up, is mostly chains of that kind, and a node restart writes a
 * `policy.loaded` half an hour after the arc.
 *
 * The rule is the same one: the instant has to be one the bundle names. For a chain nobody
 * accepted that is where the bundle records its life **ending** — the refusal, or the issuance of
 * what superseded it — and never its own issuance, which sits at `iat`.
 */
describe('a chain no node accepted', () => {
  const linesOf = async (dir: string, status: StepStatus): Promise<string[]> => {
    const report = await verifyBundle(dir, { anchor });
    const findings = report.steps.find((entry) => entry.id === 'passports')?.findings ?? [];
    return findings.filter((finding) => finding.status === status).map((finding) => finding.line);
  };

  // An hour past the fifteen minutes the link lived: the arithmetic of the restart on the stand.
  const LATE = 75 * 60;

  it('reads a chain the peer refused as refused, not as expired an hour later', async () => {
    const session = await writeLateStopSession({
      stoppedAfterSeconds: LATE,
      acceptanceReceipt: false,
      refusedAfterSeconds: 60,
    });
    expect(session.endedAt).toBeGreaterThanOrEqual((session.expiresAt + 60 * 60) * 1000);

    expect(await linesOf(session.dir, 'failed')).toEqual([]);
    const passes = (await linesOf(session.dir, 'ok')).join('\n');
    expect(passes).toContain(`as of ${new Date(1798444800000 + 60 * 1000).toISOString()}`);
    expect(passes).toContain('when a peer refused this chain');
  }, 30_000);

  it('reads a chain a retry superseded at the retry, and the retry at its own acceptance', async () => {
    // Two chains for one exchange, as Pharma's three passports on the stand are: the first carries
    // no acceptance because the second replaced it, and the second was accepted a second later.
    const session = await writeLateStopSession({
      stoppedAfterSeconds: LATE,
      acceptanceReceipt: false,
      supersededAfterSeconds: 5 * 60,
    });

    expect(await linesOf(session.dir, 'failed')).toEqual([]);
    const passes = (await linesOf(session.dir, 'ok')).join('\n');
    expect(passes).toContain(`as of ${new Date(1798444800000 + 5 * 60 * 1000).toISOString()}`);
    expect(passes).toContain('when a later passport for the same exchange superseded this chain');
    expect(passes).toContain(`(${session.supersededByJti}): 1 link(s)`);
    expect(passes).toContain('when this chain was last accepted');
    expect((await linesOf(session.dir, 'not-proven')).join('\n')).toContain(
      '1 of 2 passport chain(s) carry no passport.verify receipt accepting them',
    );
  }, 30_000);

  it('still refuses a chain the bundle records refused after it had already lapsed', async () => {
    // The check stays load-bearing: the end of a chain's life is an instant like any other, and a
    // chain presented sixteen minutes after it was minted was presented expired. A fix that simply
    // stopped checking an unaccepted chain would pass the two cases above and fail this one.
    const session = await writeLateStopSession({
      stoppedAfterSeconds: LATE,
      acceptanceReceipt: false,
      refusedAfterSeconds: 16 * 60,
    });

    const failures = (await linesOf(session.dir, 'failed')).join('\n');
    expect(failures).toContain('passport.expired');
    expect(failures).toContain(`the link expired at ${session.expiresAt}`);
    expect(failures).toContain('when a peer refused this chain');
  }, 30_000);

  it('holds a chain with no acceptance and no recorded end to the end of the window', async () => {
    // Nothing is taken off the window's end by an absence: dropping the acceptance span alone
    // leaves the bundle with nothing that says the chain's life was over, and the stricter instant
    // is what it is held to — the same claim SUP-1441's review asked for, restated here because
    // this suite is where the fallback now lives.
    const session = await writeLateStopSession({ stoppedAfterSeconds: LATE, acceptanceReceipt: false });

    expect((await linesOf(session.dir, 'failed')).join('\n')).toContain('passport.expired');
    expect((await linesOf(session.dir, 'not-proven')).join('\n')).toContain(
      '1 of 1 passport chain(s) carry no passport.verify receipt accepting them and nothing in the bundle ends their life either',
    );
  }, 30_000);
});
