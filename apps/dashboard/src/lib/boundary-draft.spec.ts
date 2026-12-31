import type { BoundaryChange } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';
import {
  appliedCedarOf,
  cedarDiffOf,
  diffCountOf,
  draftOf,
  generationsOf,
  isChanged,
  membersOf,
  movedOf,
  rollbackSlotsOf,
  shownDraft,
  slotsAtOf,
  staleSummariesOf,
  summariesOf,
  toggledList,
} from './boundary-draft';
import type { BoundarySlot } from './room';

const applied: BoundarySlot[] = [
  { id: 'aggregate', value: 'aggregate', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'range', value: 'range', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'classes', value: 'age.band, biomarker.x.presence, dx.c50', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'minimum', value: '10', effect: 'permit', source: 'clinic-aggregates' },
  { id: 'raw', value: 'rawRecords', effect: 'forbid', source: 'clinic-no-raw-records' },
  { id: 'free-text', value: 'freeText', effect: 'forbid', source: 'clinic-no-free-text' },
];

const LABELS: Record<string, string> = { minimum: 'smallest group', classes: 'attribute classes' };
const label = (id: string) => LABELS[id] ?? id;

describe('the draft over the applied sentence', () => {
  it('keeps every slot and marks only the one that moved', () => {
    const draft = draftOf(applied, { minimum: '25' });
    expect(draft).toHaveLength(applied.length);
    expect(draft.filter((slot) => slot.changed)).toEqual([
      { id: 'minimum', value: '25', effect: 'permit', source: 'clinic-aggregates', changed: true, previous: '10' },
    ]);
    expect(isChanged(draft)).toBe(true);
  });

  it('is not a change when the value is set back to what is applied', () => {
    /* An apply that changes nothing would still be a new generation, a new
       signature and a receipt saying an officer changed the boundary. The screen
       has to be able to tell the difference, and this is where it does. */
    const draft = draftOf(applied, { minimum: '10' });
    expect(draft.some((slot) => slot.changed)).toBe(false);
    expect(isChanged(draft)).toBe(false);
  });

  it('carries how each slot is edited and leaves a slot with no edit uneditable', () => {
    const draft = draftOf(
      applied,
      {},
      { classes: { choices: ['age.band', 'dx.c50'], list: true }, minimum: { number: true } },
    );
    expect(draft.find((slot) => slot.id === 'classes')).toMatchObject({ choices: ['age.band', 'dx.c50'], list: true });
    expect(draft.find((slot) => slot.id === 'minimum')).toMatchObject({ number: true });
    /* The two `forbid` slots and the two output kinds: nothing to choose between
       and no number to type, so the screen draws a word rather than a control. */
    expect(draft.find((slot) => slot.id === 'raw')?.choices).toBeUndefined();
    expect(draft.find((slot) => slot.id === 'raw')?.number).toBeUndefined();
  });
});

describe('what moved, in the words ADR-010 §2.6 fixes', () => {
  it('reads as the slot, its old value and its new one', () => {
    expect(movedOf(draftOf(applied, { minimum: '15' }), label)).toBe('smallest group 10 → 15');
  });

  it('joins two moves rather than naming only the first', () => {
    const draft = draftOf(applied, { minimum: '25', classes: 'age.band, dx.c50' });
    expect(movedOf(draft, label)).toBe(
      'attribute classes age.band, biomarker.x.presence, dx.c50 → age.band, dx.c50 · smallest group 10 → 25',
    );
  });

  it('is empty for a draft that moved nothing', () => {
    expect(movedOf(draftOf(applied, {}), label)).toBe('');
  });
});

/* The two rules of the committed clinic set that carry the floor, shortened to
   the lines that matter. Raising the smallest group rewrites one line inside
   each of them, and the whole argument for showing the Cedar beside the sentence
   is that one word in the sentence is two edits in two different rules. */
const APPLIED_CEDAR = `@id("clinic-aggregates")
permit (
  principal,
  action == Cohort::Action::"Exchange"
) when {
  context.minSampleSize >= 10 &&
  resource.attributeClasses.containsAll(context.attributeClasses)
};

@id("clinic-psi-run")
permit (
  principal,
  action == Cohort::Action::"RunPsi"
) when {
  context.minSampleSize >= 10 &&
  resource.attributeClasses.containsAll(context.attributeClasses)
};`;

const COMPILED_CEDAR = APPLIED_CEDAR.replaceAll('>= 10', '>= 25');

