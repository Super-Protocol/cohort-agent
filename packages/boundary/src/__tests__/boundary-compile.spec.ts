import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Entities } from '@cedar-policy/cedar-wasm/nodejs';
import type { BoundarySlot } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { type BoundaryShape, boundaryOf, boundaryShapeOf, compiledSlotsOf } from '../boundary-compile.js';
import { boundarySlotsOf } from '../boundary-slots.js';
import { loadPolicySet, type UnverifiedPolicySet } from '../policy-set.js';
import { assemblePolicySet } from '../policy-set-writer.js';
import { ORGANIZATIONS, policiesDir } from './fixtures.js';

/**
 * The round-trip property ADR-010's consequences require of the compiler:
 *
 * > `boundarySlotsOf(boundaryOf(slots, summaries)) == slots` and the meaning hash
 * > of each committed set is reproduced from its own slots and its own summaries,
 * > which is what catches a compiler that re-authors an officer's line.
 *
 * Over every committed set, because those are the five boundaries the recording
 * and the five deployments run under: a compiler that cannot reproduce them is a
 * compiler that would rewrite a boundary the moment an officer moves a number on
 * the console.
 */
describe('the boundary compiler', () => {
  const read = async (organization: string) => {
    const directory = join(policiesDir, organization);
    const set = await loadPolicySet({ organization, directory });
    const entities = JSON.parse(readFileSync(join(directory, 'entities.json'), 'utf8')) as Entities;
    const shape = boundaryShapeOf({ set, entities });
    if (shape === undefined) throw new Error(`${organization} has no recognised boundary shape`);
    return { set, entities, shape, slots: compiledSlotsOf({ set, entities }) };
  };

  const summariesOf = (set: UnverifiedPolicySet): Record<string, string> =>
    Object.fromEntries(set.policies.map((policy) => [policy.id, policy.summary]));

  const assemble = async (
    organization: string,
    shape: BoundaryShape,
    slots: readonly BoundarySlot[],
    summaries: Record<string, string>,
  ) =>
    await assemblePolicySet({
      organization,
      ...boundaryOf({ shape, slots, summaries }),
      provenance: {
        version: 'test',
        author: 'the compiler under test',
        approvedBy: 'the suite',
        approvedAt: '2026-12-31T00:00:00.000Z',
      },
      label: `${organization} under test`,
    });

  for (const organization of ORGANIZATIONS) {
    it(`reproduces ${organization}'s meaning hash from its own slots and summaries`, async () => {
      const { set, shape, slots } = await read(organization);

      const rebuilt = await assemble(organization, shape, slots, summariesOf(set));

      expect(rebuilt.set.hash).toBe(set.hash);
      expect(rebuilt.set.policies.map((policy) => policy.id)).toEqual(set.policies.map((policy) => policy.id));
    });

    it(`reads ${organization}'s compiled set back as the slots it was compiled from`, async () => {
      const { set, shape, slots, entities } = await read(organization);

      const rebuilt = await assemble(organization, shape, slots, summariesOf(set));
      const rebuiltEntities = JSON.parse((rebuilt.files.get('entities.json') as Buffer).toString('utf8')) as Entities;

      expect(compiledSlotsOf({ set: rebuilt.set, entities: rebuiltEntities })).toEqual(slots);
      // The entity set is reproduced too, because the classes slot is the only
      // part of the sentence that lives in entities rather than in policies.
      expect(rebuiltEntities).toEqual(entities);
    });
  }

  it('moves both floors when the officer moves the minimum, so the sentence stays one number', async () => {
    const { set, shape, slots } = await read('clinic');

    const raised = slots.map((slot) => (slot.id === 'minimum' ? { ...slot, value: '15' } : slot));
    const rebuilt = await assemble('clinic', shape, raised, summariesOf(set));

    expect(rebuilt.set.hash).not.toBe(set.hash);
    expect(boundarySlotsOf({ set: rebuilt.set, attributeClasses: [] })).toContainEqual({
      id: 'minimum',
      value: '15',
      effect: 'permit',
      source: 'clinic-aggregates',
    });
    // The PSI run carries a floor of its own and it moved with the sentence: a
    // boundary whose exchange floor is 15 and whose run floor is 10 would read as
    // 10 on the screen, which is the lowest any permit allows.
    expect((rebuilt.files.get('boundary.cedar') as Buffer).toString('utf8')).not.toContain('>= 10');
  });

  it('narrows the attribute classes inside the catalogue the officer signed', async () => {
    const { set, shape, slots } = await read('clinic');

    const narrowed = slots.map((slot) => (slot.id === 'classes' ? { ...slot, value: 'age.band, dx.c50' } : slot));
    const rebuilt = await assemble('clinic', shape, narrowed, summariesOf(set));
    const entities = JSON.parse((rebuilt.files.get('entities.json') as Buffer).toString('utf8')) as Entities;

    expect(compiledSlotsOf({ set: rebuilt.set, entities })).toContainEqual({
      id: 'classes',
      value: 'age.band, dx.c50',
      effect: 'permit',
      source: 'clinic-aggregates',
    });
    // The policies did not move: which classes exist is a fact about the dataset.
    expect(rebuilt.set.hash).toBe(set.hash);
  });

  it('refuses a class the officer-signed entity set does not declare', async () => {
    const { set, shape, slots } = await read('clinic');

    const widened = slots.map((slot) => (slot.id === 'classes' ? { ...slot, value: 'age.band, genome.wgs' } : slot));

    await expect(assemble('clinic', shape, widened, summariesOf(set))).rejects.toThrow(/genome\.wgs/);
  });

  it('refuses to write a policy whose summary nobody wrote', async () => {
    const { set, shape, slots } = await read('clinic');
    const summaries = { ...summariesOf(set) };
    delete summaries['clinic-aggregates'];

    await expect(assemble('clinic', shape, slots, summaries)).rejects.toThrow(/no @summary for clinic-aggregates/);
  });

  it('refuses a sentence that permits neither aggregates nor ranges', async () => {
    const { set, shape, slots } = await read('clinic');

    const none = slots.filter((slot) => slot.id !== 'aggregate' && slot.id !== 'range');

    await expect(assemble('clinic', shape, none, summariesOf(set))).rejects.toThrow(
      /permits neither aggregates nor ranges/,
    );
  });

  it('drops the range slot into a set that permits aggregates only', async () => {
    const { set, shape, slots } = await read('clinic');

    const aggregatesOnly = slots.filter((slot) => slot.id !== 'range');
    const rebuilt = await assemble('clinic', shape, aggregatesOnly, summariesOf(set));

    expect(boundarySlotsOf({ set: rebuilt.set, attributeClasses: [] }).map((slot) => slot.id)).not.toContain('range');
    expect((rebuilt.files.get('boundary.cedar') as Buffer).toString('utf8')).not.toContain('"range"');
  });

  it("keeps the passport rules whatever the sentence says, because the scope is not the officer's to drop", async () => {
    const { set, shape, slots } = await read('clinic');

    const rebuilt = await assemble('clinic', shape, slots, summariesOf(set));

    expect(rebuilt.set.policies.map((policy) => policy.id)).toContain('within-passport-ceiling');
    expect(rebuilt.set.policies.map((policy) => policy.id)).toContain('within-passport-floor');
  });

  it('refuses to recognise a set that carries a rule the sentence has no place for', async () => {
    const { set, entities } = await read('clinic');

    const extra = {
      ...set,
      policies: [
        ...set.policies,
        {
          id: 'clinic-extra',
          summary: 'A rule nobody has a slot for.',
          effect: 'forbid' as const,
          source: '',
          file: 'extra.cedar',
          ast: {
            effect: 'forbid',
            conditions: [
              {
                kind: 'when',
                body: {
                  '==': { left: { '.': { left: { Var: 'context' }, attr: 'purpose' } }, right: { Value: 'other' } },
                },
              },
            ],
          },
        },
      ],
    };

    expect(boundaryShapeOf({ set: extra, entities })).toBeUndefined();
  });
});
