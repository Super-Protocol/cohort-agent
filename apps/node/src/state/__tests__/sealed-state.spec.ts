import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import { SealedState, SealedStateError } from '../sealed-state.js';

/**
 * The sealed state on the node's volume (ADR-010 §3.2).
 *
 * The platform delivers a Secret only into the TEE; a `PersistentVolumeClaim` is
 * outside it, and the whole application exists because the host operator is not
 * trusted with the inside of the perimeter. So the three properties under test
 * here are the three the record claims:
 *
 * 1. **Confidentiality.** Nothing readable is on the volume — not a hash, not a
 *    generation number, not a policy id.
 * 2. **Integrity, bound to the slot.** The envelope's additional authenticated
 *    data carries the file's own path, so an envelope cannot be moved into
 *    another slot. That is the whole of what the AAD buys: in every slot of this
 *    layout the generation is already in the path or is a constant 0, so the
 *    generation beside it in the AAD is kept for a future layout and claims
 *    nothing here.
 * 3. **No degraded mode.** Bytes that are there and do not open are a refusal, and
 *    they are told apart from a claim that is simply empty — a first start, a
 *    listing version move and a VM boot all leave an empty claim, and the node
 *    rebuilds generation 0 from the pack and says so.
 *
 * What is deliberately **not** under test here, because the envelope does not do
 * it: a host operator removing the newest `applied/<N>.json`, or restoring
 * yesterday's volume, leaves a chain whose every envelope opens and whose every
 * signature checks — and the node starts on the earlier, wider boundary. Nothing
 * on the claim records where the head is, and detection is external: the
 * published ledger, the `policy.hash` peers recorded at the last handshake, and
 * the officer's export (ADR-010 §6). The last case below pins that behaviour so
 * nobody reads the suite as proving the opposite.
 */
