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

const OBSERVED = '2026-12-27T14:04:11.000Z';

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

/** The four documents of `docs/product-surface-contract.md`, as the node serves them. */
const receipts = {
  version: '1',
  sessionId: 's-demo',
  observedAt: OBSERVED,
  receipts: [{ spanId: 'a1', name: 'policy.loaded', at: '2026-12-27T14:02:42.000Z' }],
};

const boundary = {
  version: '1',
  observedAt: OBSERVED,
  policy: {
    hash: `sha256/${'A'.repeat(43)}`,
    version: '1',
    signerKid: 'clinic-officer-2026',
    approvedBy: 'clinic privacy officer (demonstration)',
    cedarLangVersion: '4.5.1',
    rules: [{ id: 'clinic-aggregates', text: 'Release aggregates and ranges.', effect: 'permit' }],
  },
  slots: [{ id: 'minimum', value: '10', effect: 'permit', source: 'clinic-aggregates' }],
  source: [{ file: 'clinic.cedar', text: '@id("clinic-aggregates")\npermit (principal, action, resource);' }],
  proposals: [],
};

const peers = {
  version: '1',
  observedAt: OBSERVED,
  officerKid: 'clinic-officer-2026',
  peers: [
    {
      organization: 'lab-a',
      displayName: 'Lab A',
      hostname: 'lab-a.conf-apps.superprotocol.dev',
      cloud: 'recording-cloud-2',
      cloudBuild: 'api-6d36444',
      approvedDigests: ['a'.repeat(64)],
      // What a revoke of this peer would close, and which document it came in on
      // (ADR-010 §4.4).
      open: { agreements: 0, sessions: 0 },
      source: 'pack',
    },
  ],
  proposals: [],
  generation: 0,
  editable: false,
};

const sessions = {
  version: '1',
  observedAt: OBSERVED,
  sessions: [
    {
      id: 's-demo',
      participants: ['Pharma', 'Clinic'],
      end: 'range',
      outcomes: { admitted: 1, declined: 0, blocked: 0 },
      startedAt: '2026-12-27T14:02:41.000Z',
      open: { agreements: 1, gateSessions: 1 },
      stoppable: true,
    },
  ],
};

/** The node's own bundle: a manifest and one spans file, as `exportBundle` writes them. */
const manifest = {
  sessionId: 's-demo',
  participants: ['clinic'],
  startedAt: '2026-12-27T14:02:41.000Z',
  endedAt: OBSERVED,
  files: { 'spans/clinic.otlp.json': 'f'.repeat(64) },
};

const spansFile = {
  resourceSpans: [
    {
      scopeSpans: [
        {
          spans: [
            {
              spanId: 'a1',
              name: 'policy.loaded',
              startTimeUnixNano: '1798490375493000000',
              endTimeUnixNano: '1798490375493500000',
              attributes: [{ key: 'cohort.policy.hash', value: { stringValue: 'sha256/abc' } }],
            },
          ],
        },
      ],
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
  '/internal/console/boundary': { body: boundary },
  '/internal/console/peers': { body: peers },
  '/internal/console/sessions': { body: sessions },
  '/internal/receipts/s-demo/manifest.json': { body: manifest },
  '/internal/receipts/s-demo/spans/clinic.otlp.json': { body: spansFile },
  '/internal/receipts': { body: { sessions: ['s-demo'] } },
  '/internal/session': { body: clinic() },
  '127.0.0.1:8080/public/status': { body: clinicGate() },
  'pharma.conf-apps.superprotocol.dev/public/status': { body: pharma() },
};

/**
 * What the product surface does when a node answers, when it half answers, and
 * when it does not answer at all.
 *
 * The rule under test is the one `docs/product-surface-contract.md` states: the
 * session decides whether there is a screen, and every other document is present
 * or absent on its own. A node that serves the session and 404s a console route
 * renders that screen's own absence rather than the whole surface going dark.
 */
describe('reading the product surface from a node', () => {
  it('reads every document of the contract in one state', async () => {
    const read = await readProduct(config, answering(whole));

    expect(read).toHaveProperty('product');
    if (!('product' in read)) return;
    expect(read.product.board.organizations.map((node) => node.name).sort()).toEqual(['Clinic', 'Pharma']);
    expect(read.product.receipts).toHaveLength(1);
    expect(read.product.boundary?.slots[0].value).toBe('10');
    expect(read.product.boundary?.source[0].file).toBe('clinic.cedar');
    expect(read.product.peers?.peers[0].displayName).toBe('Lab A');
    expect(read.product.sessions[0].id).toBe('s-demo');
    // The signed bytes behind the receipts view: span, duration and attributes.
    expect(read.product.spans).toEqual([
      {
        spanId: 'a1',
        name: 'policy.loaded',
        startedAtMs: 1798490375493,
        endedAtMs: 1798490375493.5,
        attributes: [{ label: 'cohort.policy.hash', value: 'sha256/abc' }],
      },
    ]);
    // No verify report was handed to this deployment, so there is no verdict —
    // not an empty one.
    expect(read.product.verify).toBeUndefined();
  });

  it('renders the session with an empty rail when the stream is not served', async () => {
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

  /** A node that publishes no bundle has no attributes to show, and says so. */
  it('leaves the signed spans empty when the bundle is not published', async () => {
    const read = await readProduct(
      config,
      answering({ ...whole, '/internal/receipts/s-demo/manifest.json': { status: 404 } }),
    );

    if (!('product' in read)) throw new Error('the session was readable, so there is a product state');
    expect(read.product.spans).toEqual([]);
  });

  /**
   * A verdict is about one bundle, and a bundle is one session (SUP-1312). A
   * report that describes another one is not this session's verdict.
   */
  it('drops a verify report that is about another session', async () => {
    const report = (sessionId: string) => ({
      verdict: 'VERIFIED',
      sessionId,
      steps: [{ id: 'manifest', status: 'ok' }],
      lines: [],
      spans: 1,
      participants: ['clinic'],
      trustAnchor: 'policies',
      bundleDir: 'bundle',
    });
    const withReport = { ...config, verifyReportUrl: 'https://recordings.example/verify.json' };

    const other = await readProduct(
      withReport,
      answering({ ...whole, 'recordings.example/verify.json': { body: report('another-session') } }),
    );
    if (!('product' in other)) throw new Error('the session was readable, so there is a product state');
    expect(other.product.verify).toBeUndefined();

    // The same report about this node's own session is the verdict it renders.
    const mine = await readProduct(
      withReport,
      answering({ ...whole, 'recordings.example/verify.json': { body: report('s-demo') } }),
    );
    if (!('product' in mine)) throw new Error('the session was readable, so there is a product state');
    expect(mine.product.verify?.verdict).toBe('VERIFIED');
  });

  /** Without a session there is no screen, whatever else answered. */
  it('says the node is unreachable when it has no session', async () => {
    const read = await readProduct(config, answering({ ...whole, '/internal/session': { status: 503 } }));
    expect(read).toEqual({ unavailable: 'unreachable' });
  });
});
