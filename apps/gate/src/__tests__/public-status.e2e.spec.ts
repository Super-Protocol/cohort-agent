import type { PublicNodeStatus } from '@cohort-agent/schemas';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { CALLEE_HOST, type Harness, harness, helloBody } from './harness.js';

let current: Harness | null = null;

afterEach(async () => {
  await current?.close();
  current = null;
});

const DIGEST = 'd'.repeat(64);

/** What the node behind this gate reports about itself. */
function nodeStatus(): PublicNodeStatus {
  return {
    version: '1',
    sessionId: 's-pharma',
    startedAt: '2026-12-27T14:02:41.000Z',
    observedAt: '2026-12-27T14:03:00.000Z',
    identity: {
      organization: 'pharma',
      displayName: 'Pharma',
      role: 'sponsor',
      hostname: CALLEE_HOST,
      evidenceDigest: DIGEST,
      cloudBuild: 'build-523-release',
      spiffeId: `spiffe://${CALLEE_HOST}/cohort-agent/node/${DIGEST.slice(0, 12)}`,
      dataset: null,
    },
    approvedPeers: [],
    peerVerdicts: [],
    handshakes: [],
    crossings: [],
  };
}

async function given(options: Parameters<typeof harness>[0] = {}): Promise<Harness> {
  current = await harness({
    nodeAnswer: (path) => (path === '/internal/public-status' ? nodeStatus() : { outcome: 'ADMITTED' }),
    ...options,
  });
  return current;
}

/**
 * The one public, read-only surface the demo dashboard subscribes to (SUP-1249,
 * ADR-009).
 *
 * The gate adds exactly one thing to what the node says: the verdicts it reached
 * about callers, which the node cannot have — a caller it blocked never reached
 * the node, and that is the point of the refusal.
 */
describe('the public status page', () => {
  it('serves the node’s own document unauthenticated, before any caller', async () => {
    const { app } = await given();

    const response = await request(app.getHttpServer()).get('/public/status');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      version: '1',
      identity: { organization: 'pharma', displayName: 'Pharma', hostname: CALLEE_HOST },
      peerVerdicts: [],
    });
  });

  it('adds the verdict it reached about a caller it admitted', async () => {
    const { app, caller, exchangeHash } = await given();

    await request(app.getHttpServer()).post('/a2a/handshake/hello').send(helloBody(caller, exchangeHash)).expect(200);
    const response = await request(app.getHttpServer()).get('/public/status');

    expect(response.body.peerVerdicts).toEqual([
      expect.objectContaining({
        hostname: caller.hostname,
        direction: 'inbound',
        outcome: 'VERIFIED',
        observedDigest: caller.evidenceDigestHex,
        evidenceFresh: true,
        signerHardwareBound: true,
        // A gate keeps no channel: it verified the caller over one it opened for
        // that check and closed again.
        channelEstablished: false,
      }),
    ]);
  });

  it('adds the verdict it reached about a caller it blocked, which is the half the node cannot have', async () => {
    // A digest this organization never approved: the gate refuses, and nothing
    // about this caller reaches the node.
    const { app, caller, exchangeHash, node } = await given({ approvedDigest: 'a'.repeat(64) });

    await request(app.getHttpServer()).post('/a2a/handshake/hello').send(helloBody(caller, exchangeHash)).expect(403);
    const response = await request(app.getHttpServer()).get('/public/status');

    expect(response.body.peerVerdicts).toEqual([
      expect.objectContaining({
        hostname: caller.hostname,
        direction: 'inbound',
        outcome: 'BLOCKED',
        stage: 'digest',
        reason: 'digest.not-approved',
        observedDigest: caller.evidenceDigestHex,
        approvedDigests: ['a'.repeat(64)],
        channelEstablished: false,
      }),
    ]);
    expect(node.requests.map((entry) => entry.path)).not.toContain('/internal/exchange');
  });

  it('says there is no session rather than publishing an empty one', async () => {
    const { app } = await given({ nodeStatusFor: (path) => (path === '/internal/public-status' ? 503 : undefined) });

    const response = await request(app.getHttpServer()).get('/public/status');

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: 'no-session' });
  });

  it('refuses to publish a document that does not match the published schema', async () => {
    const { app } = await given({
      nodeAnswer: (path) => (path === '/internal/public-status' ? { version: '1' } : { outcome: 'ADMITTED' }),
    });

    const response = await request(app.getHttpServer()).get('/public/status');

    expect(response.status).toBe(502);
    expect(response.body).toEqual({ status: 'node-malformed' });
  });
});