describe('the compiled set beside the applied one', () => {
  const lines = cedarDiffOf(APPLIED_CEDAR, COMPILED_CEDAR);

  it('marks the two lines that changed and no others', () => {
    expect(diffCountOf(lines)).toEqual({ added: 2, removed: 2 });
    expect(lines.filter((line) => line.state === 'removed').map((line) => line.text.trim())).toEqual([
      'context.minSampleSize >= 10 &&',
      'context.minSampleSize >= 10 &&',
    ]);
    expect(lines.filter((line) => line.state === 'added').map((line) => line.text.trim())).toEqual([
      'context.minSampleSize >= 25 &&',
      'context.minSampleSize >= 25 &&',
    ]);
  });

  it('keeps every line of the compiled set, in its own order', () => {
    const kept = lines.filter((line) => line.state !== 'removed').map((line) => line.text);
    expect(kept).toEqual(COMPILED_CEDAR.split('\n'));
  });

  it('marks nothing when the compiled set is the applied one', () => {
    const same = cedarDiffOf(APPLIED_CEDAR, APPLIED_CEDAR);
    expect(diffCountOf(same)).toEqual({ added: 0, removed: 0 });
    expect(same.map((line) => line.text)).toEqual(APPLIED_CEDAR.split('\n'));
  });

  it('marks a whole policy that was added rather than every line after it', () => {
    /* The reason this is a longest-common-subsequence diff and not a positional
       comparison: a set that gained a rule shifts every line after it, and a
       positional diff would report the rest of the file as changed on the one
       screen where the diff is what is being signed. */
    const withExtra = `${APPLIED_CEDAR}\n\n@id("clinic-no-free-text")\nforbid (principal, action, resource) when { context.freeText };`;
    const added = cedarDiffOf(APPLIED_CEDAR, withExtra);
    expect(diffCountOf(added)).toEqual({ added: 3, removed: 0 });
  });

  it('marks a removed policy as removed and keeps it on the screen', () => {
    const shorter = APPLIED_CEDAR.split('\n').slice(0, 8).join('\n');
    const removed = cedarDiffOf(APPLIED_CEDAR, shorter);
    expect(diffCountOf(removed).removed).toBeGreaterThan(0);
    expect(diffCountOf(removed).added).toBe(0);
  });
});

describe('a list slot, where a choice adds or drops a member', () => {
  const order = ['age.band', 'biomarker.x.presence', 'dx.c50', 'sex'];

  it('drops the member that is in the list', () => {
    expect(toggledList('age.band, biomarker.x.presence, dx.c50', 'biomarker.x.presence', order)).toBe(
      'age.band, dx.c50',
    );
  });

  it('adds the member that is not, in the catalogue’s own order', () => {
    /* The compiler sorts the classes it writes, so a draft that kept the order
       somebody clicked in would show a diff the apply then does not produce. */
    expect(toggledList('dx.c50', 'age.band', order)).toBe('age.band, dx.c50');
  });

  it('leaves the empty list empty, for the node to refuse by name', () => {
    // `a boundary over no attribute class at all permits nothing` is the node's
    // own sentence, and it is the one the officer should read — not a button this
    // screen quietly declined to answer.
    expect(toggledList('dx.c50', 'dx.c50', order)).toBe('');
    expect(membersOf('')).toEqual([]);
  });
});

describe('the sentence as a reader sees it', () => {
  it('shows the noun for a slot whose value is a context attribute', () => {
    /* `rawRecords` is what travels back on the apply and `Raw records` is what
       the sentence says; the draft keeps the first and this is the one place the
       two are allowed to differ. */
    const shown = shownDraft(draftOf(applied, {}), (id) => (id === 'raw' ? 'Raw records' : undefined));
    expect(shown.find((slot) => slot.id === 'raw')?.value).toBe('Raw records');
    expect(shown.find((slot) => slot.id === 'minimum')?.value).toBe('10');
  });
});

/* Four generations of one organization, as the node serves them: newest first,
   each diff the move between that generation and the one before it. */
