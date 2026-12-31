import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BoundaryApplied, ConsoleBoundary } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BoundaryService } from '../boundary/boundary.service.js';
import { type FakeIdentityProvider, startIdentityProvider } from '../testing/identity-provider.js';
import { Cohort, type Peer } from '../testing/index.js';

/**
 * Two applies that move only the attribute catalogue, through the two guards an
 * apply passes (ADR-010 §6, SUP-1414).
 *
 * The `classes` slot of the officer's sentence compiles into `entities.json` and
 * not into the policies, so narrowing the catalogue produces a generation whose
 * **meaning hash equals the one before it**. That is the fact both guards used to
 * be blind to: keyed on the meaning hash, the compare-and-swap could not tell a
 * screen drawn before such an apply from one drawn after it, and the replay guard
 * read a second narrowing by the same token as a retry of the first — nothing was
 * written and the officer was told the earlier generation was their change.
 *
 * Everything here is the real path: the compiler, cedar-wasm's strict validation,
 * the organization signing key, the sealed envelopes and the engine swap. One node
 * and no handshake, because what is under test is what the node accepts and
 * refuses, not what a peer then sees — `boundary-apply.e2e` is where that is.
 */
describe('an apply that moves only the attribute catalogue', () => {
  let cohort: Cohort;
  let lab: Peer;
  let idp: FakeIdentityProvider;
  let generation0Hash: string;
  let secondNarrowing: BoundaryApplied;
  /** The catalogue as generation 1 left it — the screen the stale apply is drawn on. */
  let atGenerationOne: readonly string[] = [];

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Laboratory A identity' });
    cohort = await Cohort.start(['lab-a'], {
      identityProviders: { 'lab-a': idp.pack },
      stateDirectories: { 'lab-a': mkdtempSync(join(tmpdir(), 'cohort-state-classes-')) },
      stateKeys: { 'lab-a': randomBytes(32).toString('base64') },
    });
    lab = cohort.peer('lab-a');
    generation0Hash = lab.node.get(BoundaryService).policyHash;
  }, 180_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  /** One officer, one `jti`: every apply below is authorized by the same token. */
  const officer = (): Promise<string> =>
    idp.token({ roles: ['officer'], preferredUsername: 'a.officer', jti: 'one-token-two-narrowings' });

  const boundaryPage = async (): Promise<ConsoleBoundary> =>
    (await (
      await fetch(`${lab.nodeOrigin}/internal/console/boundary`, {
        headers: { accept: 'application/json', authorization: `Bearer ${await officer()}` },
      })
    ).json()) as ConsoleBoundary;

  const classesOf = (page: ConsoleBoundary): string[] =>
    page.slots.find((slot) => slot.id === 'classes')?.value.split(', ') ?? [];

  /**
   * The sentence in force with the catalogue set to `classes` and nothing else
   * touched, applied against `baseGeneration`.
   *
   * The summaries are pre-filled from the set in force, because `@summary` is the
   * officer's own reading of the rule and sits inside the hashed AST: a body that
   * left them out would be refused as a change nobody wrote a reading for.
   */
  const applyClasses = async (args: {
    classes: readonly string[];
    baseGeneration: number;
    reason: string;
  }): Promise<Response> => {
    const page = await boundaryPage();
    return await fetch(`${lab.nodeOrigin}/internal/console/boundary/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await officer()}` },
      body: JSON.stringify({
        slots: page.slots.map((slot) => (slot.id === 'classes' ? { ...slot, value: args.classes.join(', ') } : slot)),
        summaries: Object.fromEntries(
          page.source
            .flatMap((file) => [...file.text.matchAll(/@id\("([^"]+)"\)\s*\n@summary\("((?:[^"\\]|\\.)*)"\)/g)])
            .map((match) => [match[1] as string, (match[2] as string).replace(/\\(["\\])/g, '$1')]),
        ),
        baseGeneration: args.baseGeneration,
        reason: args.reason,
      }),
    });
  };

  /** One class out of the catalogue, against the generation it is read from. */
  const narrowTheClasses = async (baseGeneration: number): Promise<Response> => {
    const classes = classesOf(await boundaryPage());
    expect(classes.length).toBeGreaterThan(1);
    return await applyClasses({
      classes: classes.slice(1),
      baseGeneration,
      reason: `a class left the catalogue (base generation ${baseGeneration})`,
    });
  };

  it('is a generation whose meaning hash did not move, which is why a hash is not its identity', async () => {
    const page = await boundaryPage();
    expect(page.generation).toBe(0);
    const before = classesOf(page);

    const response = await narrowTheClasses(0);
    expect(response.status).toBe(200);
    const firstNarrowing = (await response.json()) as BoundaryApplied;

    expect(firstNarrowing.generation).toBe(1);
    // The whole premise of this suite: generation 1 means exactly what generation
    // 0 meant, and what moved is the entity set beside it.
    expect(firstNarrowing.policyHash).toBe(generation0Hash);
    expect(firstNarrowing.previousHash).toBe(generation0Hash);
    expect(classesOf(await boundaryPage())).toEqual(before.slice(1));
  }, 60_000);

  it('lands a second narrowing by the same token as its own generation, not as a retry of the first', async () => {
    atGenerationOne = classesOf(await boundaryPage());

    const response = await narrowTheClasses(1);
    expect(response.status).toBe(200);
    secondNarrowing = (await response.json()) as BoundaryApplied;

    /* The same token and the same meaning hash as the generation in force, and a
       different catalogue: a second change and not a retry. Answered as a duplicate
       it would have reported generation 1 as a success, written nothing, and left a
       class in the catalogue the officer had taken out (SUP-1414). */
    expect(secondNarrowing.generation).toBe(2);
    expect(secondNarrowing.policyHash).toBe(generation0Hash);
    expect(classesOf(await boundaryPage())).toEqual(atGenerationOne.slice(1));
    expect((await boundaryPage()).history?.map((entry) => entry.generation)).toEqual([2, 1, 0]);
  }, 60_000);

  it('refuses an apply drawn on the generation before it, which the meaning hash cannot tell apart', async () => {
    /* The screen officer A was looking at: generation 1, with the catalogue as it
       stood before the second narrowing. Applying it would put that class back —
       and its meaning hash is the meaning hash of everything in this suite, so a
       compare-and-swap keyed on the hash passed it and reverted a change the node
       had already signed and published (SUP-1414). */
    const response = await applyClasses({
      classes: atGenerationOne,
      baseGeneration: 1,
      reason: 'a screen drawn before the second narrowing',
    });

    expect(response.status).toBe(409);
    const refused = (await response.json()) as { status: string; currentGeneration: number; currentHash: string };
    expect(refused).toMatchObject({ status: 'stale-boundary', currentGeneration: 2 });
    // The hash in force is the hash that screen was drawn on, which is the whole
    // reason the number is what the guard compares.
    expect(refused.currentHash).toBe(generation0Hash);
    expect(refused.currentHash).toBe(secondNarrowing.policyHash);

    const page = await boundaryPage();
    expect(page.generation).toBe(2);
    expect(classesOf(page)).not.toEqual(atGenerationOne);
  }, 60_000);
});
