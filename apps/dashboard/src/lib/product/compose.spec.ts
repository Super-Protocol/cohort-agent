import type { ConsolePeer, SessionReceipt, SessionSummary as SessionSummaryView } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { product } from '@/copy/product';
import type { BoardState, PeerHandshake } from '@/lib/session';
import type { BundleSpan } from '@/server/bundle';
import {
  actGroupOf,
  boundarySlotsOf,
  elapsedOf,
  formatDuration,
  peerRowsOf,
  peerRowsOfBoard,
  plural,
  receiptGroupsOf,
  refusalOf,
  sessionSubtitleOf,
  sessionSummariesOf,
  verifyChecksOf,
  verifyClaimOf,
} from './compose';

const receipt = (name: string, extra: Partial<SessionReceipt> = {}): SessionReceipt => ({
  spanId: name.replace(/\W/g, ''),
  name,
  at: '2026-12-28T20:39:04.000Z',
  ...extra,
});

const span = (spanId: string, extra: Partial<BundleSpan> = {}): BundleSpan => ({
  spanId,
  name: 'handshake.outcome',
  startedAtMs: 1_000,
  endedAtMs: 1_041,
  attributes: [],
  ...extra,
});

const peerOf = (name: string, peer: Partial<PeerHandshake> = {}): PeerHandshake =>
  ({
    peer: { name, role: 'laboratory', hostname: `${name}.example`, evidenceDigest: 'a'.repeat(64) },
    steps: [],
    ...peer,
  }) as PeerHandshake;

describe('actGroupOf', () => {
  it('groups by the span name the node wrote, as a prefix rule', () => {
    expect(actGroupOf('handshake.peer.tls')).toBe('handshake');
    expect(actGroupOf('handshake.policy.evaluate')).toBe('handshake');
    expect(actGroupOf('agent.model.call')).toBe('agent');
    expect(actGroupOf('psi.run')).toBe('sealed');
    expect(actGroupOf('egress.message')).toBe('crossed');
  });

  /**
   * The ten records of the operator console (SUP-1389, ADR-010 §3.8): their own
   * group, because they are the only receipts a *person* is behind.
   */
  it('groups what a person applied under its own heading', () => {
    expect(actGroupOf('boundary.applied')).toBe('applied');
    expect(actGroupOf('peers.applied')).toBe('applied');
    expect(actGroupOf('settings.applied')).toBe('applied');
    expect(actGroupOf('session.started')).toBe('applied');
    expect(actGroupOf('session.closed')).toBe('applied');
    expect(actGroupOf('key.rotated')).toBe('applied');
    expect(actGroupOf('console.initialised')).toBe('applied');
    expect(actGroupOf('state.restored')).toBe('applied');
    expect(actGroupOf('set.imported')).toBe('applied');
  });

  /** A span this release has never seen is filed, never dropped. */
  it('files a span it does not know rather than losing it', () => {
    expect(actGroupOf('agent.rehearsal')).toBe('agent');
    /* A node saying which set it started with is not a person applying one, so
       it stays where it has always been (SUP-1389). */
    expect(actGroupOf('policy.loaded')).toBe('other');
    expect(actGroupOf('something.new')).toBe('other');
  });
});

