import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { product } from '@/copy/product';
import {
  ACTS,
  agentActivityOf,
  channelStateOf,
  checkStatesOf,
  failedCheckOf,
  isLaboratory,
  isRequester,
  markOf,
  NOT_STARTED,
  nodeNameOf,
  partiesOf,
  ROLE,
  reasonOf,
  type SessionReceipt,
  sessionEventsOf,
} from './room';
import type { BoardState, HandshakeStep, PassportScopeState, PeerHandshake } from './session';

const SCOPE: PassportScopeState['scope'] = {
  attributeClasses: ['biomarker'],
  outputKinds: ['range'],
  kMin: 10,
  kMax: 20,
};

const steps = (...states: [HandshakeStep['id'], HandshakeStep['state']][]): HandshakeStep[] =>
  states.map(([id, state]) => ({ id, state }));

const peerOf = (overrides: Partial<PeerHandshake>): PeerHandshake => ({
  peer: {
    name: 'Lab A',
    role: 'lab',
    hostname: 'lab-a.example',
    evidenceDigest: 'sha256:0',
    cloudBuild: 'build',
    signerHardwareBound: true,
    evidenceFresh: true,
    channelEstablished: true,
  },
  steps: [],
  ...overrides,
});

describe('channelStateOf', () => {
  it('maps each outcome to the line the room draws', () => {
    expect(channelStateOf('ADMITTED')).toBe('live');
    expect(channelStateOf('DECLINED')).toBe('declined');
    expect(channelStateOf('BLOCKED')).toBe('cut');
  });

  it('draws nothing for a peer that has not answered', () => {
    expect(channelStateOf(undefined)).toBe('idle');
  });

  /** A configuration fault must not look like a privacy decision (ADR-003). */
  it('never renders ERROR as a decision', () => {
    expect(channelStateOf('ERROR')).toBe('idle');
  });
});

describe('checkStatesOf', () => {
  it('keeps the protocol order whatever order the steps arrive in', () => {
    const shuffled = steps(['boundary', 'pass'], ['evidence', 'pass'], ['digest', 'pass'], ['chain', 'pass']);
    expect(checkStatesOf(shuffled, 'ADMITTED')).toEqual(['pass', 'pass', 'pass', 'pass']);
  });

  /** The engine said no: amber, not red. A DECLINED peer did attest. */
  it('renders a boundary failure as declined when the outcome is DECLINED', () => {
    const declined = steps(['evidence', 'pass'], ['chain', 'pass'], ['digest', 'pass'], ['boundary', 'fail']);
    expect(checkStatesOf(declined, 'DECLINED')).toEqual(['pass', 'pass', 'pass', 'declined']);
  });

  /** What did not run is never drawn as failed. */
  it('leaves the checks after a BLOCKED failure skipped, not failed', () => {
    const blocked = steps(['evidence', 'pass'], ['chain', 'pass'], ['digest', 'fail'], ['boundary', 'skipped']);
    expect(checkStatesOf(blocked, 'BLOCKED')).toEqual(['pass', 'pass', 'fail', 'skipped']);
  });

  it('pads a handshake that has not started', () => {
    expect(checkStatesOf([])).toEqual(NOT_STARTED);
  });
});

describe('failedCheckOf', () => {
  it('names the check that stopped the handshake', () => {
    expect(failedCheckOf(steps(['evidence', 'pass'], ['chain', 'fail']))).toBe('chain');
  });

  it('is undefined when nothing failed', () => {
    expect(failedCheckOf(steps(['evidence', 'pass']))).toBeUndefined();
  });
});