const HISTORY: BoundaryChange[] = [
  {
    generation: 3,
    at: '2026-12-27T09:14:00Z',
    policyHash: `sha256/${'c'.repeat(43)}`,
    previousHash: `sha256/${'b'.repeat(43)}`,
    signerKid: 'signing-kid',
    actor: {
      subjectHash: `sha256/${'s'.repeat(43)}`,
      role: 'officer',
      tokenHash: `sha256/${'t'.repeat(43)}`,
      issuer: 'https://idp.example/realms/clinic',
    },
    appliedBy: 'M. Halvorsen',
    receiptSpanId: '0f2a91c4',
    diff: [{ id: 'minimum', from: '10', to: '25' }],
  },
  {
    generation: 2,
    at: '2026-12-19T16:02:00Z',
    policyHash: `sha256/${'b'.repeat(43)}`,
    previousHash: `sha256/${'a'.repeat(43)}`,
    signerKid: 'signing-kid',
    actor: {
      subjectHash: `sha256/${'u'.repeat(43)}`,
      role: 'officer',
      tokenHash: `sha256/${'v'.repeat(43)}`,
      issuer: 'https://idp.example/realms/clinic',
    },
    diff: [
      {
        id: 'classes',
        from: 'age.band, biomarker.x.presence, dx.c50, sex',
        to: 'age.band, biomarker.x.presence, dx.c50',
      },
    ],
  },
  {
    generation: 1,
    at: '2026-12-11T11:47:00Z',
    policyHash: `sha256/${'a'.repeat(43)}`,
    previousHash: `sha256/${'0'.repeat(43)}`,
    signerKid: 'signing-kid',
    actor: {
      subjectHash: `sha256/${'u'.repeat(43)}`,
      role: 'operator',
      tokenHash: `sha256/${'w'.repeat(43)}`,
      issuer: 'https://idp.example/realms/clinic',
    },
    appliedBy: 'K. Devi',
    receiptSpanId: '0a4432e7',
    diff: [{ id: 'range', from: undefined, to: 'range' }],
  },
  {
    generation: 0,
    at: '2026-12-01T08:00:00Z',
    policyHash: `sha256/${'0'.repeat(43)}`,
    signerKid: 'officer-kid',
    diff: [],
  },
];

/** The set in force at generation 3: the floor at 25, three classes, both kinds. */
const IN_FORCE: BoundarySlot[] = applied.map((slot) => (slot.id === 'minimum' ? { ...slot, value: '25' } : slot));

describe('the sentence an earlier generation was running', () => {
  it('walks the floor back through the generation that moved it', () => {
    const at2 = slotsAtOf(IN_FORCE, HISTORY, 2);
    expect(at2?.find((slot) => slot.id === 'minimum')?.value).toBe('10');
    expect(at2?.find((slot) => slot.id === 'classes')?.value).toBe('age.band, biomarker.x.presence, dx.c50');
  });

  it('walks a narrowing back to the catalogue the officer signed', () => {
    /* The console edits within the **anchor's** shape, so the classes the sentence
       may widen back into are the ones generation 0 declared — which is what the
       catalogue on the screen is read from. */
    const at1 = slotsAtOf(IN_FORCE, HISTORY, 1);
    expect(at1?.find((slot) => slot.id === 'classes')?.value).toBe('age.band, biomarker.x.presence, dx.c50, sex');
  });

  it('drops a slot the generation after it added', () => {
    // Generation 1 added the `range` kind; generation 0 did not permit it, and a
    // reconstruction that kept the slot would claim a permit the pack never had.
    expect(slotsAtOf(IN_FORCE, HISTORY, 0)?.map((slot) => slot.id)).not.toContain('range');
  });

  it('is the set in force for the generation in force', () => {
    expect(slotsAtOf(IN_FORCE, HISTORY, 3)).toEqual(IN_FORCE);
  });

  it('refuses a generation the history does not reach', () => {
    /* A rollback offered from a reconstruction with a hole in it would put a
       sentence on screen that no generation ever was, so the screen draws no
       control at all rather than that. */
    expect(slotsAtOf(IN_FORCE, HISTORY, 4)).toBeUndefined();
    expect(slotsAtOf(IN_FORCE, HISTORY, -1)).toBeUndefined();
    const withGap = HISTORY.filter((entry) => entry.generation !== 2);
    expect(slotsAtOf(IN_FORCE, withGap, 1)).toBeUndefined();
  });

  it('has nothing to walk on a node with no history', () => {
    expect(slotsAtOf(IN_FORCE, [], 0)).toBeUndefined();
  });

  it('refuses a generation that dropped a slot, rather than leaving the rest undone', () => {
    /* Undoing a drop means putting the slot back, and the record says what it
       held and not which Cedar rule it lived in — the chain carries slots, not
       policies. A walk that invented a `source` would be naming a rule nobody
       wrote, and one that skipped the entry would answer with a sentence that is
       missing part of a change it claims to have undone. */
    const dropped: BoundaryChange[] = [
      { ...(HISTORY[0] as BoundaryChange), diff: [{ id: 'free-text', from: 'freeText' }] },
      ...HISTORY.slice(1),
    ];
    const withoutFreeText = IN_FORCE.filter((slot) => slot.id !== 'free-text');
    expect(slotsAtOf(withoutFreeText, dropped, 2)).toBeUndefined();
  });
});

