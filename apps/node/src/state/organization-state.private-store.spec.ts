import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { EntityStore, PolicySet } from '@cohort-agent/boundary';
import { SPAN } from '@cohort-agent/receipts';
import type { SignedRecord } from '@cohort-agent/schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clinicConfig } from '../agent/__tests__/clinic-config.js';
import type { LedgerService } from './ledger.service.js';
import { type AppendBoundary, OrganizationStateService } from './organization-state.service.js';
import { SealedState } from './sealed-state.js';
import type { SigningKeyService } from './signing-key.service.js';

/**
 * The private store the archive carries with `?includePrivate=true` (ADR-010
 * §3.3, §3.7).
 *
 * What is asserted here is the one thing the end-to-end suite could not see until
 * SUP-1445 was found: **how many generations one access token authorizes.** Its
 * officer mints a fresh token per request, while a console session holds one for
 * its five minutes and spends it on every apply the officer makes in them — and
 * the store filed a token under its `jti` alone, so the second apply sealed a new
 * envelope over the first one's file and the export of the earlier generation
 * found bytes that would not open under it. The node answered 500, and every
 * organization that had applied more than one thing could no longer take the
 * archive the procedure before a version move asks for.
 *
 * The anchor and the sealed envelopes are the real ones — the committed
 * `policies/clinic` pack, opened the way a start opens it — because what this is
 * about is what the volume holds after two writes. The signing key and the ledger
 * are stand-ins, as in the guards' suite beside this one.
 */
describe('the private store of the generations one token authorized', () => {
  const POLICY_HASH = `sha256/${'P'.repeat(43)}`;
  const SUBJECT = `sha256/${'S'.repeat(43)}`;

  let directory: string;
  let sealed: SealedState;
  let state: OrganizationStateService;

  const setOf = (hash: string): PolicySet =>
    ({ hash, manifest: { version: '0.1.0+g1' }, signerKid: 'k-applied' }) as unknown as PolicySet;
  const entitiesOf = (hash: string): EntityStore => ({ hash, entities: [] }) as unknown as EntityStore;

  /** One apply, as `BoundaryApplyService` asks for it: a base, a pair, a token. */
  const append = async (args: {
    baseGeneration: number;
    entitiesHash: string;
    tokenJti: string;
    token: string;
  }): Promise<void> => {
    await state.append({
      baseGeneration: args.baseGeneration,
      replay: { tokenJti: args.tokenJti, policyHash: POLICY_HASH, entitiesHash: args.entitiesHash },
      build: async () => ({
        files: new Map<string, Buffer>(),
        set: setOf(POLICY_HASH),
        entities: entitiesOf(args.entitiesHash),
        slots: [],
        summaries: {},
      }),
      record: {
        name: SPAN.boundaryApplied,
        at: new Date().toISOString(),
        actor: {
          subjectHash: SUBJECT,
          role: 'officer',
          tokenHash: `sha256/${'T'.repeat(43)}`,
          tokenJti: args.tokenJti,
          issuer: 'https://idp.test/realms/clinic',
        },
      },
      token: args.token,
      displayName: 'c.officer',
      reason: `generation off base ${args.baseGeneration}`,
    } satisfies AppendBoundary);
  };

  /** Two applies inside one token's five minutes, which is one console session. */
  const twoAppliesByOneToken = async (): Promise<void> => {
    await append({
      baseGeneration: 0,
      entitiesHash: `sha256/${'E'.repeat(43)}`,
      tokenJti: 'one-session',
      token: 'jwt',
    });
    await append({
      baseGeneration: 1,
      entitiesHash: `sha256/${'F'.repeat(43)}`,
      tokenJti: 'one-session',
      token: 'jwt',
    });
  };

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cohort-state-private-'));
    sealed = new SealedState(directory, randomBytes(32).toString('base64'));
    const keys = {
      ensure: async (): Promise<void> => {},
      sealed,
      durable: true,
      key: { kid: 'k-applied' },
      sign: async (): Promise<string> => 'c2lnbmF0dXJl',
      retired: [],
    } as unknown as SigningKeyService;
    const ledger = {
      ensure: async (): Promise<void> => {},
      publish: async (_records: readonly SignedRecord[]): Promise<void> => {},
      emit: (): string => '0123456789abcdef',
    } as unknown as LedgerService;

    state = new OrganizationStateService(clinicConfig(), keys, ledger);
    await state.onModuleInit();
    expect(state.inForce.generation).toBe(0);
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('holds the token of every generation it authorized, and not only of the last', async () => {
    await twoAppliesByOneToken();

    const store = await state.exportPrivateStore();

    expect(store.tokens).toEqual([
      { jti: 'one-session', generation: 1, token: 'jwt' },
      { jti: 'one-session', generation: 2, token: 'jwt' },
    ]);
    expect(Object.values(store.actors)).toEqual([{ displayName: 'c.officer' }]);
  });

  it('exports one generation authorized by one token, which is what a fresh organization has', async () => {
    await append({ baseGeneration: 0, entitiesHash: `sha256/${'E'.repeat(43)}`, tokenJti: 'alone', token: 'jwt' });

    const store = await state.exportPrivateStore();
    expect(store.tokens).toEqual([{ jti: 'alone', generation: 1, token: 'jwt' }]);
  });

  /**
   * The five organizations on the stand hold files under the name the store used
   * before this: `private/tokens/<jti>.json`, sealed under the generation of the
   * *last* apply that token made. That one is still the token and is still
   * served; the ones it sealed over are gone, and an archive is not the place to
   * turn an entry nothing can recover into a failed export (§3.7).
   */
  describe('on a claim written before the generation was in the name', () => {
    /** The old layout, as a deployment on the stand holds it. */
    const fileTheOldWay = async (jti: string, generation: number, token: string): Promise<void> => {
      // Nothing under the current name, because this claim was written before it.
      await rm(join(directory, 'v1', 'private', 'tokens'), { recursive: true, force: true });
      await sealed.put(`v1/private/tokens/${jti}.json`, generation, { token });
    };

    it('serves a token filed under the jti alone', async () => {
      await append({ baseGeneration: 0, entitiesHash: `sha256/${'E'.repeat(43)}`, tokenJti: 'older', token: 'jwt' });
      await fileTheOldWay('older', 1, 'the-token-as-it-was-filed');

      const store = await state.exportPrivateStore();
      expect(store.tokens).toEqual([{ jti: 'older', generation: 1, token: 'the-token-as-it-was-filed' }]);
    });

    it('exports the generation whose token that file still is, and skips the one it sealed over', async () => {
      await twoAppliesByOneToken();
      // Which is the state the bug left behind: one file, sealed under the second
      // of the two generations its token authorized.
      await fileTheOldWay('one-session', 2, 'jwt');

      const store = await state.exportPrivateStore();

      expect(store.tokens).toEqual([{ jti: 'one-session', generation: 2, token: 'jwt' }]);
    });
  });
});
