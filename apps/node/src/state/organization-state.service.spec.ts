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
import { type AppendBoundary, OrganizationStateService, StaleBoundary } from './organization-state.service.js';
import { SealedState } from './sealed-state.js';
import type { SigningKeyService } from './signing-key.service.js';

/**
 * The two guards an apply passes through, over the Clinic's committed pack
 * (ADR-010 §6).
 *
 * Both are about one thing: **what identifies the set in force.** It is the
 * generation, or equivalently the pair (meaning hash, entity set hash) — never the
 * meaning hash on its own, because the `classes` slot of the officer's sentence
 * compiles into `entities.json` and not into the policies, so an apply that only
 * narrows the attribute catalogue lands a generation whose meaning hash equals the
 * one before it (SUP-1408 and SUP-1412 assert that about the same apply). Keyed on
 * the hash, the compare-and-swap let a screen drawn before such an apply revert it
 * and the replay guard swallowed the second narrowing of an officer's five minutes
 * as a retry of the first (SUP-1414).
 *
 * The anchor, the entity store and the sealed envelopes are the real ones — the
 * committed `policies/clinic` pack, opened the way a start opens it. What `build`
 * hands back is a stand-in, and deliberately: compiling Cedar is
 * `BoundaryApplyService`'s and the end-to-end suite's, while what is asserted here
 * is which *pairs of hashes* this service treats as the same set — and naming them
 * is the only way to put two generations under one meaning hash in a unit test.
 */