describe('reasonOf', () => {
  /**
   * The failure this release exists to prevent: one constant per outcome, so a
   * peer blocked at the proof read "running an unapproved version".
   */
  it('says what actually stopped the handshake, not what usually does', () => {
    const atProof = peerOf({
      outcome: 'BLOCKED',
      steps: steps(['evidence', 'fail'], ['chain', 'skipped'], ['digest', 'skipped'], ['boundary', 'skipped']),
    });
    const atChain = peerOf({
      outcome: 'BLOCKED',
      steps: steps(['evidence', 'pass'], ['chain', 'fail'], ['digest', 'skipped'], ['boundary', 'skipped']),
    });
    const atVersion = peerOf({
      outcome: 'BLOCKED',
      steps: steps(['evidence', 'pass'], ['chain', 'pass'], ['digest', 'fail'], ['boundary', 'skipped']),
    });

    expect(reasonOf(atProof)).not.toBe(reasonOf(atChain));
    expect(reasonOf(atChain)).not.toBe(reasonOf(atVersion));
    expect(reasonOf(atProof)).not.toMatch(/version/i);
    expect(reasonOf(atChain)).not.toMatch(/version/i);
    expect(reasonOf(atVersion)).toMatch(/version/i);
  });

  it('interpolates the counter-proposal and the passport ceiling', () => {
    const declined = peerOf({
      outcome: 'DECLINED',
      steps: steps(['evidence', 'pass'], ['chain', 'pass'], ['digest', 'pass'], ['boundary', 'fail']),
      diagnostic: {
        decision: false,
        reason: 'no matching permit',
        policyIds: ['clinic-aggregates'],
        engineVersion: '4.5.1',
        counterProposal: { field: 'minSampleSize', from: 10, to: 50, refusedBy: 'within-passport-ceiling' },
      },
    });
    expect(reasonOf(declined, SCOPE)).toBe('Wants groups of 50+. We allow 10–20. No overlap.');
  });

  /** With no scope to compare against there is no sentence of ours to write. */
  it('falls back to the rules line when the passport is not on screen', () => {
    const declined = peerOf({
      outcome: 'DECLINED',
      steps: steps(['evidence', 'pass'], ['chain', 'pass'], ['digest', 'pass'], ['boundary', 'fail']),
    });
    expect(reasonOf(declined)).toMatch(/rules/);
  });

  /** When this release has no template, the engine's own line is rendered. */
  it('renders the engine line for a DECLINED that did not stop at the boundary', () => {
    const odd = peerOf({
      outcome: 'DECLINED',
      steps: steps(['evidence', 'pass'], ['chain', 'fail']),
      diagnostic: { decision: false, reason: 'policy set unavailable', policyIds: [], engineVersion: '4.5.1' },
    });
    expect(reasonOf(odd, SCOPE)).toBe('policy set unavailable');
  });

  /**
   * A BLOCKED peer with no failed check on record (SUP-1312, carry-over from the
   * review of PR #53). There is no check to name, so the only thing the outcome
   * itself says is that it stopped — naming the version would be the screen
   * picking a reason the receipts do not carry.
   */
  it('says only that it stopped when no check is on record for a BLOCKED peer', () => {
    const blocked = peerOf({ outcome: 'BLOCKED', steps: [] });
    expect(reasonOf(blocked, SCOPE)).toBe('Stopped before any data moved.');
    expect(reasonOf(blocked, SCOPE)).not.toMatch(/version/i);
  });

  /** The engine's own line still wins over a sentence of ours when there is one. */
  it('renders the engine line for a BLOCKED peer that recorded one', () => {
    const blocked = peerOf({
      outcome: 'BLOCKED',
      steps: [],
      diagnostic: { decision: false, reason: 'evidence bundle unavailable', policyIds: [], engineVersion: '4.5.1' },
    });
    expect(reasonOf(blocked, SCOPE)).toBe('evidence bundle unavailable');
  });

  it('says only that a peer has a boundary before it has been contacted', () => {
    expect(reasonOf(peerOf({}))).toMatch(/boundary/i);
  });

  /** Twelve words at most, per card (CEO, 2026-12-29). */
  it('keeps every sentence inside the twelve-word ceiling', () => {
    const cases = [
      peerOf({ outcome: 'ADMITTED', steps: steps(['evidence', 'pass']) }),
      peerOf({ outcome: 'BLOCKED', steps: steps(['evidence', 'fail']) }),
      peerOf({ outcome: 'BLOCKED', steps: steps(['evidence', 'pass'], ['chain', 'fail']) }),
      peerOf({ outcome: 'BLOCKED', steps: steps(['evidence', 'pass'], ['chain', 'pass'], ['digest', 'fail']) }),
      peerOf({}),
    ];
    for (const peer of cases) expect(reasonOf(peer, SCOPE).split(/\s+/).length).toBeLessThanOrEqual(12);
  });
});

