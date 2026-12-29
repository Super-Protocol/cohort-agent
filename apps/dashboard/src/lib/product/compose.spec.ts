import type { SessionReceiptView } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import type { BoardState, PeerHandshake } from '@/lib/session';
import {
  actGroupOf,
  elapsedOf,
  formatDuration,
  lastRequestsOf,
  railReceiptsOf,
  receiptGroupsOf,
  sessionSubtitleOf,
  sessionSummariesOf,
  verifyChecksOf,
  verifyLinesOf,
} from './compose';

const receipt = (name: string, extra: Partial<SessionReceiptView> = {}): SessionReceiptView => ({
  spanId: name.replace(/\W/g, ''),
  name,
  at: '2026-12-28T20:39:04.000Z',
  ...extra,
});

const peerOf = (name: string, peer: Partial<PeerHandshake> = {}): PeerHandshake =>
  ({
    peer: { name, role: 'lab', hostname: `${name}.example`, evidenceDigest: 'a'.repeat(64) },
    steps: [],
    ...peer,
  }) as PeerHandshake;

describe('railReceiptsOf', () => {
  /** The rail interpolates four attributes; it must not see the other two. */
  it('hands the rail only the fields its sentences interpolate', () => {
    const [rail] = railReceiptsOf([
      receipt('handshake.outcome', {
        peer: 'Lab A',
        outcome: 'ADMITTED',
        durationMs: 41,
        attributes: [{ label: 'stage', value: 'boundary' }],
      }),
    ]);
    expect(rail).toEqual({
      spanId: 'handshakeoutcome',
      name: 'handshake.outcome',
      at: '2026-12-28T20:39:04.000Z',
      peer: 'Lab A',
      outcome: 'ADMITTED',
    });
  });
});

describe('actGroupOf', () => {
  it('groups by the span name the node wrote, as a prefix rule', () => {
    expect(actGroupOf('handshake.peer.tls')).toBe('handshake');
    expect(actGroupOf('handshake.policy.evaluate')).toBe('handshake');
    expect(actGroupOf('agent.model.call')).toBe('agent');
    expect(actGroupOf('psi.run')).toBe('sealed');
    expect(actGroupOf('egress.message')).toBe('crossed');
  });

  /** A span this release has never seen is filed, never dropped. */
  it('files a span it does not know rather than losing it', () => {
    expect(actGroupOf('agent.rehearsal')).toBe('agent');
    expect(actGroupOf('policy.loaded')).toBe('other');
    expect(actGroupOf('something.new')).toBe('other');
  });
});

describe('receiptGroupsOf', () => {
  const self = 'Clinic';

  it('keeps one row per receipt, in the order the node wrote them', () => {
    const groups = receiptGroupsOf(
      [receipt('agent.model.call'), receipt('agent.model.call', { spanId: 'c2' }), receipt('psi.run')],
      { self, peers: [] },
    );
    expect(groups.map((group) => group.spans.length)).toEqual([2, 1]);
  });

  it('reads the detail line off the receipt and nothing else', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { peer: 'Lab A', outcome: 'ADMITTED' }),
        receipt('egress.message', { peer: 'Pharma', schema: 'CohortCriteria', direction: 'in' }),
        receipt('policy.loaded'),
      ],
      { self, peers: [] },
    );
    const details = groups.flatMap((group) => group.spans).map((span) => span.detail);
    expect(details).toEqual(['Clinic → Lab A · ADMITTED', 'CohortCriteria · Pharma → Clinic', 'Clinic']);
  });

  /**
   * The whole reason the strip is data and not a constant: four passes drawn
   * under a BLOCKED outcome would be this screen asserting the opposite of the
   * receipt it is drawn on.
   */
  it('draws a handshake outcome’s four checks from that peer’s own steps', () => {
    const blocked = peerOf('Lab C', {
      outcome: 'BLOCKED',
      steps: [
        { id: 'evidence', state: 'pass' },
        { id: 'chain', state: 'pass' },
        { id: 'digest', state: 'fail' },
        { id: 'boundary', state: 'skipped' },
      ],
    });
    const [group] = receiptGroupsOf([receipt('handshake.outcome', { peer: 'Lab C', outcome: 'BLOCKED' })], {
      self,
      peers: [blocked],
    });
    expect(group.spans[0].checks).toEqual(['pass', 'pass', 'fail', 'skipped']);
  });

  it('draws no strip at all for an outcome it has no peer for', () => {
    const [group] = receiptGroupsOf([receipt('handshake.outcome', { peer: 'Lab D', outcome: 'ADMITTED' })], {
      self,
      peers: [],
    });
    expect(group.spans[0].checks).toBeUndefined();
  });

  /** A hostname is shown in full, never shortened — it is the trust domain. */
  it('classifies an attribute by its label, and shows the rest in full', () => {
    const [group] = receiptGroupsOf(
      [
        receipt('handshake.outcome', {
          peer: 'Lab A',
          outcome: 'ADMITTED',
          attributes: [
            { label: 'outcome', value: 'ADMITTED' },
            { label: 'exchange.hash', value: 'c0a81f47' },
            { label: 'peer.hostname', value: 'lab-a.example' },
            { label: 'stage', value: 'boundary' },
          ],
        }),
      ],
      { self, peers: [] },
    );
    expect(group.spans[0].attributes?.map((attribute) => attribute.kind)).toEqual([
      'outcome',
      'identifier',
      'text',
      'text',
    ]);
  });

  /** ERROR is never rendered as a decision (ADR-003), so it is never a badge. */
  it('never renders an ERROR attribute as an outcome badge', () => {
    const [group] = receiptGroupsOf(
      [receipt('handshake.outcome', { attributes: [{ label: 'outcome', value: 'ERROR' }] })],
      { self, peers: [] },
    );
    expect(group.spans[0].attributes?.[0].kind).toBe('text');
  });
});

