import { describe, expect, it } from 'vitest';

import { PsiError } from '../errors.js';
import { packFrames } from '../frames.js';
import { createPsiClient, createPsiServer } from '../party.js';
import { identifierSet, overlapOf } from './identifiers.js';

/**
 * The adapter against the real library — no stub stands in for `@openmined/psi.js` anywhere in
 * this file. A fake would pass every one of these cases while telling us nothing about the
 * configuration architecture 5.4 fixes, which is the only thing this package is.
 *
 * Set sizes are small on purpose: the WebAssembly binding is linear and measured at ~29 s for
 * 10k × 10k (SUP-1239), so a suite that proved the protocol at demo scale would cost minutes to
 * prove nothing the hundreds here do not.
 */
describe('a PSI session between two parties', () => {
  const run = async (
    client: { count: number; offset: number },
    server: { count: number; offset: number },
  ): Promise<number> => {
    const clientParty = await createPsiClient({
      inputs: identifierSet(client.count, client.offset),
      peerSetSize: server.count,
    });
    const serverParty = await createPsiServer({
      inputs: identifierSet(server.count, server.offset),
      peerSetSize: client.count,
    });
    try {
      return clientParty.readCardinality(serverParty.createRound2(clientParty.createRound1()));
    } finally {
      clientParty.close();
      serverParty.close();
    }
  };

  it('reports the cardinality of the intersection and nothing else', async () => {
    const client = { count: 180, offset: 0 };
    const server = { count: 150, offset: 120 };
    expect(overlapOf(client, server)).toBe(60);
    await expect(run(client, server)).resolves.toBe(60);
  });

  it('reports zero for disjoint sets without saying they are disjoint any other way', async () => {
    await expect(run({ count: 60, offset: 0 }, { count: 60, offset: 1_000 })).resolves.toBe(0);
  });

  it('reports the whole client set when the server holds all of it', async () => {
    await expect(run({ count: 40, offset: 10 }, { count: 120, offset: 0 })).resolves.toBe(40);
  });

  it('answers a client larger than the size the server declared: Raw needs no client size', async () => {
    // The measured property behind precomputing the setup message at session start: with
    // `DataStructure::Raw` the setup depends only on the server's set and key, so a server that
    // declared one client size still answers another correctly (SUP-1239).
    const clientParty = await createPsiClient({ inputs: identifierSet(90, 0) });
    const serverParty = await createPsiServer({ inputs: identifierSet(90, 45), peerSetSize: 1 });
    try {
      expect(clientParty.readCardinality(serverParty.createRound2(clientParty.createRound1()))).toBe(45);
    } finally {
      clientParty.close();
      serverParty.close();
    }
  });

  it('records the configuration SUP-1239 measured, on both halves', async () => {
    const clientParty = await createPsiClient({ inputs: identifierSet(4) });
    const serverParty = await createPsiServer({ inputs: identifierSet(4) });
    try {
      for (const facts of [clientParty.facts, serverParty.facts]) {
        expect(facts).toEqual({
          protocol: 'ecdh-psi-p256',
          library: '@openmined/psi.js',
          libraryVersion: '2.0.6',
          dataStructure: 'raw',
          revealIntersection: false,
        });
      }
    } finally {
      clientParty.close();
      serverParty.close();
    }
  });

  it('puts no identifier on the wire, in either round', async () => {
    const inputs = identifierSet(30);
    const clientParty = await createPsiClient({ inputs });
    const serverParty = await createPsiServer({ inputs: identifierSet(30, 15) });
    try {
      const round1 = clientParty.createRound1();
      const round2 = serverParty.createRound2(round1);
      const wire = `${Buffer.from(round1).toString('hex')}${Buffer.from(round2).toString('hex')}`;
      for (const input of inputs) expect(wire).not.toContain(input);
    } finally {
      clientParty.close();
      serverParty.close();
    }
  });

  it('gives the server no way to learn the result', async () => {
    const serverParty = await createPsiServer({ inputs: identifierSet(4) });
    try {
      // Not a stylistic check: `psi-cardinality` in the boundary model is the claim that the
      // responder learns nothing, and the interface is where that claim is kept. A method that
      // returned an intersection here would make the claim false wherever it was called.
      expect(Object.keys(serverParty).sort()).toEqual(['close', 'createRound2', 'facts', 'inputSize']);
    } finally {
      serverParty.close();
    }
  });

  it('uses a key that lives exactly as long as the session', async () => {
    const inputs = identifierSet(25);
    const first = await createPsiClient({ inputs });
    const second = await createPsiClient({ inputs });
    try {
      // Same set, two sessions, two keys: the blinded elements differ, which is what stops a
      // server from watching members join and leave across runs (upstream SECURITY.md).
      expect(Buffer.from(first.createRound1()).equals(Buffer.from(second.createRound1()))).toBe(false);
    } finally {
      first.close();
      second.close();
    }
  });
});