describe('markOf', () => {
  it('takes the first and last initial of a multi-word name', () => {
    expect(markOf('Lab A')).toBe('LA');
    expect(markOf('Regional University Teaching Hospital')).toBe('RH');
  });

  it('takes two letters of a single word', () => {
    expect(markOf('Clinic')).toBe('CL');
    expect(markOf('Pharma')).toBe('PH');
  });

  it('survives whitespace a pack might carry', () => {
    expect(markOf('  Lab   B  ')).toBe('LB');
    expect(markOf('')).toBe('??');
  });
});

describe('sessionEventsOf', () => {
  const at = (seconds: number) => `2026-12-28T20:39:${String(seconds).padStart(2, '0')}Z`;
  const receipt = (spanId: string, name: string, extra: Partial<SessionReceipt> = {}): SessionReceipt => ({
    spanId,
    name,
    at: at(Number(spanId)),
    ...extra,
  });

  it('folds consecutive receipts of the same span into one row', () => {
    const events = sessionEventsOf(
      [receipt('1', 'agent.model.call'), receipt('2', 'agent.model.call'), receipt('3', 'agent.model.call')],
      'question',
    );
    const past = events.filter((event) => event.state !== 'next');
    expect(past).toHaveLength(1);
    expect(past[0].receipt).toBe('agent.model.call × 3');
    expect(past[0].text).toContain('× 3');
  });

  /** Three different verdicts must not become one peer's verdict. */
  it('only interpolates an attribute the whole group agrees on', () => {
    const events = sessionEventsOf(
      [
        receipt('1', 'handshake.outcome', { peer: 'Lab A', outcome: 'ADMITTED' }),
        receipt('2', 'handshake.outcome', { peer: 'Lab B', outcome: 'DECLINED' }),
        receipt('3', 'handshake.outcome', { peer: 'Lab C', outcome: 'BLOCKED' }),
      ],
      'laboratories',
    );
    const folded = events.find((event) => event.name === 'handshake.outcome');
    expect(folded?.text).toBe('3 peers answered');
    expect(folded?.text).not.toMatch(/Lab [ABC]/);
  });

  it('names the peer when a single outcome row stands alone', () => {
    const events = sessionEventsOf(
      [receipt('1', 'handshake.outcome', { peer: 'Pharma', outcome: 'ADMITTED' })],
      'opening',
    );
    expect(events[0].text).toBe('Pharma was admitted');
  });

  it('renders a span it has no sentence for by name, with no guess', () => {
    const events = sessionEventsOf([receipt('1', 'agent.rehearsal')], 'question');
    expect(events[0].text).toBeUndefined();
    expect(events[0].receipt).toBe('agent.rehearsal');
  });

  it('marks the last receipt now and everything before it done', () => {
    const events = sessionEventsOf([receipt('1', 'policy.loaded'), receipt('2', 'agent.plan')], 'question');
    expect(events.map((event) => event.state).slice(0, 2)).toEqual(['done', 'now']);
  });

  /** A step that has not happened has no receipt and no time to show. */
  it('draws the acts ahead with no timestamp and no receipt chip', () => {
    const events = sessionEventsOf([receipt('1', 'policy.loaded')], 'laboratories');
    const ahead = events.filter((event) => event.state === 'next');
    expect(ahead.map((event) => event.name)).toEqual(['exchange', 'answer', 'proof']);
    for (const event of ahead) {
      expect(event.at).toBeUndefined();
      expect(event.receipt).toBeUndefined();
      expect(event.text).toBeTruthy();
    }
  });

  it('says how many receipts it left behind rather than dropping them quietly', () => {
    const many = Array.from({ length: 9 }, (_, index) => receipt(String(index + 1), `span.${index}`));
    const events = sessionEventsOf(many, 'answer', 5);
    expect(events[0].id).toBe('earlier');
    expect(events[0].text).toBe('4 earlier receipts');
    expect(events.filter((event) => event.state !== 'next')).toHaveLength(6);
  });

  it('reads the time off the receipt and never off the browser', () => {
    const events = sessionEventsOf([receipt('7', 'policy.loaded')], 'opening');
    expect(events[0].at).toBe('20:39:07');
  });
});

