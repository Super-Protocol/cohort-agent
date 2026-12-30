import { describe, expect, it } from 'vitest';

import { matchReport, reportOf } from './verify-report';

/** What `cohort-agent verify --json` writes, trimmed to the fields read here. */
const report = {
  verdict: 'VERIFIED',
  bundleDir: 'recordings/2026-12-28/s-cohort',
  sessionId: 's-cohort',
  participants: ['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'],
  startedAt: '2026-12-28T20:34:08.000Z',
  endedAt: '2026-12-28T20:41:50.000Z',
  spans: 286,
  mode: 'offline',
  trustAnchor: 'recordings/2026-12-28/anchor',
  steps: [
    { number: 1, id: 'manifest', title: 'Every file…', status: 'ok', findings: [] },
    { number: 8, id: 'psi', title: 'The sealed count…', status: 'not-proven', findings: [] },
  ],
  lines: [
    { kind: 'headline', text: 'VERIFIED', tone: 'ok' },
    { kind: 'ok', text: 'clinic: span 5349c6569a475bfe signature verifies with receipt key 0b9f…' },
    { kind: 'ok', text: 'clinic -> pharma: ADMITTED — permitted by clinic-aggregates' },
    { kind: 'ok', text: 'clinic -> lab-a: ADMITTED — permitted by clinic-aggregates' },
  ],
  camera: [
    { kind: 'headline', text: 'VERIFIED', tone: 'ok' },
    { kind: 'ok', text: '341 span signatures verify, bound to each node’s digest' },
    { kind: 'ok', text: '2 exchanges replayed: 2 ADMITTED' },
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
    expect(read?.everyFinding[0]).toEqual({ kind: 'headline', text: 'VERIFIED', tone: 'ok' });
    expect(read?.counts).toEqual({ receipts: 286, nodes: 5 });
    expect(read?.anchor).toBe('recordings/2026-12-28/anchor');
    expect(read?.window).toEqual({ startedAt: report.startedAt, endedAt: report.endedAt });
  });

  /**
   * The organizations the run anchored, by name.
   *
   * An anchor is a directory of `<organization>/pack.json`, so these are what the
   * run was anchored to — and therefore what a screen can check a report it was
   * handed against (SUP-1355).
   */
  it('reads the organizations the run anchored', () => {
    expect(reportOf(report)?.organizations).toEqual(['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c']);
    expect(reportOf({ ...report, participants: undefined })?.organizations).toEqual([]);
    expect(reportOf({ ...report, participants: ['clinic', 7] })?.organizations).toEqual(['clinic']);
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

  /**
   * The camera form is the transcript, and the long one is the action (SUP-1339).
   *
   * `/receipts/transcript` is the closing shot of the demonstration and `SceneFrame` hides what
   * does not fit, so what that screen renders has to be the form the CLI folded to the frame —
   * 60-odd lines of every finding in full is the bug this read exists to rule out.
   */
  it('reads the camera form as the transcript and keeps every finding beside it', () => {
    const read = reportOf(report);

    expect(read?.cameraForm).toBe(true);
    expect(read?.transcript.map((line) => line.text)).toEqual(report.camera.map((line) => line.text));
    expect(read?.everyFinding.map((line) => line.text)).toEqual(report.lines.map((line) => line.text));
  });

  /**
   * A report from a CLI older than `camera` carries the long transcript alone.
   *
   * The fold rules are `apps/verify`'s and this container cannot apply them — the BUSL closure
   * keeps that package out of this image — so the only honest reading is the long form, flagged as
   * such. `cameraForm` is what the screen says it out loud with, instead of passing 60 lines off as
   * the frame's.
   */
  it('falls back to the verbose lines, and says that is what they are', () => {
    const { camera: _camera, ...older } = report;
    const read = reportOf(older);

    expect(read?.cameraForm).toBe(false);
    expect(read?.transcript).toEqual(read?.everyFinding);
    expect(read?.transcript.map((line) => line.text)).toEqual(report.lines.map((line) => line.text));
  });

  /** A report with a hole in it is no report, never a verdict with a hole in it. */
  it('is absent for anything that is not a report', () => {
    expect(reportOf({ verdict: 'MAYBE', steps: [] })).toBeNull();
    expect(reportOf({ verdict: 'VERIFIED' })).toBeNull();
    expect(reportOf(null)).toBeNull();
  });
});

/**
 * Matching a report a reader loaded against the session on screen (SUP-1355).
 *
 * The screen offers the action because this function exists: a report accepted
 * without checking could put somebody else's VERIFIED over this node's receipts,
 * which is worse than the empty state the action replaces.
 */
