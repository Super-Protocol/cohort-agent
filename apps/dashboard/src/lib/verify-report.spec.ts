import { describe, expect, it } from 'vitest';

import { matchReport, reportOf } from './verify-report';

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
  const clinic = { sessionId: 's-cohort', participants: ['clinic'] };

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
    const merged = { sessionId: 's-cohort', participants: ['clinic', 'lab-a'] };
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

  it('refuses anything that is not a report at all', () => {
    expect(matchReport({ hello: 'world' }, clinic)).toEqual({ refused: { reason: 'not-a-report' } });
    expect(matchReport(null, clinic)).toEqual({ refused: { reason: 'not-a-report' } });
    expect(matchReport('{}', clinic)).toEqual({ refused: { reason: 'not-a-report' } });
  });

  /**
   * A node with no published bundle has nothing to check a report against, and
   * says so rather than accepting one on the session id alone — a session id is a
   * name, and `s-clinic` is what every deployment of this chart with no
   * `COHORT_SESSION_ID` calls its session.
   */
  it('refuses every report while this node publishes no bundle', () => {
    expect(matchReport(report, { sessionId: 's-cohort', participants: [] })).toEqual({
      refused: { reason: 'no-bundle' },
    });
  });
});