describe('the sealed state', () => {
  let root: string;
  let key: string;
  let state: SealedState;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'cohort-sealed-'));
    key = randomBytes(32).toString('base64');
    state = new SealedState(root, key);
  });

  it('round-trips a document under its own path and generation', async () => {
    await state.put('v1/applied/3.json', 3, { generation: 3, policyHash: 'sha256/xyz' });

    expect(await state.get('v1/applied/3.json', 3)).toEqual({ generation: 3, policyHash: 'sha256/xyz' });
  });

  it('puts nothing readable on the volume', async () => {
    await state.put('v1/applied/3.json', 3, { policyHash: 'sha256/the-secret-hash', officer: 'a.officer' });

    const bytes = await readFile(join(root, 'v1', 'applied', '3.json'), 'utf8');
    expect(bytes).not.toContain('the-secret-hash');
    expect(bytes).not.toContain('a.officer');
    expect(JSON.parse(bytes)).toMatchObject({ v: 1, alg: 'aes-256-gcm' });
  });

  it('refuses a key that is not 32 bytes, rather than stretching one', () => {
    expect(() => new SealedState(root, Buffer.alloc(16).toString('base64'))).toThrow(SealedStateError);
  });

  it('refuses an envelope moved into another slot', async () => {
    await state.put('v1/applied/3.json', 3, { generation: 3 });
    await rename(join(root, 'v1', 'applied', '3.json'), join(root, 'v1', 'applied', '4.json'));

    await expect(state.get('v1/applied/4.json', 4)).rejects.toThrow(/does not open with this deployment's state key/);
  });

  it("refuses yesterday's envelope put back under another generation's name", async () => {
    await state.put('v1/applied/3.json', 3, { generation: 3, minimum: 10 });
    const yesterday = await readFile(join(root, 'v1', 'applied', '3.json'));
    // The officer tightened the boundary; a host operator with a copy of the old
    // volume puts the old generation back under the new number. This is the path
    // binding doing the work, not the generation: the bytes are being read under
    // a path they were not sealed for.
    await state.put('v1/applied/4.json', 4, { generation: 4, minimum: 15 });
    await writeFile(join(root, 'v1', 'applied', '4.json'), yesterday);

    await expect(state.get('v1/applied/4.json', 4)).rejects.toThrow(/does not open with this deployment's state key/);
  });

  it('opens a truncated chain, because the envelope is not what would stop one', async () => {
    await state.put('v1/applied/0.json', 0, { generation: 0, minimum: 10 });
    await state.put('v1/applied/1.json', 1, { generation: 1, minimum: 15 });

    // A host operator removes the newest generation. What is left is a chain whose
    // envelope opens and whose signature and link will verify, and the node starts
    // on the earlier — wider — boundary. Asserted rather than left unsaid: the
    // envelope defends the slot, and rolling the head back is detected from
    // outside the volume (ADR-010 §6).
    await rm(join(root, 'v1', 'applied', '1.json'));

    expect(await state.list('v1/applied')).toEqual(['0.json']);
    expect(await state.get('v1/applied/0.json', 0)).toEqual({ generation: 0, minimum: 10 });
  });

  it('refuses a flipped bit', async () => {
    await state.put('v1/keys.json', 0, { kid: 'k' });
    const path = join(root, 'v1', 'keys.json');
    const envelope = JSON.parse(await readFile(path, 'utf8')) as { ct: string };
    const bytes = Buffer.from(envelope.ct, 'base64');
    bytes[0] = (bytes[0] ?? 0) ^ 0x01;
    await writeFile(path, JSON.stringify({ ...envelope, ct: bytes.toString('base64') }), 'utf8');

    await expect(state.get('v1/keys.json', 0)).rejects.toThrow(SealedStateError);
  });

  it("refuses a volume written under another deployment's state key", async () => {
    await state.put('v1/keys.json', 0, { kid: 'k' });

    const other = new SealedState(root, randomBytes(32).toString('base64'));
    await expect(other.get('v1/keys.json', 0)).rejects.toThrow(/the node will not start on state it cannot read/);
  });

  it('answers an absent document with undefined, which is a different thing from one that will not open', async () => {
    expect(await state.get('v1/applied/0.json', 0)).toBeUndefined();
    expect(await state.isEmpty()).toBe(true);

    await state.put('v1/applied/0.json', 0, { generation: 0 });
    expect(await state.isEmpty()).toBe(false);
  });

  it('refuses a path that would leave the volume', async () => {
    for (const path of ['../escaped.json', 'v1/../../escaped.json', '/etc/passwd', 'v1//applied.json']) {
      await expect(state.put(path, 0, {})).rejects.toThrow(SealedStateError);
      await expect(state.get(path, 0)).rejects.toThrow(SealedStateError);
    }
  });

  it('refuses a generation that is not a generation', async () => {
    await expect(state.put('v1/applied/0.json', -1, {})).rejects.toThrow(SealedStateError);
    await expect(state.put('v1/applied/0.json', 1.5, {})).rejects.toThrow(SealedStateError);
  });

  it('re-seals a document it moves, so a superseded chain stays readable', async () => {
    await state.put('v1/applied/0.json', 0, { generation: 0 });

    await state.reseal('v1/applied/0.json', 'superseded/2026-12-31/0.json', 0);

    expect(await state.list('v1/applied')).toEqual([]);
    // Readable where it went, and nowhere else: the envelope carries the slot it
    // belongs to, so a copy put back under the live name does not open.
    expect(await state.get('superseded/2026-12-31/0.json', 0)).toEqual({ generation: 0 });
    const archived = await readFile(join(root, 'superseded', '2026-12-31', '0.json'));
    await writeFile(join(root, 'v1', 'applied', '0.json'), archived);
    await expect(state.get('v1/applied/0.json', 0)).rejects.toThrow(SealedStateError);
  });

  it('leaves no half-written document behind, because a chain with a hole in it will not load', async () => {
    await state.put('v1/applied/0.json', 0, { generation: 0 });

    // The write goes to a temporary name and is renamed into place, so a reader —
    // or a Pod that came back after being evicted mid-apply — never sees a partial
    // envelope under the name the chain looks for.
    expect(await state.list('v1/applied')).toEqual(['0.json']);
  });
});
