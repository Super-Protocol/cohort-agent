import { describe, expect, it } from 'vitest';

import { publicStatus, session, verified } from '@/test/node-documents';
import type { DashboardConfig } from './config';
import { readProduct } from './product-source';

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

const clinicGate = () =>
  publicStatus({
    organization: 'clinic',
    displayName: 'Clinic',
    role: 'clinic',
    datasetId: 'clinic-records',
    peerVerdicts: [verified('pharma', { direction: 'inbound', channelEstablished: false })],
  });

const pharma = () =>
  publicStatus({ organization: 'pharma', displayName: 'Pharma', role: 'sponsor', peerVerdicts: [verified('clinic')] });

const receipts = {
  version: '1',
  sessionId: 's-demo',
  receipts: [{ spanId: 'a1', name: 'policy.loaded', at: '2026-12-27T14:02:42.000Z' }],
};

const boundary = {
  version: '1',
  slots: [{ id: 'minimum', value: '10', effect: 'permit', source: 'clinic-aggregates' }],
  cedarSource: '@id("clinic-aggregates")\npermit (principal, action, resource);',
  policyHash: `sha256/${'A'.repeat(43)}`,
};

const sessions = {
  version: '1',
  sessions: [
    {
      id: 's-demo',
      participants: ['Pharma', 'Clinic'],
      end: 'range',
      outcomes: { admitted: 1, declined: 0, blocked: 0 },
      startedAt: '2026-12-27T14:02:41.000Z',
    },
  ],
};

/** Every URL the surface may read, each with a status and a body and nothing else. */
function answering(answers: Record<string, { status?: number; body?: unknown }>): typeof fetch {
  return (async (input: URL | RequestInfo) => {
    const url = String(input);
    // Longest prefix first: `/internal/session/receipts` must not be answered by
    // the entry for `/internal/session`.
    const match = Object.entries(answers)
      .filter(([prefix]) => url.includes(prefix))
      .sort((left, right) => right[0].length - left[0].length)[0]?.[1];
    if (match === undefined) throw new Error(`nothing is listening on ${url}`);
    return new Response(JSON.stringify(match.body ?? {}), {
      status: match.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

const whole = {
  '/internal/session/receipts': { body: receipts },
  '/internal/session/verify': { status: 404 },
  '/internal/console/boundary': { body: boundary },
  '/internal/console/sessions': { body: sessions },
  '/internal/session': { body: clinic() },
  '127.0.0.1:8080/public/status': { body: clinicGate() },
  'pharma.conf-apps.superprotocol.dev/public/status': { body: pharma() },
};

/**
 * What the product surface does when a node answers, when it half answers, and
 * when it does not answer at all.
 *
 * The rule under test is the one `docs/node-contract.md` states: the session
 * decides whether there is a screen, and every other document is present or
 * absent on its own. A node one release behind this frontend serves the session
 * and 404s the rest, and the screens render their own absences rather than the
 * whole surface going dark — that is what makes this frontend deployable before
 * SUP-1313 lands.
 */
describe('reading the product surface from a node', () => {
  it('reads all five documents in one state', async () => {
    const read = await readProduct(config, answering(whole));

    expect(read).toHaveProperty('product');
    if (!('product' in read)) return;
    expect(read.product.board.organizations.map((node) => node.name).sort()).toEqual(['Clinic', 'Pharma']);
    expect(read.product.receipts).toHaveLength(1);
    expect(read.product.boundary?.slots[0].value).toBe('10');
    expect(read.product.sessions[0].id).toBe('s-demo');
    // No verify has run, so there is no verdict — not an empty one.
    expect(read.product.verify).toBeUndefined();
  });

  it('renders the session with an empty rail when the stream is not served yet', async () => {
    const read = await readProduct(config, answering({ ...whole, '/internal/session/receipts': { status: 404 } }));

    if (!('product' in read)) throw new Error('the session was readable, so there is a product state');
    expect(read.product.receipts).toEqual([]);
    expect(read.product.board.organizations.length).toBeGreaterThan(0);
  });

  it('leaves the boundary absent rather than inventing a sentence', async () => {
    const read = await readProduct(config, answering({ ...whole, '/internal/console/boundary': { status: 404 } }));

    if (!('product' in read)) throw new Error('the session was readable, so there is a product state');
    expect(read.product.boundary).toBeUndefined();
  });

  /** A document from the node's own routes is parsed as strictly as a peer's. */
  it('reads a malformed document as an absent one', async () => {
    const read = await readProduct(
      config,
      answering({ ...whole, '/internal/console/sessions': { body: { version: '1', sessions: [{ id: 7 }] } } }),
    );

    if (!('product' in read)) throw new Error('the session was readable, so there is a product state');
    expect(read.product.sessions).toEqual([]);
  });

  /** Without a session there is no screen, whatever else answered. */
  it('says the node is unreachable when it has no session', async () => {
    const read = await readProduct(config, answering({ ...whole, '/internal/session': { status: 503 } }));
    expect(read).toEqual({ unavailable: 'unreachable' });
  });
});