/**
 * The roles, checked against the packs that produce them.
 *
 * The Session Room selected its columns by `pharma` and `lab`, which no
 * organization pack has ever held: against a real node the sponsor's column and
 * all three laboratory columns were empty, and every story passed (SUP-1312).
 * A spelling can only be checked against the thing that writes it, so this reads
 * the committed packs rather than a constant of ours.
 */
describe('the roles a pack carries', () => {
  const policies = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../policies');

  const roles = readdirSync(policies, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(policies, entry.name, 'pack.json'))
    .map((path) => JSON.parse(readFileSync(path, 'utf8')) as { trust?: { boundary?: { role?: string } } })
    .map((pack) => pack.trust?.boundary?.role)
    .filter((role): role is string => role !== undefined);

  it('has something to check', () => {
    expect(roles.length).toBeGreaterThanOrEqual(5);
  });

  it('is the vocabulary the screen selects its columns by', () => {
    for (const role of roles) expect(Object.values(ROLE)).toContain(role);
  });

  it('is the vocabulary the screen has a word for', () => {
    for (const role of roles) expect(product.roles[role]).toBeTruthy();
  });

  it('tells the requester and the laboratories apart', () => {
    expect(isRequester('sponsor')).toBe(true);
    expect(isLaboratory('laboratory')).toBe(true);
    expect(isRequester('laboratory')).toBe(false);
    expect(isLaboratory('clinic')).toBe(false);
  });
});

/**
 * What the agent says it is doing, act by act.
 *
 * The mapper had no branch for the opening act and fell through to the answered
 * pair, so the first frame of every session — step 1 of 6, before a single
 * handshake — said a range had left the perimeter (SUP-1312). The cases below
 * are one per act, because that fall-through is only visible as a gap in a list.
 */
describe('agentActivityOf', () => {
  it('has its own line for every act, and none of them is another act’s', () => {
    const lines = ACTS.map((act) => agentActivityOf(act, { answered: act === 'answer' || act === 'proof' }));
    expect(new Set(lines.map((line) => line.title)).size).toBe(lines.length - 1);
    for (const line of lines) {
      expect(line.title).toBeTruthy();
      expect(line.detail).toBeTruthy();
    }
  });

  /** The frame a person sees first, and the claim it must not make. */
  it('claims nothing about an answer before anything has happened', () => {
    const opening = agentActivityOf('opening', { answered: false });
    expect(opening.title).not.toMatch(/answer/i);
    expect(opening.detail).not.toMatch(/range/i);
    expect(opening.title).toMatch(/four checks/i);
  });

  /**
   * A node reaches the answer act whenever a `CohortResult` crossed its
   * boundary either way, and the side that received nothing — a laboratory runs
   * the protocol and is sent no answer — has no result to speak of.
   */
  it('only says it answered when there is a result to say it about', () => {
    for (const act of ['answer', 'proof'] as const) {
      expect(agentActivityOf(act, { answered: true }).detail).toMatch(/range/i);
      expect(agentActivityOf(act, { answered: false }).detail).not.toMatch(/range/i);
    }
  });

  it('counts the model calls into the reading line when the node reports them', () => {
    expect(agentActivityOf('question', { answered: false, calls: 86 }).detail).toMatch(/^86 /);
    expect(agentActivityOf('question', { answered: false }).detail).not.toMatch(/^\d/);
  });
});

/**
 * Who is in the session, counted from the node's own pack first.
 *
 * An organization *card* waits for somebody else's verification, so a board
 * built only from cards left the node that is on screen out of its own
 * session — "Session s-clinic · 0 organizations" with the Clinic drawn beside
 * it (SUP-1312).
 */
