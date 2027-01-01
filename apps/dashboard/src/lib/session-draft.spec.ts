import type { ConsoleSessionTemplate } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import {
  missingOf,
  parametersBody,
  templateOf,
  withClass,
  withCriterion,
  withCriterionValue,
  withOutputKind,
  withPeer,
} from './session-draft';

/**
 * The form's fields, against the document the node serves and the body it signs
 * (SUP-1420).
 *
 * Every case here is a refusal the node would otherwise produce, which is why it
 * is a test and not a review note: a catalogue that drifts from
 * `ConsoleSessionsService.#check` draws a control whose submit is a 422, and the
 * person filling it in learns their own organization's rule by being refused by
 * it.
 */
const DOCUMENT: ConsoleSessionTemplate = {
  version: '1',
  observedAt: '2027-01-01T09:00:00.000Z',
  parameters: {
    peerOrganizations: ['clinic'],
    attributeClasses: ['dx.c50', 'age.band'],
    outputKind: 'range',
    criteria: [
      { id: 'dx.primary', op: 'eq', value: 'c50' },
      { id: 'age.band', op: 'in', value: ['45-54', '55-64'] },
    ],
  },
  attributeClasses: ['dx.c50', 'age.band', 'biomarker.x.presence'],
  outputKinds: ['aggregate', 'range'],
  peers: [
    { organization: 'clinic', displayName: 'Clinic' },
    { organization: 'lab-a', displayName: 'Lab A' },
  ],
  criteria: [
    { id: 'dx.primary', values: ['c50', 'c34'] },
    { id: 'age.band', values: ['35-44', '45-54', '55-64', '65-74'] },
    { id: 'therapy.line', values: ['first', 'second', 'third'] },
  ],
  minSampleSize: 10,
  passportScope: { kMin: 10, kMax: 20 },
};

describe('templateOf', () => {
  it('opens on the brief’s own question, inside the node’s own catalogue', () => {
    const template = templateOf(DOCUMENT);

    expect(template.outputKind).toBe('range');
    expect(template.outputKinds).toEqual(['aggregate', 'range']);
    expect(template.classes).toEqual([
      { id: 'dx.c50', selected: true, declared: true },
      { id: 'age.band', selected: true, declared: true },
      { id: 'biomarker.x.presence', selected: false, declared: true },
    ]);
    expect(template.peers).toEqual([
      { name: 'Clinic', organization: 'clinic', selected: true, approved: true },
      { name: 'Lab A', organization: 'lab-a', selected: false, approved: true },
    ]);
    // Stated and not asked: the floor is the brief's, and the bound is the
    // passport's (`sessionParametersSchema` carries neither).
    expect(template.minimum).toBe(10);
    expect([template.kMin, template.kMax]).toEqual([10, 20]);
  });

  /**
   * A brief that names something the signed set no longer does.
   *
   * Marked rather than dropped: an operator who was told to ask about a class is
   * owed *your boundary does not declare this* on the row, not a row that
   * silently is not there — and the control is not offered, because the node would
   * refuse it on `parameters.attributeClasses`.
   */
  it('keeps a class the entity set does not declare, and a peer the pack does not approve', () => {
    const template = templateOf({
      ...DOCUMENT,
      parameters: {
        ...(DOCUMENT.parameters as NonNullable<ConsoleSessionTemplate['parameters']>),
        attributeClasses: ['dx.c50', 'genome.sequence'],
        peerOrganizations: ['clinic', 'lab-z'],
      },
    });

    expect(template.classes.at(-1)).toEqual({ id: 'genome.sequence', selected: false, declared: false });
    expect(template.peers.at(-1)).toEqual({
      name: 'lab-z',
      organization: 'lab-z',
      selected: false,
      approved: false,
    });
  });

  it('offers the members of a closed domain, and marks what the brief asks for', () => {
    const [dx, age] = templateOf(DOCUMENT).criteria;

    expect(dx).toMatchObject({ id: 'dx.primary', op: 'eq', selected: true, named: true });
    expect(dx?.values).toEqual([
      { value: 'c50', selected: true },
      { value: 'c34', selected: false },
    ]);
    expect(age?.values.filter((member) => member.selected).map((member) => member.value)).toEqual(['45-54', '55-64']);
  });

  /** A criterion the published vocabulary does not name is a 422, whatever is chosen under it. */
  it('marks a criterion the vocabulary does not name, and offers it no members', () => {
    const template = templateOf({
      ...DOCUMENT,
      parameters: {
        ...(DOCUMENT.parameters as NonNullable<ConsoleSessionTemplate['parameters']>),
        criteria: [{ id: 'patient.name', op: 'eq', value: 'x' }],
      },
    });

    expect(template.criteria.at(0)).toMatchObject({ id: 'patient.name', named: false, values: [], literal: 'x' });
  });

  /**
   * A range stays a range.
   *
   * `between` over a criterion whose domain the vocabulary closes is still a
   * comparison against two numbers, and drawing members under it would offer a
   * narrowing that changes what is being compared.
   */
  it('shows a range as the brief states it rather than as members', () => {
    const template = templateOf({
      ...DOCUMENT,
      parameters: {
        ...(DOCUMENT.parameters as NonNullable<ConsoleSessionTemplate['parameters']>),
        criteria: [{ id: 'age.band', op: 'between', value: { low: 45, high: 64 } }],
      },
    });

    expect(template.criteria.at(0)).toMatchObject({ op: 'between', values: [], literal: '45–64' });
  });

  it('has no floor and no question on a deployment that carries no brief', () => {
    const { parameters: _parameters, minSampleSize: _floor, ...laboratory } = DOCUMENT;
    const template = templateOf(laboratory);

    expect(template.minimum).toBeUndefined();
    expect(template.criteria).toEqual([]);
    expect(template.classes.every((attribute) => !attribute.selected)).toBe(true);
    // The first kind the set permits, so the radio group has a value at all.
    expect(template.outputKind).toBe('aggregate');
  });
});

