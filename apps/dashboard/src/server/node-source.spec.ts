import { describe, expect, it } from 'vitest';

import { host, publicStatus, session, verified } from '@/test/node-documents';
import type { DashboardConfig } from './config';
import { readBoard } from './node-source';

const config: DashboardConfig = {
  nodeUrl: 'http://127.0.0.1:8081',
  gateUrl: 'http://127.0.0.1:8080',
  peerStatusUrls: ['https://pharma.conf-apps.superprotocol.dev/public/status'],
  order: [],
  pollIntervalMs: 1_000,
  requestTimeoutMs: 100,
};

const clinic = () =>
  session({
    organization: 'clinic',
    displayName: 'Clinic',
    role: 'clinic',
    datasetId: 'clinic-records',
    peerVerdicts: [verified('pharma')],
  });

/** The Clinic's own gate: the inbound half of its verdicts. */
const clinicGate = () =>
  publicStatus({
    organization: 'clinic',
    displayName: 'Clinic',
    role: 'clinic',
    datasetId: 'clinic-records',
    peerVerdicts: [verified('pharma', { direction: 'inbound', channelEstablished: false })],
  });

const pharma = () =>
  publicStatus({
    organization: 'pharma',
    displayName: 'Pharma',
    role: 'sponsor',
    peerVerdicts: [verified('clinic')],
  });

/**
 * A fetcher that answers each URL with a status and a body, and nothing else.
 *
 * The own gate and a peer's gate are told apart by host: both serve
 * `/public/status`, and the board's rule about whose verdict a card is built from
 * depends on which of them answered.
 */
function answering(answers: Record<string, { status?: number; body?: unknown }>): typeof fetch {
  return (async (input: URL | RequestInfo) => {
    const url = String(input);
    const answer = Object.entries(answers).find(([prefix]) => url.includes(prefix))?.[1];
    if (answer === undefined) throw new Error(`nothing is listening on ${url}`);
    const status = answer.status ?? 200;
    return new Response(JSON.stringify(answer.body ?? {}), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

/**
 * The read itself: what the dashboard does when a node answers, when it does not,
 * and when it answers with something that is not a session.
 *
 * The rule under test is the same one everywhere — the screen shows what a node
 * said, or says it cannot reach the node. There is no third behaviour, and in
 * particular no remembered state.
 */
describe('reading the board from the nodes', () => {
  it('composes a board from the node and the peers it could read', async () => {
    const read = await readBoard(
      config,
      answering({
        '/internal/session': { body: clinic() },
        '127.0.0.1:8080/public/status': { body: clinicGate() },
        'pharma.conf-apps.superprotocol.dev/public/status': { body: pharma() },
      }),
    );

    expect(read).toHaveProperty('board');
    if (!('board' in read)) return;
    expect(read.board.organizations.map((node) => node.name).sort()).toEqual(['Clinic', 'Pharma']);
  });

  it("draws a caller's card from the gate's inbound verdict, which the node cannot have", async () => {
    // The Clinic was called, it did not call: its node verified nobody, and the
    // only verification of Pharma it holds is its gate's.
    const called = session({
      organization: 'clinic',
      displayName: 'Clinic',
      role: 'clinic',
      datasetId: 'clinic-records',
    });

    const read = await readBoard(
      config,
      answering({
        '/internal/session': { body: called },
        '127.0.0.1:8080/public/status': { body: clinicGate() },
        'pharma.conf-apps.superprotocol.dev/public/status': { body: pharma() },
      }),
    );

    expect(read).toHaveProperty('board');
    if (!('board' in read)) return;
    expect(read.board.organizations.map((node) => node.name).sort()).toEqual(['Clinic', 'Pharma']);
    // The gate kept no channel to Pharma — it verified it over one it opened and
    // closed — but Pharma reports one to the Clinic, and the card's claim is that
    // the organization is party to a live pinned channel.
    expect(read.board.organizations.find((node) => node.hostname === host('pharma'))).toMatchObject({
      channelEstablished: true,
      evidenceFresh: true,
    });
  });

  it('reports the node as unreachable when it does not answer', async () => {
    const read = await readBoard(config, answering({ '/internal/session': { status: 502 } }));

    expect(read).toEqual({ unavailable: 'unreachable' });
  });

  it('reports the node as unreachable while it has no session yet', async () => {
    // 503 with `{"status":"no-session"}` is a node that has written no receipt.
    const read = await readBoard(
      config,
      answering({ '/internal/session': { status: 503, body: { status: 'no-session' } } }),
    );

    expect(read).toEqual({ unavailable: 'unreachable' });
  });

  /**
   * A refusal is not an absence (CTO review of PR #97).
   *
   * These three used to be the same answer — `null`, then "node unreachable" — so
   * an account holding only `default-roles-<realm>` was told the node was down
   * while the node was answering, about that very account. They are three
   * different sentences in front of the door and the reason has to survive the
   * read to reach them.
   */
  describe('a node that refuses this session rather than failing to answer', () => {
    it('reports the role the provider never granted, by the node’s own reason', async () => {
      const refused = answering({
        '/internal/session': { status: 403, body: { status: 'forbidden', reason: 'no-role' } },
      });

      await expect(readBoard(config, refused)).rejects.toMatchObject({ name: 'NodeRefused', refusal: 'no-role' });
    });

    it('reports a token it would not accept as rejected, not as no role', async () => {
      const refused = answering({
        '/internal/session': { status: 401, body: { status: 'unauthorized', reason: 'expired' } },
      });

      await expect(readBoard(config, refused)).rejects.toMatchObject({ name: 'NodeRefused', refusal: 'rejected' });
    });

    it('reports a 403 it cannot read a reason out of as rejected', async () => {
      // The honest default: a refusal nobody can parse is not one to tell somebody
      // to go and ask an officer about.
      const refused = answering({ '/internal/session': { status: 403, body: { status: 'forbidden' } } });

      await expect(readBoard(config, refused)).rejects.toMatchObject({ refusal: 'rejected' });
    });
  });

  it('refuses a document that does not match the published schema', async () => {
    const read = await readBoard(
      config,
      answering({ '/internal/session': { body: { version: '1', identity: { organization: 'clinic' } } } }),
    );

    expect(read).toEqual({ unavailable: 'unreachable' });
  });

  it('leaves out a peer whose status page cannot be read, and its card with it', async () => {
    const read = await readBoard(
      config,
      answering({
        '/internal/session': { body: clinic() },
        '127.0.0.1:8080/public/status': { body: clinicGate() },
        'pharma.conf-apps.superprotocol.dev/public/status': { status: 504 },
      }),
    );

    expect(read).toHaveProperty('board');
    if (!('board' in read)) return;
    // The Clinic's own card depends on Pharma's verdict about it, which came
    // with the page that could not be read, so no card is drawn at all.
    expect(read.board.organizations).toEqual([]);
    expect(read.board.header.pinned).toEqual([]);
  });

  it('refuses a peer document that does not match the published schema', async () => {
    const read = await readBoard(
      config,
      answering({
        '/internal/session': { body: clinic() },
        '127.0.0.1:8080/public/status': { body: clinicGate() },
        'pharma.conf-apps.superprotocol.dev/public/status': { body: { version: '1', peerVerdicts: 'not an array' } },
      }),
    );

    expect(read).toHaveProperty('board');
    if (!('board' in read)) return;
    expect(read.board.organizations.map((node) => node.hostname)).not.toContain(host('pharma'));
  });
});