describe('what a party refuses', () => {
  it('holds a copy of the inputs, so the guard cannot be undone after it ran', async () => {
    const inputs = identifierSet(20);
    const clientParty = await createPsiClient({ inputs });
    const serverParty = await createPsiServer({ inputs: identifierSet(20, 10) });
    try {
      // A caller that reuses its array after handing it over would otherwise put back exactly
      // what the check refused — a raw identifier, or the same one twice — and the count would be
      // taken over whatever the array held at round 1.
      inputs[0] = 'MRN-12345';
      inputs[1] = inputs[2] ?? '';
      expect(clientParty.readCardinality(serverParty.createRound2(clientParty.createRound1()))).toBe(10);
    } finally {
      clientParty.close();
      serverParty.close();
    }
  });

  it('refuses an over-large session before it creates a key', async () => {
    await expect(createPsiClient({ inputs: identifierSet(2), peerSetSize: 96_039 })).rejects.toThrow(/psi guard/);
  });

  it('refuses a second round 1 under the same key', async () => {
    const clientParty = await createPsiClient({ inputs: identifierSet(3) });
    try {
      clientParty.createRound1();
      expect(() => clientParty.createRound1()).toThrow(/already sent/);
    } finally {
      clientParty.close();
    }
  });

  it('refuses round 2 before round 1', async () => {
    const clientParty = await createPsiClient({ inputs: identifierSet(3) });
    const serverParty = await createPsiServer({ inputs: identifierSet(3) });
    try {
      const round2 = serverParty.createRound2((await createPsiClient({ inputs: identifierSet(3) })).createRound1());
      expect(() => clientParty.readCardinality(round2)).toThrow(/before round 1/);
    } finally {
      clientParty.close();
      serverParty.close();
    }
  });

  it('refuses a second request on one server session', async () => {
    const serverParty = await createPsiServer({ inputs: identifierSet(3) });
    const clientParty = await createPsiClient({ inputs: identifierSet(3) });
    try {
      serverParty.createRound2(clientParty.createRound1());
      const other = await createPsiClient({ inputs: identifierSet(3) });
      expect(() => serverParty.createRound2(other.createRound1())).toThrow(/already answered/);
      other.close();
    } finally {
      serverParty.close();
      clientParty.close();
    }
  });

  it('refuses every call after close', async () => {
    const clientParty = await createPsiClient({ inputs: identifierSet(3) });
    clientParty.close();
    clientParty.close(); // idempotent
    expect(() => clientParty.createRound1()).toThrow(/was closed/);
  });

  it('names the step when the library refuses, and keeps its text out of the message', async () => {
    const serverParty = await createPsiServer({ inputs: identifierSet(3) });
    try {
      serverParty.createRound2(Uint8Array.from([1, 2, 3, 4, 5]));
      expect.unreachable('the library accepted five arbitrary bytes as a request');
    } catch (error) {
      expect(error).toBeInstanceOf(PsiError);
      const psi = error as PsiError;
      expect(psi.step).toBe('round-2');
      expect(psi.message).toContain('does not say why');
      // What the binding actually said — "Assertion failed" — is kept where a log can use it and
      // out of the message a receipt would carry.
      expect(psi.libraryMessage).toContain('Assertion failed');
      expect(psi.message).not.toContain('Assertion failed');
    } finally {
      serverParty.close();
    }
  });

  it('names the step when round 2 is not a pair of frames', async () => {
    const clientParty = await createPsiClient({ inputs: identifierSet(3) });
    try {
      clientParty.createRound1();
      expect(() => clientParty.readCardinality(Uint8Array.from([0, 0, 0, 9]))).toThrow(/psi frames/);
      expect(() => clientParty.readCardinality(packFrames([Uint8Array.from([1]), Uint8Array.from([2])]))).toThrow(
        /psi cardinality/,
      );
    } finally {
      clientParty.close();
    }
  });
});