describe('matching a loaded report against this node’s session', () => {
  /** The clinic's own published bundle: one organization, the one that wrote it. */
  const clinic = { sessionId: 's-cohort', participants: ['clinic'], startedAt: '2026-12-28T20:36:00.000Z' };

  it('accepts a verdict over this session whose anchor covers this node', () => {
    const match = matchReport(report, clinic);
    expect('report' in match && match.report.verdict).toBe('VERIFIED');
  });

  /**
   * A node publishes its own receipts and a recording merges every node's, so the
   * anchor has to *cover* this node and need not be only this node: the verdict
   * over the five-organization bundle is exactly the one this screen wants.
   */
  it('accepts a verdict over a merged bundle this node is part of', () => {
    const merged = { ...clinic, participants: ['clinic', 'lab-a'] };
    expect('report' in matchReport(report, merged)).toBe(true);
  });

  it('refuses a verdict over another session', () => {
    expect(matchReport(report, { ...clinic, sessionId: 's-clinic' })).toEqual({
      refused: { reason: 'other-session', theirs: 's-cohort', ours: 's-clinic' },
    });
  });

  /** Same session name, another cohort: a report that never read this node. */
  it('refuses a verdict whose anchor does not cover this node', () => {
    expect(matchReport({ ...report, participants: ['pharma', 'lab-a'] }, clinic)).toEqual({
      refused: { reason: 'other-anchor', theirs: 'pharma, lab-a', ours: 'clinic' },
    });
  });

  /**
   * The check that survives a redeploy of the same chart.
   *
   * A session id is a name and the organizations do not change either, so a tab
   * left open across a redeploy would otherwise keep yesterday's VERIFIED over
   * today's unchecked receipts. A run whose bundle had closed before this node
   * wrote anything read none of these receipts, whatever it is called.
   */
  it('refuses a verdict over a run that ended before this node’s receipts begin', () => {
    const match = matchReport(report, { ...clinic, startedAt: '2026-12-29T09:00:00.000Z' });
    expect('refused' in match && match.refused.reason).toBe('other-run');
  });

  /** A merged bundle's window contains each node's own, which is the common case. */
  it('accepts a run whose bundle was open when this node’s receipts begin', () => {
    expect('report' in matchReport(report, { ...clinic, startedAt: '2026-12-28T20:41:49.000Z' })).toBe(true);
    expect('report' in matchReport(report, { ...clinic, startedAt: '2026-12-28T20:34:08.000Z' })).toBe(true);
  });

  /**
   * A check that cannot be made is not a check that failed: an older CLI carried
   * no window, and the other two facts still have to hold.
   */
  it('checks what it has when the report carries no window', () => {
    const { startedAt: _startedAt, endedAt: _endedAt, ...older } = report;
    expect('report' in matchReport(older, { ...clinic, startedAt: '2026-12-29T09:00:00.000Z' })).toBe(true);
    expect('report' in matchReport({ ...report, startedAt: 'not a date' }, clinic)).toBe(true);
  });

  it('refuses anything that is not a report at all', () => {
    expect(matchReport({ hello: 'world' }, clinic)).toEqual({ refused: { reason: 'not-a-report' } });
    expect(matchReport(null, clinic)).toEqual({ refused: { reason: 'not-a-report' } });
    expect(matchReport('{}', clinic)).toEqual({ refused: { reason: 'not-a-report' } });
  });

  /**
   * The keys come out of a file a reader chose, so a lookup table that is an
   * object literal answers `constructor` with `Object` — not `undefined`, and
   * therefore a verdict that passes every guard and has no word on screen.
   */
  it('reads an inherited property name as no verdict and no step state', () => {
    expect(matchReport({ ...report, verdict: 'constructor' }, clinic)).toEqual({
      refused: { reason: 'not-a-report' },
    });
    expect(matchReport({ ...report, verdict: '__proto__' }, clinic)).toEqual({
      refused: { reason: 'not-a-report' },
    });
    const read = reportOf({ ...report, steps: [{ id: 'manifest', status: 'toString' }] });
    expect(read?.checks).toEqual([{ id: 'manifest', state: 'pending' }]);
  });

  /**
   * A node with no published bundle has nothing to check a report against, and
   * says so rather than accepting one on the session id alone — a session id is a
   * name, and `s-clinic` is what every deployment of this chart with no
   * `COHORT_SESSION_ID` calls its session.
   */
  it('refuses every report while this node publishes no bundle', () => {
    expect(matchReport(report, { ...clinic, participants: [] })).toEqual({ refused: { reason: 'no-bundle' } });
  });
});