describe('receiptGroupsOf', () => {
  const self = 'Clinic';
  const empty = { self, peers: [], spans: [] };

  it('keeps one row per receipt, in the order the node wrote them', () => {
    const groups = receiptGroupsOf(
      [receipt('agent.model.call'), receipt('agent.model.call', { spanId: 'c2' }), receipt('psi.run')],
      empty,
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
      empty,
    );
    const details = groups.flatMap((group) => group.spans).map((row) => row.detail);
    expect(details).toEqual(['Clinic → Lab A · ADMITTED', 'CohortCriteria · Pharma → Clinic', 'Clinic']);
  });

  /**
   * SUP-1363. The row said `BLOCKED` and nothing else, so a peer whose evidence
   * could not be read and a peer running a version nobody approved were the same
   * five letters — twenty-one of the first above one of the second.
   */
  it('says where a refusal stopped, in either spelling of the stage', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { peer: 'Lab C', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a2', peer: 'Lab C', outcome: 'BLOCKED', stage: 'attestation.digest' }),
        receipt('handshake.outcome', {
          spanId: 'a3',
          peer: 'Lab B',
          outcome: 'DECLINED',
          stage: 'boundary.counter-proposal',
        }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => [row.detail, row.refusal])).toEqual([
      ['Clinic → Lab C · BLOCKED', 'evidence could not be read'],
      ['Clinic → Lab C · BLOCKED', 'version not approved'],
      ['Clinic → Lab B · DECLINED', 'no version of the request both boundaries permit'],
    ]);
  });

  /** An admitted handshake stopped nowhere, and a stage with no word is still a stage. */
  it('leaves an admitted row alone and renders a stage it has no word for', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { peer: 'Lab A', outcome: 'ADMITTED', stage: 'boundary.admitted' }),
        receipt('handshake.outcome', {
          spanId: 'a2',
          peer: 'Lab A',
          outcome: 'BLOCKED',
          stage: 'attestation.rehearsal',
        }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => [row.detail, row.refusal])).toEqual([
      ['Clinic → Lab A · ADMITTED', undefined],
      ['Clinic → Lab A · BLOCKED', 'attestation.rehearsal'],
    ]);
  });

  /**
   * SUP-1363, the other half: five identical refusals above a peer the same
   * screen reports ADMITTED. Every receipt keeps its row — a list that hid a
   * refusal could hide any refusal — and each superseded one says so.
   */
  it('marks a refusal that was asked again with what the asking ended in', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { spanId: 'a1', peer: 'Lab A', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a2', peer: 'Lab A', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a3', peer: 'Lab A', outcome: 'ADMITTED' }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => [row.id, row.retried])).toEqual([
      ['a1', 'asked again · ended ADMITTED'],
      ['a2', 'asked again · ended ADMITTED'],
      ['a3', undefined],
    ]);
  });

  /** The refusal that stood is the one with no mark on it. */
  it('leaves the last refusal of a run unmarked, whatever it ended in', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { spanId: 'a1', peer: 'Lab C', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a2', peer: 'Lab C', outcome: 'BLOCKED', stage: 'attestation.digest' }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => row.retried)).toEqual(['asked again · ended BLOCKED', undefined]);
  });

  /**
   * The run is what bounds the claim. A later outcome for another peer closes it,
   * so the end of one conversation is never reported as the end of another — and
   * a peer whose own asking ended in a refusal is not laundered by the next
   * peer's admission.
   */
  it('never borrows another peer’s ending', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { spanId: 'a1', peer: 'Lab C', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a2', peer: 'Lab A', outcome: 'ADMITTED' }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => row.retried)).toEqual([undefined, undefined]);
  });

  /**
   * An ADMITTED earlier in a run is not a refusal, and the pharma side of the
   * recorded session is exactly that: admitted as a responder, then asked back.
   */
  it('marks refusals only, never an outcome that admitted something', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { spanId: 'a1', peer: 'Pharma', outcome: 'ADMITTED' }),
        receipt('handshake.outcome', { spanId: 'a2', peer: 'Pharma', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a3', peer: 'Pharma', outcome: 'ADMITTED' }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => row.retried)).toEqual([undefined, 'asked again · ended ADMITTED', undefined]);
  });

  /**
   * A hostname the pack does not approve has no display name, so "the same peer"
   * is a question this screen cannot answer about it — and it answers none.
   */
  it('marks nothing on a receipt that names no peer', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { spanId: 'a1', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a2', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a3', outcome: 'ADMITTED' }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => row.retried)).toEqual([undefined, undefined, undefined]);
  });

  /**
   * One attempt is two receipts — the peer verifier's refusal with the bare
   * stage and the node's outcome with the prefixed one — so the last word of a
   * run is its final *attempt* and not its final *receipt*. Reading the receipt
   * marked the other half of a run-ending refusal as "asked again" about itself:
   * on the recording, one of Laboratory C's two `version not approved` rows said
   * `asked again · ended BLOCKED` about the one refusal the arc is built on (CTO,
   * 2026-12-30).
   */
  it('leaves both receipts of a run-ending attempt unmarked, bare spelling first', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { spanId: 'a1', peer: 'Lab C', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a2', peer: 'Lab C', outcome: 'BLOCKED', stage: 'attestation.tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a3', peer: 'Lab C', outcome: 'BLOCKED', stage: 'digest' }),
        receipt('handshake.outcome', { spanId: 'a4', peer: 'Lab C', outcome: 'BLOCKED', stage: 'attestation.digest' }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => row.retried)).toEqual([
      'asked again · ended BLOCKED',
      'asked again · ended BLOCKED',
      undefined,
      undefined,
    ]);
  });

  /**
   * And in the other order, which is the one the recording puts Laboratory A's
   * pairs in: both are written in the same microsecond and the stream breaks the
   * tie by span id, so neither spelling is reliably first.
   */
  it('leaves both receipts of a run-ending attempt unmarked, prefixed spelling first', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { spanId: 'a1', peer: 'Lab C', outcome: 'BLOCKED', stage: 'attestation.tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a2', peer: 'Lab C', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a3', peer: 'Lab C', outcome: 'BLOCKED', stage: 'attestation.digest' }),
        receipt('handshake.outcome', { spanId: 'a4', peer: 'Lab C', outcome: 'BLOCKED', stage: 'digest' }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => row.retried)).toEqual([
      'asked again · ended BLOCKED',
      'asked again · ended BLOCKED',
      undefined,
      undefined,
    ]);
  });

  /**
   * The rule's own failure, and it withholds rather than invents: where every
   * attempt of a run stopped at the same stage and the run ended there too, the
   * whole run reads as one long final attempt and nothing in it is marked. The
   * stream carries nothing that would tell those attempts apart.
   */
  it('marks nothing in a run whose every attempt stopped at the same stage', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { spanId: 'a1', peer: 'Lab C', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a2', peer: 'Lab C', outcome: 'BLOCKED', stage: 'attestation.tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a3', peer: 'Lab C', outcome: 'BLOCKED', stage: 'tls-pin' }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => row.retried)).toEqual([undefined, undefined, undefined]);
  });

  /**
   * A run that ends in `ERROR` ends in a handshake that could not finish, which
   * is never rendered as a decision (ADR-001 item 5). The refusals before it were
   * still asked again, and the mark says that and no more.
   */
  it('says a refusal was asked again without naming an ending that is not a decision', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { spanId: 'a1', peer: 'Lab B', outcome: 'BLOCKED', stage: 'tls-pin' }),
        receipt('handshake.outcome', { spanId: 'a2', peer: 'Lab B', outcome: 'ERROR', stage: 'error.protocol' }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => row.retried)).toEqual(['asked again', undefined]);
  });

  /** ERROR is never rendered as a decision, so it is never rendered as a retried one. */
  it('does not call a handshake that could not finish a refusal', () => {
    const groups = receiptGroupsOf(
      [
        receipt('handshake.outcome', { spanId: 'a1', peer: 'Lab B', outcome: 'ERROR' }),
        receipt('handshake.outcome', { spanId: 'a2', peer: 'Lab B', outcome: 'ADMITTED' }),
      ],
      empty,
    );
    expect(groups[0].spans.map((row) => row.retried)).toEqual([undefined, undefined]);
  });

  /**
   * The split the contract draws: the stream is the list and its order, the
   * published bundle is where the signed bytes a reader can re-hash come from.
   */
  it('takes attributes and the duration from the bundle, by span id', () => {
    const [group] = receiptGroupsOf([receipt('psi.run', { spanId: 'a9' })], {
      ...empty,
      spans: [
        span('a9', {
          name: 'psi.run',
          startedAtMs: 10,
          endedAtMs: 2_010,
          attributes: [{ label: 'cohort.psi.protocol', value: 'ecdh-psi-p256' }],
        }),
      ],
    });
    expect(group.spans[0].duration).toBe('2 s');
    expect(group.spans[0].attributes).toEqual([{ label: 'cohort.psi.protocol', value: 'ecdh-psi-p256', kind: 'text' }]);
  });

  /** A receipt whose signed form is not published yet has no attributes to show. */
  it('renders a receipt the bundle has not got as an absence, not as a blank', () => {
    const [group] = receiptGroupsOf([receipt('psi.run', { spanId: 'a9' })], empty);
    expect(group.spans[0].duration).toBe('—');
    expect(group.spans[0].attributes).toBeUndefined();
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
      ...empty,
      peers: [blocked],
    });
    expect(group.spans[0].checks).toEqual(['pass', 'pass', 'fail', 'skipped']);
  });

  it('draws no strip at all for an outcome it has no peer for', () => {
    const [group] = receiptGroupsOf([receipt('handshake.outcome', { peer: 'Lab D', outcome: 'ADMITTED' })], empty);
    expect(group.spans[0].checks).toBeUndefined();
  });

  /** The receipt's own keys, `cohort.` prefix and all: that is what a reader re-hashes. */
  it('classifies an attribute by its value and keeps the key verbatim', () => {
    const [group] = receiptGroupsOf([receipt('handshake.outcome', { spanId: 'a1' })], {
      ...empty,
      spans: [
        span('a1', {
          attributes: [
            { label: 'cohort.outcome', value: 'ADMITTED' },
            { label: 'cohort.exchange.hash', value: 'sha256/W18uro1hdYfTT8Ii8BASj5VwSapMzWEof-43nehBCXI' },
            { label: 'cohort.peer.hostname', value: 'lab-a.example' },
            { label: 'cohort.stage', value: 'boundary.admitted' },
          ],
        }),
      ],
    });
    expect(group.spans[0].attributes?.map((attribute) => [attribute.label, attribute.kind])).toEqual([
      ['cohort.outcome', 'outcome'],
      ['cohort.exchange.hash', 'identifier'],
      ['cohort.peer.hostname', 'text'],
      ['cohort.stage', 'text'],
    ]);
  });

  /**
   * SUP-1349. `IDENTIFIER_LABEL` matched any key whose tail was `id`, so the
   * boundary engine's `evaluation.id` — `clinic:responder:0`, the organization
   * that ran the evaluation and the side it ran — was read as `sha256:`-style
   * framing plus a hash: `clinic:` dropped, the rest cut and grouped in fours.
   * The signed bytes carry the whole thing, and so does the screen.
   */
  it('renders an identifier a person wrote whole, not as a hash', () => {
    const [group] = receiptGroupsOf([receipt('handshake.policy.evaluate', { spanId: 'a1' })], {
      ...empty,
      spans: [
        span('a1', {
          name: 'handshake.policy.evaluate',
          attributes: [
            { label: 'cohort.evaluation.id', value: 'clinic:responder:0' },
            { label: 'cohort.session_id', value: 's-cohort' },
            { label: 'cohort.agent.dataset_id', value: 'clinic-records' },
            {
              label: 'cohort.node.spiffe_id',
              value: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/6aebb6db0e35',
            },
          ],
        }),
      ],
    });
    expect(group.spans[0].attributes).toEqual([
      { label: 'cohort.evaluation.id', value: 'clinic:responder:0', kind: 'text' },
      { label: 'cohort.session_id', value: 's-cohort', kind: 'text' },
      { label: 'cohort.agent.dataset_id', value: 'clinic-records', kind: 'text' },
      {
        label: 'cohort.node.spiffe_id',
        value: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/6aebb6db0e35',
        kind: 'text',
      },
    ]);
  });

  /** And a digest is still a digest under a key no label rule would have caught. */
  it('shortens a digest whatever key it arrives under', () => {
    const [group] = receiptGroupsOf([receipt('handshake.peer.identity', { spanId: 'a1' })], {
      ...empty,
      spans: [
        span('a1', {
          name: 'handshake.peer.identity',
          attributes: [
            { label: 'cohort.peer.identity_key_kid', value: 'wMrdlU1mUP7kUJl_gvHFM-7Dl0B2wQQ-rc_KCSPASqk' },
            { label: 'cohort.token.chain_id', value: '525f32490834524d' },
          ],
        }),
      ],
    });
    expect(group.spans[0].attributes?.map((attribute) => attribute.kind)).toEqual(['identifier', 'identifier']);
  });

  /** ERROR is never rendered as a decision (ADR-003), so it is never a badge. */
  it('never renders an ERROR attribute as an outcome badge', () => {
    const [group] = receiptGroupsOf([receipt('handshake.outcome', { spanId: 'a1' })], {
      ...empty,
      spans: [span('a1', { attributes: [{ label: 'cohort.outcome', value: 'ERROR' }] })],
    });
    expect(group.spans[0].attributes?.[0].kind).toBe('text');
  });
});

