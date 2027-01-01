import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateNodeKeys, type NodeKeys } from '@cohort-agent/peer-attestation';
import { beforeEach, describe, expect, it } from 'vitest';

import { PROCESS_KEYS_PATH, ProcessKeyHistory, type PublishedProcessKeys } from '../process-key-history.service.js';
import { SealedState } from '../sealed-state.js';
import type { SigningKeyService } from '../signing-key.service.js';

/**
 * What a start makes of the per-process key history it finds on the claim
 * (SUP-1430, ADR-006 decision 3).
 *
 * The e2e in `src/__tests__/organization-state.e2e.spec.ts` covers the path a
 * deployment actually takes — restart, publish, no claim no history. These are
 * the two things that path cannot reach: a claim whose bytes are **there** and do
 * not say what they claim, and a second `ensure` inside one process.
 *
 * The first is the rule the whole sealed layout rests on: a claim this node
 * cannot read is a refusal to start, never a degraded mode (ADR-010 §3.2). Here
 * it has a sharper form than elsewhere — the list is what `identity.json`
 * publishes as the keys an earlier lifetime signed with, so a `kid` that is not
 * the thumbprint of the key beside it would make this deployment vouch for a
 * signature that key cannot have made.
 */
describe('the per-process key history a start finds', () => {
  let directory: string;
  let stateKey: string;
  let keys: NodeKeys;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cohort-process-keys-'));
    stateKey = randomBytes(32).toString('base64');
    keys = await generateNodeKeys();
  });

  /** The service over a claim, with the one answer it asks the signing key for. */
  const history = (): ProcessKeyHistory =>
    new ProcessKeyHistory({ sealed: new SealedState(directory, stateKey) } as SigningKeyService);

  const published = (from: NodeKeys, instance = 'i-01'): PublishedProcessKeys => ({
    instance,
    identity: { kid: from.identity.kid, publicJwk: from.identity.publicJwk },
    receipt: { kid: from.receipt.kid, publicJwk: from.receipt.publicJwk },
  });

  it('refuses to start on a retired key whose id is not the thumbprint of the key it labels', async () => {
    const earlier = await generateNodeKeys();
    const sealed = new SealedState(directory, stateKey);
    await sealed.ensure('v1');
    await sealed.put(PROCESS_KEYS_PATH, 0, {
      current: published(keys),
      // A public half relabelled with somebody else's id. The envelope opens — it
      // is sealed under this deployment's own state key — and what is inside it
      // still does not say what it claims.
      retiredIdentity: [
        {
          kid: earlier.receipt.kid,
          publicJwk: earlier.identity.publicJwk,
          instance: 'i-01',
          retiredAt: '2026-12-24T09:00:00.000Z',
        },
      ],
      retiredReceipt: [],
    });

    await expect(history().ensure(published(keys))).rejects.toThrow(
      /the sealed retiredIdentity key .* is not the thumbprint of the key it labels/,
    );
  });

  it('keeps a well-formed history and retires the lifetime it succeeds', async () => {
    const earlier = await generateNodeKeys();
    const first = history();
    await first.ensure(published(earlier, 'i-01'));

    const second = history();
    await second.ensure(published(keys, 'i-01'));

    expect(second.published.retiredIdentity).toEqual([
      expect.objectContaining({ kid: earlier.identity.kid, instance: 'i-01' }),
    ]);
    expect(second.published.retiredReceipt).toEqual([
      expect.objectContaining({ kid: earlier.receipt.kid, instance: 'i-01' }),
    ]);
    // The instance is the same string in both lifetimes, because `COHORT_INSTANCE`
    // is a chart value — so what tells them apart is the `kid`, which is why a
    // retired entry carries one (SUP-1436 is whether the instance should move).
    expect(second.published.retiredIdentity[0]?.instance).toBe(published(keys).instance);
  });

  it('retires nothing on a second ensure inside one process', async () => {
    const earlier = await generateNodeKeys();
    await history().ensure(published(earlier));

    const service = history();
    await service.ensure(published(keys));
    // `rebuild()` re-publishes the document after a signing-key rotation and calls
    // through here again; a second retirement there would retire this process's own
    // keys while it is still signing with them.
    await service.ensure(published(keys));

    expect(service.published.retiredIdentity.map((key) => key.kid)).toEqual([earlier.identity.kid]);
  });

  it('keeps no history at all for a deployment with no claim', async () => {
    const service = new ProcessKeyHistory({ sealed: null } as SigningKeyService);

    await service.ensure(published(keys));

    expect(service.published).toEqual({ retiredIdentity: [], retiredReceipt: [] });
  });
});
