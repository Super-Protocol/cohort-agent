import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { type Harness, harness } from './harness.js';

let current: Harness | null = null;

afterEach(async () => {
  await current?.close();
  current = null;
});

const SESSION = 's-pharma';
const MANIFEST = { sessionId: SESSION, participants: ['pharma'], files: { 'spans/pharma.otlp.json': 'cafe' } };
const LEAF_PEM = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';

/**
 * The receipt bundle, served unauthenticated at `/.well-known/cohort-agent/receipts/`
 * (CTO decision on SUP-1269, SUP-1250).
 *
 * On a real deployment the receipt store is an `emptyDir` and a published space's tenant credential
 * reads no files, so this path is the only input `verify` can have. The gate adds nothing to it:
 * the node is the only component that holds the receipt key, and a gate that re-serialised a file
 * would be a gate that could change a byte of evidence.
 */
describe('the published receipt bundle', () => {
  const given = async (): Promise<Harness> => {
    current = await harness({
      nodeAnswer: (path) => {
        if (path === '/internal/receipts') return { sessions: [SESSION] };
        if (path === `/internal/receipts/${SESSION}/manifest.json`) return MANIFEST;
        return null;
      },
      nodeStatusFor: (path) =>
        path.startsWith('/internal/receipts') && !path.endsWith('manifest.json') && path !== '/internal/receipts'
          ? 404
          : undefined,
    });
    return current;
  };

  it('lists the sessions this node publishes, with no handshake first', async () => {
    const gate = await given();
    const response = await request(gate.app.getHttpServer()).get('/.well-known/cohort-agent/receipts');

    expect(response.status).toBe(200);
    expect(JSON.parse(response.text)).toEqual({ sessions: [SESSION] });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('serves a file of the bundle exactly as the node wrote it', async () => {
    const gate = await given();
    const response = await request(gate.app.getHttpServer())
      .get(`/.well-known/cohort-agent/receipts/${SESSION}/manifest.json`)
      .buffer()
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    expect(response.status).toBe(200);
    // Byte for byte, not re-serialised: a bundle is evidence and the gate is not its author. The
    // bytes come back as an octet stream, because one bundle carries JSON, PEM, JSON Lines and
    // compact JWTs and a reader fetches all four the same way.
    expect((response.body as Buffer).toString('utf8')).toBe(JSON.stringify(MANIFEST));
    expect(gate.node.requests.map((entry) => entry.path)).toContain(`/internal/receipts/${SESSION}/manifest.json`);
  });

  it('answers 404 for a path the node’s own manifest does not name', async () => {
    const gate = await given();
    const response = await request(gate.app.getHttpServer()).get(
      `/.well-known/cohort-agent/receipts/${SESSION}/spans/nobody.otlp.json`,
    );

    expect(response.status).toBe(404);
  });

  it('carries a nested path through to the node unchanged', async () => {
    current = await harness({
      nodeAnswer: () => LEAF_PEM,
    });
    const response = await request(current.app.getHttpServer()).get(
      `/.well-known/cohort-agent/receipts/${SESSION}/evidence/clinic.tls-leaf.pem`,
    );

    expect(response.status).toBe(200);
    expect(current.node.requests.map((entry) => entry.path)).toContain(
      `/internal/receipts/${SESSION}/evidence/clinic.tls-leaf.pem`,
    );
  });
});