describe('formatDuration', () => {
  it('reads a duration the way the step took it', () => {
    expect(formatDuration(41)).toBe('41 ms');
    expect(formatDuration(2_000)).toBe('2 s');
    expect(formatDuration(102_000)).toBe('1 m 42 s');
  });

  /** A step written as one point in time did not take no time. */
  it('says an em dash rather than zero for a receipt with no duration', () => {
    expect(formatDuration()).toBe('—');
  });
});

describe('verifyChecksOf', () => {
  it('pairs each step id with this design’s sentence for it', () => {
    const [check] = verifyChecksOf([{ id: 'manifest', state: 'pass' }]);
    expect(check.text).toMatch(/manifest names/);
  });

  /** A CLI that gains a step reports it before this release has a line for it. */
  it('renders a step id it has no sentence for by its id', () => {
    const [check] = verifyChecksOf([{ id: 'anchor-freshness', state: 'unproven' }]);
    expect(check.text).toBe('anchor-freshness');
    expect(check.state).toBe('unproven');
  });
});

describe('verifyLinesOf', () => {
  it('keeps the CLI’s own classification of every line', () => {
    expect(
      verifyLinesOf([
        { kind: 'headline', text: 'VERIFIED', tone: 'ok' },
        { kind: 'dim', text: '  10 steps' },
      ]),
    ).toEqual([
      { kind: 'headline', text: 'VERIFIED', tone: 'ok' },
      { kind: 'dim', text: '  10 steps' },
    ]);
  });
});

describe('sessionSummariesOf', () => {
  const base = {
    id: 's-cohort',
    participants: ['Pharma', 'Clinic'],
    end: 'range' as const,
    outcomes: { admitted: 2, declined: 1, blocked: 1 },
    startedAt: '2026-12-28T20:39:04.000Z',
  };

  it('renders the start on the node’s clock and the duration from both ends', () => {
    const [session] = sessionSummariesOf([{ ...base, endedAt: '2026-12-28T20:43:42.000Z' }]);
    expect(session.startedAt).toBe('28 Dec 2026, 20:39 UTC');
    expect(session.duration).toBe('4 m 38 s');
  });

  /** An open session has an end it has not reached; nothing counts one to now. */
  it('shows no duration for a session that is still open', () => {
    const [session] = sessionSummariesOf([base]);
    expect(session.duration).toBe('—');
    expect(session.verdict).toBeUndefined();
  });
});

describe('lastRequestsOf', () => {
  it('is the schema of the last message that named the peer', () => {
    const requests = lastRequestsOf([
      receipt('egress.message', { peer: 'Lab A', schema: 'LabRequest', direction: 'out' }),
      receipt('egress.message', { spanId: 'a2', peer: 'Lab A', schema: 'PsiRound', direction: 'out' }),
      receipt('handshake.outcome', { peer: 'Lab B', outcome: 'DECLINED' }),
    ]);
    expect(requests).toEqual({ 'Lab A': 'PsiRound' });
  });

  /** A handshake records the exchange and the outcome, never what was asked. */
  it('has no entry for a peer that has only been handshaken', () => {
    expect(lastRequestsOf([receipt('handshake.outcome', { peer: 'Lab B', outcome: 'DECLINED' })])).toEqual({});
  });
});

describe('the session top bar', () => {
  const board = {
    header: {
      sessionId: 's-cohort',
      startedAt: '2026-12-28T20:39:04.000Z',
      observedAt: '2026-12-28T20:41:27.000Z',
      pinned: [],
    },
    act: 'question',
    organizations: [],
    peers: [],
  } as unknown as BoardState;

  it('carries only facts the node served', () => {
    expect(sessionSubtitleOf(board, 5)).toBe('Session s-cohort · 5 organizations · opened 20:39:04 UTC');
  });

  it('counts one organization as one, not as 1', () => {
    expect(sessionSubtitleOf(board, 1)).toContain('one organization');
  });

  /** The clock is the node's: two of its timestamps, never the browser's. */
  it('reads the elapsed time off the node’s own two timestamps', () => {
    expect(elapsedOf(board)).toBe('02:23');
  });

  it('shows no elapsed time for a node that has not said when it answered', () => {
    const unanswered = { ...board, header: { ...board.header, observedAt: undefined } } as BoardState;
    expect(elapsedOf(unanswered)).toBe('00:00');
  });
});
