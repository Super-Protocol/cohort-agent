import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { boundarySlotsOf } from '../boundary-slots.js';
import { loadPolicySet, readPolicies } from '../policy-set.js';
import { policiesDir } from './fixtures.js';

/**
 * The boundary sentence of the Organization Console, read out of the signed set
 * (SUP-1313).
 *
 * Two kinds of case. The first reads the committed sets, because the sentence on
 * the filmed screen is the sentence these produce and a change to either has to
 * break here before it reaches a frame. The second feeds hand-written policies in,
 * to pin what the reader does with a shape it was not designed around — because
 * the officer writes these files and nothing stops them writing a condition the
 * reader has no slot for.
 */
describe('the boundary slots', () => {
  const slotsOf = async (organization: string, attributeClasses: readonly string[] = []) =>
    boundarySlotsOf({
      set: await loadPolicySet({ organization, directory: join(policiesDir, organization) }),
      attributeClasses,
    });

  const from = (source: string, attributeClasses: readonly string[] = []) =>
    boundarySlotsOf({ set: { policies: policiesOf(source) }, attributeClasses });

  it("reads the Clinic's whole sentence out of its own policies", async () => {
    const slots = await slotsOf('clinic', ['age.band', 'biomarker.x.presence', 'dx.c50']);

    expect(slots).toEqual([
      { id: 'aggregate', value: 'aggregate', effect: 'permit', source: 'clinic-aggregates' },
      { id: 'range', value: 'range', effect: 'permit', source: 'clinic-aggregates' },
      {
        id: 'classes',
        value: 'age.band, biomarker.x.presence, dx.c50',
        effect: 'permit',
        source: 'clinic-aggregates',
      },
      { id: 'minimum', value: '10', effect: 'permit', source: 'clinic-aggregates' },
      { id: 'raw', value: 'rawRecords', effect: 'forbid', source: 'clinic-no-raw-records' },
      { id: 'free-text', value: 'freeText', effect: 'forbid', source: 'clinic-no-free-text' },
    ]);
  });

  it('attributes every slot to a policy that is actually in the set', async () => {
    for (const organization of ['pharma', 'clinic', 'lab-a', 'lab-b']) {
      const set = await loadPolicySet({ organization, directory: join(policiesDir, organization) });
      const ids = new Set(set.policies.map((policy) => policy.id));
      for (const slot of boundarySlotsOf({ set, attributeClasses: ['age.band'] })) {
        expect(ids, `${organization}: ${slot.id}`).toContain(slot.source);
      }
    }
  });

  it('leaves the class list off when no policy constrains one', () => {
    // The classes are a fact about the dataset entity; the slot is attributed to
    // the rule that requires a request's classes to be a subset of it. With no
    // such rule the list is part of no rule on this screen.
    const slots = from(
      `@id("p")
       @summary("s")
       permit (principal, action, resource) when { context.outputKind == "aggregate" };`,
      ['age.band'],
    );

    expect(slots.map((slot) => slot.id)).toEqual(['aggregate']);
  });

  it('says nothing about an output kind the boundary stopped permitting', () => {
    const slots = from(
      `@id("aggregates-only")
       @summary("s")
       permit (principal, action, resource) when { context.outputKind == "aggregate" } when {
         context.minSampleSize >= 25
       };`,
    );

    expect(slots).toEqual([
      { id: 'aggregate', value: 'aggregate', effect: 'permit', source: 'aggregates-only' },
      { id: 'minimum', value: '25', effect: 'permit', source: 'aggregates-only' },
    ]);
  });

  it('states the lowest floor of the whole set, not the first one it reads', () => {
    // Several policies carry a floor — `Exchange` and `RunPsi` do in every
    // committed set — and the sentence states what the boundary as a whole allows.
    const slots = from(
      `@id("b-higher")
       @summary("s")
       permit (principal, action, resource) when { context.minSampleSize >= 50 };

       @id("a-lower")
       @summary("s")
       permit (principal, action, resource) when { context.minSampleSize >= 10 };`,
    );

    expect(slots).toEqual([{ id: 'minimum', value: '10', effect: 'permit', source: 'a-lower' }]);
  });

  it('reads a floor a `forbid` sets as no floor at all', () => {
    // `within-passport-floor` is `forbid … context.minSampleSize < context.passportKMin`:
    // it is a ceiling on the delegation, not a permission, and a sentence that read
    // it as "groups of at least …" would report the passport as the boundary.
    const slots = from(
      `@id("within-passport-floor")
       @summary("s")
       forbid (principal, action, resource) when { context.minSampleSize < context.passportKMin };`,
    );

    expect(slots).toEqual([]);
  });

  it('does not read a comparison operand as a rule about that attribute', () => {
    // `context.rawRecords` compared with something is a value being compared. Only
    // a condition that *is* the attribute, or a conjunct of one, forbids anything —
    // otherwise a policy that merely mentions raw records would put a red chip in
    // the sentence.
    const slots = from(
      `@id("mentions-raw")
       @summary("s")
       forbid (principal, action, resource) when { context.rawRecords == context.freeText };`,
    );

    expect(slots).toEqual([]);
  });

  it('finds a forbid among the conjuncts of one condition', () => {
    const slots = from(
      `@id("no-raw-on-exchange")
       @summary("s")
       forbid (principal, action, resource) when { context.rawRecords && context.purpose == "x" };`,
    );

    expect(slots).toEqual([{ id: 'raw', value: 'rawRecords', effect: 'forbid', source: 'no-raw-on-exchange' }]);
  });

  it('reads nothing out of an `unless`, which says the opposite of what it looks like', () => {
    // The one shape that could put a false chip on the screen: a negated condition
    // read as a positive one would say the boundary permits exactly what this set
    // excludes. A slot left off renders as absent, with the Cedar text beside it.
    const slots = from(
      `@id("aggregates-not-ranges")
       @summary("s")
       permit (principal, action, resource)
       when { context.outputKind == "aggregate" }
       unless { context.outputKind == "range" }
       unless { context.minSampleSize >= 1000 };`,
    );

    expect(slots).toEqual([{ id: 'aggregate', value: 'aggregate', effect: 'permit', source: 'aggregates-not-ranges' }]);
  });

  it('reads nothing out of a negated condition, the other way Cedar says the opposite', () => {
    // The mirror of the `unless` case, inside one `when`. `!` is the shape no
    // committed set uses, which is exactly why a reader has to refuse it: the
    // officer writes these files, and a chip read out of a negation would name what
    // the boundary excludes.
    const slots = from(
      `@id("not-ranges")
       @summary("s")
       permit (principal, action, resource)
       when { context.outputKind == "aggregate" }
       when { !(context.outputKind == "range") }
       when { !(context.minSampleSize >= 1000) };`,
    );

    expect(slots).toEqual([{ id: 'aggregate', value: 'aggregate', effect: 'permit', source: 'not-ranges' }]);
  });

  it('reads nothing out of a `forbid` that excludes its own condition', () => {
    // `forbid … unless { context.rawRecords }` forbids everything *but* raw
    // records. A sentence saying they never leave would be the exact inverse.
    const slots = from(
      `@id("everything-but-raw")
       @summary("s")
       forbid (principal, action, resource) unless { context.rawRecords };`,
    );

    expect(slots).toEqual([]);
  });

  it('reads nothing out of a set whose shape it has no slot for', () => {
    const slots = from(
      `@id("opaque")
       @summary("s")
       permit (principal, action, resource) when { resource.synthetic };`,
      ['age.band'],
    );

    expect(slots).toEqual([]);
  });
});

/**
 * Policies parsed the way a node parses them, from text rather than from a
 * directory.
 *
 * `readPolicies` reads a directory and enforces the `@id` and `@summary` rules, so
 * the cases above write policies that satisfy them and this writes them to a
 * temporary file for it — rather than hand-building an AST, which is the one thing
 * these tests must not do: the whole claim is that the slots follow Cedar's own
 * JSON form of a policy.
 */
function policiesOf(source: string) {
  const directory = mkdtempSync(join(tmpdir(), 'cohort-slots-'));
  writeFileSync(join(directory, 'boundary.cedar'), source, 'utf8');
  return readPolicies(directory);
}
