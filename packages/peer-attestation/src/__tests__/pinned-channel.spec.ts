import { afterEach, describe, expect, it } from 'vitest';
import { HostMismatchError, PinnedChannel, PinViolationError } from '../pinned-channel.js';
import { FakePeer } from '../testing/fake-peer.js';

const open: { peers: FakePeer[]; channels: PinnedChannel[] } = { peers: [], channels: [] };

async function peer(): Promise<FakePeer> {
  const created = await FakePeer.create();
  open.peers.push(created);
  return created;
}

function channelTo(target: FakePeer): PinnedChannel {
  const channel = new PinnedChannel({ hostname: target.hostname, port: target.port, tlsCa: [target.tlsRootPem] });
  open.channels.push(channel);
  return channel;
}

afterEach(async () => {
  await Promise.all(open.channels.splice(0).map((channel) => channel.close()));
  await Promise.all(open.peers.splice(0).map((created) => created.close()));
});

describe('PinnedChannel', () => {
  it('records the leaf of its first connection and reports it', async () => {
    const target = await peer();
    const channel = channelTo(target);
    expect(channel.fingerprint).toBeNull();

    const response = await channel.fetch(`${channel.origin}/.well-known/swarm-evidence`);
    expect(response.status).toBe(200);
    expect(channel.fingerprint).toMatch(/^sha256\/[A-Za-z0-9_-]+$/);
    expect(channel.fingerprint).toBe(target.bundle.certFingerprint);
    expect(channel.leafPem).toContain('BEGIN CERTIFICATE');
    expect(channel.usable).toBe(true);
  });

  it('keeps serving the same pin across requests', async () => {
    const target = await peer();
    const channel = channelTo(target);
    await channel.fetch(`${channel.origin}/.well-known/swarm-evidence`);
    const pinned = channel.fingerprint;
    await channel.fetch(`${channel.origin}/.well-known/cohort-agent/identity.json`);
    expect(channel.fingerprint).toBe(pinned);
  });

  it('refuses a connection to a leaf other than the one it pinned, mid-session', async () => {
    const target = await peer();
    const channel = channelTo(target);
    await channel.fetch(`${channel.origin}/.well-known/swarm-evidence`);
    const pinned = channel.fingerprint as string;

    await target.rotateLeaf();

    await expect(channel.fetch(`${channel.origin}/.well-known/swarm-evidence`)).rejects.toBeInstanceOf(
      PinViolationError,
    );
    expect(channel.violation).toMatchObject({ expected: pinned });
    expect(channel.violation?.observed).not.toBe(pinned);
    expect(channel.usable).toBe(false);
  });

  it('is dead after a pin violation: every later request fails without touching the network', async () => {
    const target = await peer();
    const channel = channelTo(target);
    await channel.fetch(`${channel.origin}/.well-known/swarm-evidence`);
    await target.rotateLeaf();
    await expect(channel.fetch(`${channel.origin}/.well-known/swarm-evidence`)).rejects.toBeInstanceOf(
      PinViolationError,
    );

    // The peer is serving a perfectly valid certificate again — the channel still refuses,
    // because the handshake has to start over rather than silently re-pin.
    await expect(channel.fetch(`${channel.origin}/.well-known/cohort-agent/identity.json`)).rejects.toBeInstanceOf(
      PinViolationError,
    );
  });

  it('lets one connection establish the pin, however many requests start at once', async () => {
    const target = await peer();
    const channel = channelTo(target);

    // Without serialising the first connection, two requests issued before the channel has a
    // pin open two sockets, and which leaf becomes the pin is decided by whichever TLS
    // handshake finishes first — the peer's choice by timing rather than an observation.
    const [first, second] = await Promise.all([
      channel.fetch(`${channel.origin}/.well-known/swarm-evidence`),
      channel.fetch(`${channel.origin}/.well-known/cohort-agent/identity.json`),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    // One leaf, no violation: the second request did not start until the pin existed, so it was
    // checked against it rather than racing to set its own.
    expect(channel.fingerprint).toBe(target.bundle.certFingerprint);
    expect(channel.violation).toBeNull();
    expect(channel.usable).toBe(true);
  });

  it('carries requests to its own host only', async () => {
    const [target, other] = await Promise.all([peer(), peer()]);
    const channel = channelTo(target);
    await expect(
      channel.fetch(`https://${other.hostname}:${other.port}/.well-known/swarm-evidence`),
    ).rejects.toBeInstanceOf(HostMismatchError);
    await expect(channel.fetch(`http://${target.hostname}:${target.port}/x`)).rejects.toBeInstanceOf(HostMismatchError);
  });

  it('refuses a channel to a host whose certificate no public or pinned root vouches for', async () => {
    const target = await peer();
    const channel = new PinnedChannel({ hostname: target.hostname, port: target.port });
    open.channels.push(channel);
    await expect(channel.fetch(`${channel.origin}/.well-known/swarm-evidence`)).rejects.toThrow();
    expect(channel.fingerprint).toBeNull();
  });

  it('reports a closed channel instead of opening a new socket', async () => {
    const target = await peer();
    const channel = channelTo(target);
    await channel.fetch(`${channel.origin}/.well-known/swarm-evidence`);
    await channel.close();
    await expect(channel.fetch(`${channel.origin}/.well-known/swarm-evidence`)).rejects.toThrow(/discarded/);
  });
});