describe('formatDuration', () => {
  it('reads a duration the way the step took it', () => {
    expect(formatDuration(41)).toBe('41 ms');
    expect(formatDuration(2_000)).toBe('2 s');
    expect(formatDuration(102_000)).toBe('1 m 42 s');
  });

  /** A step that took less than a millisecond did not take no time. */
  it('never rounds a duration down to zero', () => {
    expect(formatDuration(0.014)).toBe('< 1 ms');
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

/**
 * What the verdict area says on a live node with no verdict (SUP-1355).
 *
 * The screen said "No verify run yet" here while its own receipt list filled up
 * in front of the reader. The replacement is not a softer absence: it is the
 * session's own state, in the present tense, out of the two facts the node serves.
 */
describe('verifyClaimOf', () => {
  const open: SessionSummaryView = {
    id: 's-clinic',
    participants: ['Clinic', 'Pharma'],
    end: 'none',
    outcomes: { admitted: 1, declined: 0, blocked: 0 },
    startedAt: '2026-12-28T20:34:08.000Z',
    open: { agreements: 1, gateSessions: 1 },
    stoppable: true,
  };
  const finished: SessionSummaryView = { ...open, end: 'range', endedAt: '2026-12-28T20:41:50.000Z' };

  it('counts the receipts the screen is already showing, in the present tense', () => {
    expect(verifyClaimOf(47, [open], 's-clinic').headline).toBe('Session running · 47 receipts written so far');
  });

  /**
   * The header gets the shape it has under a verdict, not the banner's sentence:
   * a header repeating the H1 100px below it leaves the reader with one fact twice
   * and the bundle's facts nowhere (Design Engineer, 2026-12-30).
   */
  it('gives the header what the bundle holds and when the session opened', () => {
    const claim = verifyClaimOf(47, [open], 's-clinic', '2026-12-28T20:34:08.000Z');
    expect(claim.headerNote).toBe('47 receipts · session opened 20:34 UTC');
    expect(claim.headerNote).not.toBe(claim.headline);
  });

  /** Every count on this screen is live, so every count has to agree with its noun. */
  it('says one receipt rather than 1 receipts', () => {
    expect(verifyClaimOf(1, [open], 's-clinic').headline).toBe('Session running · 1 receipt written so far');
    expect(verifyClaimOf(1, [finished], 's-clinic', '2026-12-28T20:34:08.000Z').headerNote).toBe(
      '1 receipt · session opened 20:34 UTC',
    );
  });

  /** `endedAt` is the receipt that carried the answer out — the node's own fact. */
  it('says the session ended once the node serves an end for it', () => {
    expect(verifyClaimOf(68, [finished], 's-clinic').headline).toBe('Session ended · 68 receipts written');
  });

  /**
   * An end is this session's or it is nobody's: a node holding a row for another
   * session that finished says nothing about the one on screen.
   */
  it('reads the end of this session and not of another row', () => {
    expect(verifyClaimOf(5, [{ ...finished, id: 's-other' }], 's-clinic').headline).toContain('Session running');
    expect(verifyClaimOf(5, [], 's-clinic').headline).toContain('Session running');
  });

  /**
   * Neither sentence claims a verdict, because there is none — and neither is the
   * empty state it replaced: "No verify run yet" is for a screen with no node
   * behind it, and a deployment always knows which of these two is true of it.
   */
  it('never says anything was verified, and never says nothing happened', () => {
    for (const claim of [verifyClaimOf(1, [open], 's-clinic'), verifyClaimOf(1, [finished], 's-clinic')]) {
      const said = `${claim.headline} ${claim.note}`;
      expect(said).not.toMatch(/verified/i);
      expect(said).not.toContain(product.receipts.noRun);
      expect(claim.headline).toContain('1 receipt');
    }
  });
});

describe('plural', () => {
  it('agrees the noun with the count', () => {
    expect(plural(0, 'receipt')).toBe('0 receipts');
    expect(plural(1, 'receipt')).toBe('1 receipt');
    expect(plural(2, 'node')).toBe('2 nodes');
  });

  it('takes an irregular plural where there is one', () => {
    expect(plural(1, 'party', 'parties')).toBe('1 party');
    expect(plural(3, 'party', 'parties')).toBe('3 parties');
  });
});

/** The refusal a reader reads when a loaded report is not about this session. */
describe('refusalOf', () => {
  it('names both sides of what did not match', () => {
    expect(refusalOf({ reason: 'other-session', theirs: 's-cohort', ours: 's-clinic' })).toBe(
      'That report is a verdict over session s-cohort. This node is serving s-clinic.',
    );
    expect(refusalOf({ reason: 'other-anchor', theirs: 'pharma, lab-a', ours: 'clinic' })).toContain(
      'anchored pharma, lab-a',
    );
  });

  it('has a line for a file that is not a report and for a node with no bundle', () => {
    expect(refusalOf({ reason: 'not-a-report' })).toContain('not a verify report');
    expect(refusalOf({ reason: 'no-bundle' })).toContain('no bundle');
  });

  /** The report of an earlier run of the same chart: same name, another session. */
  it('says a run ended before these receipts began', () => {
    expect(refusalOf({ reason: 'other-run', theirs: '20:34 – 20:41', ours: '21:10' })).toContain('20:34 – 20:41');
  });

  /** One line each: the refusal is read off the frame, not out of a log. */
  it('is one line, every time', () => {
    for (const reason of ['not-a-report', 'other-session', 'other-anchor', 'other-run', 'no-bundle'] as const) {
      const line = refusalOf({ reason, theirs: 'a', ours: 'b' });
      expect(line).not.toContain('\n');
      expect(line.length).toBeLessThanOrEqual(120);
    }
  });
});

describe('sessionSummariesOf', () => {
  const base = {
    id: 's-cohort',
    participants: ['Pharma', 'Clinic'],
    end: 'range' as const,
    outcomes: { admitted: 2, declined: 1, blocked: 1 },
    startedAt: '2026-12-28T20:39:04.000Z',
    open: { agreements: 0, gateSessions: 0 },
    stoppable: true,
  };

  it('renders the start on the node’s clock and the length from both ends', () => {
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

  /** The verdict is the report's, and only for the session the report covers. */
  it('takes the verdict from a verify run over that same session', () => {
    const verify = { sessionId: 's-cohort', verdict: 'VERIFIED' as const };
    expect(sessionSummariesOf([base], verify)[0].verdict).toBe('VERIFIED');
    expect(sessionSummariesOf([{ ...base, id: 'another' }], verify)[0].verdict).toBeUndefined();
  });
});

describe('boundarySlotsOf', () => {
  /**
   * The node serves the Cedar context attribute the rule is keyed on, because a
   * noun in that document would be English inside the measured node image.
   */
  it('gives the two forbid slots their noun and leaves every value alone', () => {
    const slots = boundarySlotsOf([
      { id: 'minimum', value: '10', effect: 'permit', source: 'clinic-aggregates' },
      { id: 'raw', value: 'rawRecords', effect: 'forbid', source: 'clinic-no-raw-records' },
      { id: 'free-text', value: 'freeText', effect: 'forbid', source: 'clinic-no-free-text' },
    ]);
    expect(slots.map((slot) => slot.value)).toEqual(['10', 'Raw records', 'free text']);
    expect(slots[1].source).toBe('clinic-no-raw-records');
  });
});

describe('peerRowsOf', () => {
  const peer = (overrides: Partial<ConsolePeer> = {}): ConsolePeer =>
    ({
      organization: 'lab-a',
      displayName: 'Lab A',
      hostname: 'lab-a.example',
      cloud: 'recording-cloud-2',
      cloudBuild: 'api-6d36444',
      approvedDigests: ['a'.repeat(64)],
      ...overrides,
    }) as ConsolePeer;

  /** One row per peer the officer approved, whether or not it has been asked. */
  it('shows an approved peer with no handshake yet, and no decision', () => {
    const [row] = peerRowsOf([peer()]);
    expect(row).toEqual({ name: 'Lab A', digest: 'a'.repeat(64) });
  });

  it('names the version this node observed, and marks one nobody approved', () => {
    const [row] = peerRowsOf([peer({ observedDigest: 'b'.repeat(64), outcome: 'BLOCKED' })]);
    expect(row.digest).toBe('b'.repeat(64));
    expect(row.mismatch).toBe(true);
    expect(row.outcome).toBe('BLOCKED');
  });

  /** ERROR is never a decision on this surface. */
  it('leaves the decision empty for a handshake that could not finish', () => {
    expect(peerRowsOf([peer({ outcome: 'ERROR' })])[0].outcome).toBeUndefined();
  });

  it('renders the last request out of the proposal this node admitted', () => {
    const [row] = peerRowsOf([
      peer({
        lastRequest: {
          outputKind: 'range',
          minSampleSize: 10,
          roundingWidth: 20,
          attributeClasses: ['diagnosis', 'biomarker'],
          rawRecords: false,
          freeText: false,
          purpose: 'cohort-feasibility',
        },
      }),
    ]);
    expect(row.request).toBe('range over diagnosis, biomarker, groups of 10+');
  });
});

describe('peerRowsOfBoard', () => {
  /** What the table can say when the console document is not served. */
  it('is the peers this node has spoken to, and nothing the pack adds', () => {
    const rows = peerRowsOfBoard([peerOf('Lab A', { outcome: 'ADMITTED' })]);
    expect(rows).toEqual([{ name: 'Lab A', digest: 'a'.repeat(64), outcome: 'ADMITTED' }]);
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
