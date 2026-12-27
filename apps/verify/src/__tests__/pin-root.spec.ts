import { FakePeer } from '@cohort-agent/peer-attestation/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { pinRoot } from '../pin-root/pin-root.js';

const open: FakePeer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((peer) => peer.close()));
});

async function cloud(): Promise<FakePeer> {
  const peer = await FakePeer.create();
  open.push(peer);
  return peer;
}

describe('policy pin-root', () => {
  it('verifies the chain it is offered and then refuses a root with no TEE quote', async () => {
    const peer = await cloud();
    const written: string[] = [];

    const result = await pinRoot({
      hostname: peer.hostname,
      operator: 'officer@clinic.example',
      out: 'pinned-root.json',
      offline: true,
      channelOptions: { port: peer.port, tlsCa: [peer.tlsRootPem] },
      write: async (_path, contents) => {
        written.push(contents);
      },
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The chain and the channel binding were checked first, so the refusal is about the one
    // thing that makes a root trustworthy and not about a broken bundle.
    expect(result.report.join('\n')).toContain('chain, JWS, freshness and channel binding verified');
    expect(result.error).toContain('no TEE evidence');
    // Nothing is handed to the officer when a check fails.
    expect(written).toEqual([]);
  });

  it('reports a cloud that does not answer rather than pinning anything', async () => {
    const peer = await cloud();
    const port = peer.port;
    await peer.close();

    const result = await pinRoot({
      hostname: 'localhost',
      operator: 'officer@clinic.example',
      offline: true,
      channelOptions: { port },
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.length).toBeGreaterThan(0);
  });

  it('refuses evidence whose chain does not verify against the root it presents', async () => {
    const peer = await FakePeer.create({ issuedAt: new Date(Date.now() - 20 * 60_000) });
    open.push(peer);

    const result = await pinRoot({
      hostname: peer.hostname,
      operator: 'officer@clinic.example',
      offline: true,
      channelOptions: { port: peer.port, tlsCa: [peer.tlsRootPem] },
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('does not verify against its own chain');
  });
});