describe('which generations a rollback may open', () => {
  it('is a generation whose sentence has the shape the one in force has', () => {
    expect(rollbackSlotsOf(IN_FORCE, HISTORY, 2)?.find((slot) => slot.id === 'minimum')?.value).toBe('10');
  });

  it('is not one the draft could not express', () => {
    /* Generation 1 added the `range` kind, so generation 0's sentence has one
       slot fewer. A draft is the applied sentence with values laid over it: it
       can say *this slot reads differently* and cannot say *this slot is not in
       that set at all*, so a draft built over the slots in force would quietly
       keep `range` and apply a set that is not the generation it names. */
    expect(slotsAtOf(IN_FORCE, HISTORY, 0)).toBeDefined();
    expect(rollbackSlotsOf(IN_FORCE, HISTORY, 0)).toBeUndefined();
  });
});

describe('the change history as the table renders it', () => {
  const rows = generationsOf(HISTORY, 3, { label, moment: (at) => at.slice(0, 10) });

  it('is ADR-010 §2.6’s line, field by field', () => {
    expect(rows[0]).toMatchObject({
      generation: 3,
      who: 'M. Halvorsen',
      role: 'officer',
      when: '2026-12-27',
      moved: 'smallest group 10 → 25',
      receiptSpanId: '0f2a91c4',
      current: true,
    });
  });

  it('falls back to the subject hash a receipt actually carries', () => {
    // `appliedBy` is from the private store; a deployment that has lost it has the
    // published half and no name, and inventing one would be the worse answer.
    expect(rows[1]?.who).toBe('u'.repeat(12));
  });

  it('marks a generation with no actor as the anchor and gives it no role', () => {
    expect(rows[3]).toMatchObject({ generation: 0, anchored: true, moved: '' });
    expect(rows[3]?.role).toBeUndefined();
    expect(rows[3]?.previousHash).toBeUndefined();
  });

  it('names the role the record carries and not the one in force', () => {
    expect(rows[2]?.role).toBe('operator');
  });
});

describe('the readings a change made stale', () => {
  const rules = [
    { id: 'clinic-aggregates', text: 'Aggregate answers for groups of at least 10 people.' },
    { id: 'clinic-psi-run', text: 'Matching for groups of at least 10 people.' },
    { id: 'clinic-no-raw-records', text: 'Raw records never leave this perimeter.' },
    { id: 'clinic-hundred', text: 'A cohort of 100 is the largest this study reports.' },
  ];

  it('is every rule whose reading still names the value that moved', () => {
    expect(staleSummariesOf(rules, draftOf(applied, { minimum: '25' }))).toEqual([
      'clinic-aggregates',
      'clinic-psi-run',
    ]);
  });

  it('does not match a number that merely contains the old value', () => {
    /* `10` is inside `100`, and a summary about a hundred patients is not a
       summary about this change. */
    expect(staleSummariesOf(rules, draftOf(applied, { minimum: '25' }))).not.toContain('clinic-hundred');
  });

  it('names the rules that read a class the change dropped', () => {
    const dropped = staleSummariesOf(
      [{ id: 'clinic-aggregates', text: 'Answers about dx.c50 and age.band.' }],
      draftOf(applied, { classes: 'age.band' }),
    );
    expect(dropped).toEqual(['clinic-aggregates']);
  });

  it('is empty for a draft that moved nothing', () => {
    expect(staleSummariesOf(rules, draftOf(applied, {}))).toEqual([]);
  });

  it('says nothing about a reading a widening left true', () => {
    /* Adding a class leaves every class the sentence already named still true of
       every rule that names it. Expanding the whole previous list asked the
       officer to rewrite accurate sentences, which is six questions nobody
       asked. */
    const widened = staleSummariesOf(
      [{ id: 'clinic-aggregates', text: 'Answers about dx.c50 and age.band.' }],
      draftOf(applied, { classes: 'age.band, biomarker.x.presence, dx.c50, sex' }),
    );
    expect(widened).toEqual([]);
  });

  it('is pre-filled from the set in force and never authored here', () => {
    expect(summariesOf(rules)).toMatchObject({ 'clinic-aggregates': rules[0]?.text });
  });
});

describe('which file of the signed set the preview is a new version of', () => {
  it('is the boundary file the compiler writes', () => {
    expect(
      appliedCedarOf([
        { file: 'entities.json', text: '{}' },
        { file: 'boundary.cedar', text: 'permit (principal, action, resource);' },
      ]),
    ).toBe('permit (principal, action, resource);');
  });

  it('is the only file there is, where the officer named it something else', () => {
    expect(appliedCedarOf([{ file: 'clinic.cedar', text: 'forbid (principal, action, resource);' }])).toBe(
      'forbid (principal, action, resource);',
    );
  });
});