describe('the guards on an append of a boundary generation', () => {
  const POLICY_HASH = `sha256/${'P'.repeat(43)}`;
  const ENTITIES_ONE = `sha256/${'E'.repeat(43)}`;
  const ENTITIES_TWO = `sha256/${'F'.repeat(43)}`;
  const ENTITIES_THREE = `sha256/${'G'.repeat(43)}`;

  let directory: string;
  let state: OrganizationStateService;
  let published: readonly SignedRecord[] = [];

  /** A set whose only interesting property is the two hashes the guards read. */
  const setOf = (hash: string): PolicySet =>
    ({ hash, manifest: { version: '0.1.0+g1' }, signerKid: 'k-applied' }) as unknown as PolicySet;
  const entitiesOf = (hash: string): EntityStore => ({ hash, entities: [] }) as unknown as EntityStore;

  /** One apply, as `BoundaryApplyService` asks for it: a base, a pair, a token. */
  const append = async (args: {
    baseGeneration: number;
    policyHash?: string;
    entitiesHash: string;
    tokenJti?: string;
  }): Promise<Awaited<ReturnType<OrganizationStateService['append']>>> => {
    const policyHash = args.policyHash ?? POLICY_HASH;
    return await state.append({
      baseGeneration: args.baseGeneration,
      replay: {
        ...(args.tokenJti === undefined ? {} : { tokenJti: args.tokenJti }),
        policyHash,
        entitiesHash: args.entitiesHash,
      },
      build: async () => ({
        files: new Map<string, Buffer>(),
        set: setOf(policyHash),
        entities: entitiesOf(args.entitiesHash),
        slots: [],
        summaries: {},
      }),
      record: {
        name: SPAN.boundaryApplied,
        at: new Date().toISOString(),
        actor: {
          subjectHash: `sha256/${'S'.repeat(43)}`,
          role: 'officer',
          tokenHash: `sha256/${'T'.repeat(43)}`,
          ...(args.tokenJti === undefined ? {} : { tokenJti: args.tokenJti }),
          issuer: 'https://idp.test/realms/clinic',
        },
      },
    } satisfies AppendBoundary);
  };

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cohort-state-guards-'));
    const sealed = new SealedState(directory, randomBytes(32).toString('base64'));
    /* The signing key and the ledger are stand-ins: what a signature is made with
       is `SigningKeyService`'s own suite, and this one would otherwise generate a
       P-256 key per case to produce a string it never checks. The sealed state is
       real, because `append` writes through it and a guard that refused before the
       write and one that refused after it are the same test without it. */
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
      publish: async (records: readonly SignedRecord[]): Promise<void> => {
        published = records;
      },
      emit: (): string => '0123456789abcdef',
    } as unknown as LedgerService;

    state = new OrganizationStateService(clinicConfig(), keys, ledger);
    await state.onModuleInit();
    // Generation 0 is the pack, rebuilt on an empty claim — the state every one of
    // these cases starts from.
    expect(state.inForce.generation).toBe(0);
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  describe('the compare-and-swap', () => {
    it('refuses a screen drawn before a classes-only apply, which left the meaning hash where it was', async () => {
      // Generation 1, which is the screen both officers below are drawn on.
      await append({ baseGeneration: 0, entitiesHash: ENTITIES_ONE, tokenJti: 'earlier' });

      // Officer B narrows the catalogue: the entity set moves and the meaning hash
      // does not. This is the apply a hash-keyed guard cannot see at all.
      const narrowed = await append({ baseGeneration: 1, entitiesHash: ENTITIES_TWO, tokenJti: 'officer-b' });
      expect(narrowed.generation).toBe(2);
      expect(state.inForce.set.hash).toBe(POLICY_HASH);

      /* Officer A applies from the screen drawn on generation 1, whose slots still
         carry the class B has just taken out. The base they name and the set in
         force mean the same thing, so the compare-and-swap on the meaning hash
         passed this and generation 3 reverted B's narrowing without a word. */
      await expect(append({ baseGeneration: 1, entitiesHash: ENTITIES_THREE, tokenJti: 'officer-a' })).rejects.toThrow(
        StaleBoundary,
      );
      expect(state.inForce.generation).toBe(2);
      expect(state.inForce.entities.hash).toBe(ENTITIES_TWO);
      expect(state.records.map((signed) => signed.record.generation)).toEqual([0, 1, 2]);
    });

    it('names the generation in force, which is what the screen has to re-read against', async () => {
      await append({ baseGeneration: 0, entitiesHash: ENTITIES_ONE, tokenJti: 'earlier' });
      await append({ baseGeneration: 1, entitiesHash: ENTITIES_TWO, tokenJti: 'officer-b' });

      const refused = await append({ baseGeneration: 1, entitiesHash: ENTITIES_THREE }).then(
        () => undefined,
        (cause: unknown) => cause as StaleBoundary,
      );

      expect(refused).toBeInstanceOf(StaleBoundary);
      expect(refused?.currentGeneration).toBe(2);
      // The hash travels too, for the reader who lines the refusal up with the
      // ledger — and it is the very hash the stale screen was drawn on, which is
      // precisely why the number and not the hash is what the guard compares.
      expect(refused?.currentHash).toBe(POLICY_HASH);
    });

    it('takes an apply drawn on the generation in force', async () => {
      await append({ baseGeneration: 0, entitiesHash: ENTITIES_ONE, tokenJti: 'officer-b' });
      const second = await append({ baseGeneration: 1, entitiesHash: ENTITIES_TWO, tokenJti: 'officer-a' });

      expect(second).toMatchObject({ generation: 2, duplicate: false });
      expect(state.inForce.entities.hash).toBe(ENTITIES_TWO);
      expect(published.map((signed) => signed.record.generation)).toEqual([0, 1, 2]);
    });
  });

  describe('the replay guard', () => {
    it('lands a second classes-only narrowing by the same token as its own generation', async () => {
      const first = await append({ baseGeneration: 0, entitiesHash: ENTITIES_ONE, tokenJti: 'one-token' });
      expect(first).toMatchObject({ generation: 1, duplicate: false });

      // The same token, the same meaning hash, a different catalogue: a second
      // narrowing and not a retry. Keyed on the meaning hash it was answered as a
      // duplicate of the first, nothing was written, and the officer was told the
      // earlier generation was their change.
      const second = await append({ baseGeneration: 1, entitiesHash: ENTITIES_TWO, tokenJti: 'one-token' });

      expect(second).toMatchObject({ generation: 2, duplicate: false });
      expect(state.inForce.entities.hash).toBe(ENTITIES_TWO);
      expect(state.records.map((signed) => signed.record.generation)).toEqual([0, 1, 2]);
    });

    it('still answers a retry of the generation in force with what it did', async () => {
      const applied = await append({ baseGeneration: 0, entitiesHash: ENTITIES_ONE, tokenJti: 'one-token' });

      /* The first attempt's answer was lost on the way back, so the client sends
         the same body with the same token: the same pair, on a base that has moved
         precisely because that attempt landed. Answered with what it did, and
         nothing written — the one answer worse than a 409 here is a 409 (§6). */
      const retried = await append({ baseGeneration: 0, entitiesHash: ENTITIES_ONE, tokenJti: 'one-token' });

      expect(retried).toMatchObject({ generation: applied.generation, duplicate: true });
      expect(state.records.map((signed) => signed.record.generation)).toEqual([0, 1]);
    });

    it('treats a change by another token on a stale base as stale, never as a retry', async () => {
      await append({ baseGeneration: 0, entitiesHash: ENTITIES_ONE, tokenJti: 'one-token' });

      await expect(
        append({ baseGeneration: 0, entitiesHash: ENTITIES_ONE, tokenJti: 'another-token' }),
      ).rejects.toThrow(StaleBoundary);
    });
  });
});
