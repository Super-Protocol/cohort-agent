import { describe, expect, it } from 'vitest';

import { consoleBoundarySchema, consoleSessionsSchema, sessionReceiptsSchema, verifyRunSchema } from '../product.js';

/**
 * The documents the product surface reads (SUP-1312), served by SUP-1313.
 *
 * What is asserted here is the rule behind them rather than the field list: the
 * node serves receipts and the frontend serves sentences, so a document that
 * carried a sentence would be the contract breaking, and a document that refused
 * a span name this release has never seen would be a node unable to tell the
 * truth until a frontend release caught up.
 */
const receipt = { spanId: 'a1', name: 'policy.loaded', at: '2026-12-28T20:39:01.000Z' };

describe('the session receipt stream', () => {
  it('accepts one receipt per span, with the name verbatim', () => {
    const parsed = sessionReceiptsSchema.parse({ version: '1', sessionId: 's-cohort', receipts: [receipt] });
    expect(parsed.receipts[0]?.name).toBe('policy.loaded');
  });

  /** A node that starts writing a new span needs no frontend release first. */
  it('accepts a span name no release has a sentence for', () => {
    const unknown = { ...receipt, name: 'agent.rehearsal' };
    expect(sessionReceiptsSchema.safeParse({ version: '1', sessionId: 's', receipts: [unknown] }).success).toBe(true);
  });

  /** The whole of the CTO's decision, as a parser can hold it. */
  it('refuses a sentence or a screen state travelling with a receipt', () => {
    for (const extra of [{ text: 'The boundary was loaded' }, { state: 'done' }]) {
      const result = sessionReceiptsSchema.safeParse({
        version: '1',
        sessionId: 's',
        receipts: [{ ...receipt, ...extra }],
      });
      expect(result.success).toBe(false);
    }
  });

  it('carries an attribute as the label and value the receipt itself holds', () => {
    const parsed = sessionReceiptsSchema.parse({
      version: '1',
      sessionId: 's',
      receipts: [{ ...receipt, attributes: [{ label: 'policy.hash', value: 'sha256/abc' }] }],
    });
    expect(parsed.receipts[0]?.attributes?.[0]).toEqual({ label: 'policy.hash', value: 'sha256/abc' });
  });

  /** A span written as one point in time has no duration, and says so by absence. */
  it('leaves a duration out rather than reporting a zero', () => {
    expect(
      sessionReceiptsSchema.parse({ version: '1', sessionId: 's', receipts: [receipt] }).receipts[0]?.durationMs,
    ).toBeUndefined();
  });
});

describe('the console documents', () => {
  it('reads the boundary sentence out of the signed set, slot by slot', () => {
    const parsed = consoleBoundarySchema.parse({
      version: '1',
      slots: [{ id: 'minimum', value: '10', effect: 'permit', source: 'clinic-aggregates' }],
      cedarSource: '@id("clinic-aggregates")\npermit (principal, action, resource);',
      policyHash: `sha256/${'a'.repeat(43)}`,
    });
    expect(parsed.slots[0]?.source).toBe('clinic-aggregates');
  });

  /** Three laboratories are three outcomes and one result, never one outcome. */
  it('counts the decisions and names what the session produced', () => {
    const parsed = consoleSessionsSchema.parse({
      version: '1',
      sessions: [
        {
          id: 's-cohort',
          participants: ['Pharma', 'Clinic', 'Lab A'],
          end: 'range',
          outcomes: { admitted: 2, declined: 1, blocked: 1 },
          startedAt: '2026-12-28T20:39:00.000Z',
          endedAt: '2026-12-28T20:43:38.000Z',
        },
      ],
    });
    expect(parsed.sessions[0]?.outcomes.blocked).toBe(1);
    expect(parsed.sessions[0]?.verdict).toBeUndefined();
  });

  /** An open session has no duration to render, and no field to invent one in. */
  it('leaves the end time out while a session is still open', () => {
    const open = {
      id: 's-cohort',
      participants: ['Clinic'],
      end: 'none' as const,
      outcomes: { admitted: 0, declined: 0, blocked: 0 },
      startedAt: '2026-12-28T20:39:00.000Z',
    };
    expect(consoleSessionsSchema.safeParse({ version: '1', sessions: [open] }).success).toBe(true);
  });
});

describe('the verify run', () => {
  const run = {
    version: '1' as const,
    sessionId: 's-cohort',
    verdict: 'VERIFIED' as const,
    ranAt: '2026-12-28T20:50:00.000Z',
    anchor: { digest: 'sha256:4b18e2c7', pinnedAt: '2026-12-26T09:00:00.000Z' },
    counts: { receipts: 68, nodes: 5 },
    bundlePath: 'recordings/2026-12-28/s-cohort',
    checks: [{ id: 'manifest', state: 'pass' as const }],
    transcript: [{ kind: 'headline' as const, text: 'VERIFIED', tone: 'ok' as const }],
  };

  it('carries the CLI’s own steps and its transcript verbatim', () => {
    const parsed = verifyRunSchema.parse(run);
    expect(parsed.checks[0]).toEqual({ id: 'manifest', state: 'pass' });
    expect(parsed.transcript[0]?.text).toBe('VERIFIED');
  });

  /** A claim that could not be checked either way is not a failure. */
  it('has a state for a step that could not be checked', () => {
    const unproven = { ...run, checks: [{ id: 'psi', state: 'unproven' }] };
    expect(verifyRunSchema.safeParse(unproven).success).toBe(true);
  });

  it('refuses a sentence of the screen’s next to a step', () => {
    const withText = { ...run, checks: [{ id: 'manifest', state: 'pass', text: 'Every file is the one named' }] };
    expect(verifyRunSchema.safeParse(withText).success).toBe(false);
  });
});