describe('parametersBody', () => {
  it('sends what is selected, in the shape the node signs', () => {
    expect(parametersBody(templateOf(DOCUMENT))).toEqual({
      peerOrganizations: ['clinic'],
      attributeClasses: ['dx.c50', 'age.band'],
      outputKind: 'range',
      criteria: [
        { id: 'dx.primary', op: 'eq', value: 'c50' },
        { id: 'age.band', op: 'in', value: ['45-54', '55-64'] },
      ],
    });
  });

  /**
   * `eq` for one member, `in` for several — and the operator follows from the
   * choice, not from the brief.
   *
   * The node's own matcher reads the two together (`matchesCriterion`): `eq`
   * against a string, `in` against an array. A draft that kept `in` for one
   * member, or `eq` for two, would be a criterion nothing can satisfy — refused by
   * nobody and answered by an empty cohort.
   */
  it('turns one member into eq and several into in', () => {
    const one = withCriterionValue(templateOf(DOCUMENT), 'age.band', '55-64', false);
    expect(parametersBody(one)?.criteria.at(1)).toEqual({ id: 'age.band', op: 'eq', value: '45-54' });

    const many = withCriterionValue(templateOf(DOCUMENT), 'dx.primary', 'c34', true);
    expect(parametersBody(many)?.criteria.at(0)).toEqual({ id: 'dx.primary', op: 'in', value: ['c50', 'c34'] });
  });

  it('keeps the brief’s own value for a criterion with no members to choose among', () => {
    const template = templateOf({
      ...DOCUMENT,
      parameters: {
        ...(DOCUMENT.parameters as NonNullable<ConsoleSessionTemplate['parameters']>),
        criteria: [
          { id: 'age.band', op: 'between', value: { low: 45, high: 64 } },
          { id: 'dx.primary', op: 'eq', value: 'c50' },
        ],
      },
    });

    expect(parametersBody(template)?.criteria.at(0)).toEqual({
      id: 'age.band',
      op: 'between',
      value: { low: 45, high: 64 },
    });
  });

  /** A criterion asked with none of its members chosen asks for nothing, so it is not sent. */
  it('drops a criterion whose every member was unchecked', () => {
    const none = ['35-44', '45-54', '55-64', '65-74'].reduce(
      (template, member) => withCriterionValue(template, 'age.band', member, false),
      templateOf(DOCUMENT),
    );

    expect(parametersBody(none)?.criteria).toEqual([{ id: 'dx.primary', op: 'eq', value: 'c50' }]);
  });
});

describe('missingOf', () => {
  /**
   * What the node's own `min(1)` would refuse, said before the control is
   * pressed.
   *
   * Each of the three is a `z.array(...).min(1)` on `sessionParametersSchema`, and
   * a body missing one is answered 400 with a list of fields rather than 422 with
   * a sentence — which is the one refusal on this surface a person cannot act on.
   */
  it('names the field a body would be refused on, and nothing once it is complete', () => {
    expect(missingOf(templateOf(DOCUMENT))).toBeUndefined();
    expect(missingOf(withPeer(templateOf(DOCUMENT), 'clinic', false))).toBe('peers');
    expect(
      missingOf(['dx.c50', 'age.band'].reduce((template, id) => withClass(template, id, false), templateOf(DOCUMENT))),
    ).toBe('classes');
    expect(
      missingOf(
        ['dx.primary', 'age.band'].reduce((template, id) => withCriterion(template, id, false), templateOf(DOCUMENT)),
      ),
    ).toBe('criteria');
    expect(parametersBody(withPeer(templateOf(DOCUMENT), 'clinic', false))).toBeUndefined();
  });
});

describe('one field at a time', () => {
  it('cannot select a class the set does not declare or a peer the pack does not approve', () => {
    const template = templateOf({
      ...DOCUMENT,
      parameters: {
        ...(DOCUMENT.parameters as NonNullable<ConsoleSessionTemplate['parameters']>),
        attributeClasses: ['dx.c50', 'genome.sequence'],
        peerOrganizations: ['clinic', 'lab-z'],
      },
    });

    expect(withClass(template, 'genome.sequence', true).classes.at(-1)?.selected).toBe(false);
    expect(withPeer(template, 'lab-z', true).peers.at(-1)?.selected).toBe(false);
  });

  it('changes one field and leaves the rest of the draft alone', () => {
    const template = templateOf(DOCUMENT);
    const next = withOutputKind(withClass(template, 'biomarker.x.presence', true), 'aggregate');

    expect(next.outputKind).toBe('aggregate');
    expect(next.classes.map((attribute) => attribute.selected)).toEqual([true, true, true]);
    expect(next.peers).toEqual(template.peers);
    expect(next.criteria).toEqual(template.criteria);
  });
});