describe('partiesOf', () => {
  const self = { name: 'Clinic', role: 'clinic', hostname: 'clinic.example', evidenceDigest: 'a', cloudBuild: 'b' };
  const board = (extra: Partial<BoardState> = {}): BoardState =>
    ({ header: {}, act: 'organizations', organizations: [], peers: [], self, ...extra }) as unknown as BoardState;

  it('counts this node before anybody has verified it', () => {
    expect(partiesOf(board())).toEqual([{ name: 'Clinic', live: false }]);
  });

  it('counts the organization that asked, whether or not it publishes a status', () => {
    const requester = { peer: { name: 'Pharma' }, steps: [], outcome: 'ADMITTED' } as unknown as PeerHandshake;
    expect(partiesOf(board({ requester })).map((party) => party.name)).toEqual(['Clinic', 'Pharma']);
  });

  /** Live is an open channel, which is the only such claim a node can make for itself. */
  it('is live once a channel it opened or answered is open', () => {
    const admitted = { peer: { name: 'Lab A' }, steps: [], outcome: 'ADMITTED' } as unknown as PeerHandshake;
    expect(partiesOf(board({ peers: [admitted] }))[0]).toEqual({ name: 'Clinic', live: true });
  });

  it('names each organization once, however many ways it is in the session', () => {
    const pharma = { peer: { name: 'Pharma' }, steps: [], outcome: 'ADMITTED' } as unknown as PeerHandshake;
    const parties = partiesOf(
      board({
        requester: pharma,
        organizations: [{ name: 'Pharma', channelEstablished: true }] as unknown as BoardState['organizations'],
      }),
    );
    expect(parties.map((party) => party.name)).toEqual(['Clinic', 'Pharma']);
  });
});

/**
 * The `from` side of every receipt row a node writes (SUP-1417).
 *
 * The receipts screen used to take it from the perimeter and, behind that, from
 * `organizations[0]` — the first card on the board, which on a node whose session
 * never got past the handshake is some *other* organization. On the recording
 * stand that made every row of Pharma's own receipts list read `Clinic → Clinic`.
 */
describe('nodeNameOf', () => {
  const board = (extra: Partial<BoardState> = {}): BoardState =>
    ({
      header: {},
      act: 'organizations',
      /* The board Pharma actually served: the Clinic is the first card, and no
         perimeter, because nothing had crossed. */
      organizations: [{ name: 'Clinic' }, { name: 'Laboratory A' }],
      peers: [],
      ...extra,
    }) as unknown as BoardState;

  it("is the node's own name, not the first card on its board", () => {
    expect(nodeNameOf(board({ self: { name: 'Pharma' } as BoardState['self'] }))).toBe('Pharma');
  });

  it('falls back to the perimeter, which names the same node', () => {
    expect(nodeNameOf(board({ perimeter: { nodeName: 'Pharma' } as BoardState['perimeter'] }))).toBe('Pharma');
  });

  it('renders the gap rather than a name it invented', () => {
    expect(nodeNameOf(board())).toBe('');
  });
});

/**
 * Every organization-level receipt the node can publish has a sentence on the
 * rail (ADR-010 §3.8, SUP-1419).
 *
 * `timeline.spans` is a `Record<string, string>` — it has to be, because
 * `sentenceOf` looks a span name up in it — so a span name that is in `SPAN` and
 * not in the map is not a type error. It is a receipt that lands on the rail with
 * a blank description, which is how `root.imported` shipped unnamed for the
 * length of one review.
 *
 * The list is read off `packages/receipts/src/attributes.ts` rather than imported:
 * `lib/` is the layer the stories reach and that package's entry point is not in
 * the dashboard's own dependency graph, which is the same reason
 * `standards.ts` imports its schemas type-only.
 */
describe('the rail can name every change receipt the node publishes', () => {
  const attributes = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../packages/receipts/src/attributes.ts',
  );
  const source = readFileSync(attributes, 'utf8');
  const table = source.slice(source.indexOf('export const SPAN'), source.indexOf('} as const;'));
  /* The organization-level ones alone: the handshake, agent and PSI spans are
     folded into sentences of their own by `sentenceOf` or drawn by the act rail,
     and a flat sentence for `handshake.peer.tls` would be a second answer. */
  const CONSOLE = /^(boundary|peers|settings|session|key|console|state|set|root)\./;
  const names = [...table.matchAll(/'([a-z.]+)'/g)]
    .map((match) => match[1] as string)
    .filter((name) => CONSOLE.test(name));

  it('has something to check', () => {
    expect(names.length).toBeGreaterThanOrEqual(10);
  });

  it.each(names)('names %s', (name) => {
    expect(product.timeline.spans[name]).toBeDefined();
  });
});
