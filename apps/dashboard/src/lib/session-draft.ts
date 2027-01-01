import type { ConsoleSessionTemplate, SessionParameters } from '@cohort-agent/schemas';

import type { SessionCriterion, SessionTemplate } from './operator';

/**
 * The node's session template projected onto the form, and back (SUP-1420).
 *
 * The counterpart of `lib/settings-draft.ts` and written for the same reason: the
 * screen holds fields and the node holds a document, and the mapping between them
 * is the part worth testing rather than reviewing. Four rules live here, and each
 * of them is a refusal the node would otherwise produce:
 *
 * 1. **Every option offered is one the signed set admits.** The catalogues are
 *    `GET /internal/console/sessions/template`'s, not this file's — the classes
 *    the entity set declares, the output kinds a permit policy names, the peers
 *    the pack approves, the criterion ids the vocabulary carries. What this adds
 *    is the *union* with what the brief asks for, marked: a brief naming a class
 *    the set stopped declaring is a row that says so, because an operator told to
 *    ask about it is owed *your boundary no longer declares this* rather than a
 *    row that quietly vanished.
 * 2. **`eq` for one member, `in` for several.** The node compares a criterion by
 *    its `op` (`matchesCriterion`): `eq` against a string, `in` against an array.
 *    A draft that sent `eq` with two members would be a criterion nothing can
 *    satisfy, so the operator is the one that follows from the choice.
 * 3. **A criterion the vocabulary does not close is asked as the brief states
 *    it.** A range or a bare bound has no members to offer, so it is shown and
 *    toggled and never rewritten.
 * 4. **The floor is not in here at all.** `minSampleSize` and `roundingWidth` are
 *    the brief's, and {@link parametersBody} cannot send them because
 *    `sessionParametersSchema` has no field for them.
 * 5. **A document with no brief in it is no form.** There is nothing to choose
 *    among the parts of, so there is no form — see {@link hasBrief} and
 *    {@link templateOf}.
 */

/**
 * Whether this node carries a question of its own (SUP-1454).
 *
 * The one fact the screen needs before a start is offered, and the rule
 * {@link templateOf} refuses to build a form against — named once here so the
 * console and the projection cannot come to disagree about what a brief-less
 * deployment is.
 */
export function hasBrief(document: ConsoleSessionTemplate): boolean {
  return document.parameters !== undefined;
}

/**
 * The form's fields, from the node's own catalogue and the brief's own question —
 * and `undefined` where the node serves no brief at all (SUP-1454).
 *
 * The question this form asks is the brief's, so a document with no `parameters`
 * in it has no question: the criteria rows are the brief's own, and a form drawn
 * without them is one {@link missingOf} answers `'criteria'` for ever, under a
 * fieldset offering nothing to choose. That is the state a laboratory's console
 * is in — a published vocabulary and no brief of its own — and it is not an empty
 * form but a different deployment, which the screen says instead of drawing a
 * *Start the session* nothing can enable.
 */
export function templateOf(document: ConsoleSessionTemplate): SessionTemplate | undefined {
  const asked = document.parameters;
  if (asked === undefined) return undefined;
  const declared = new Set(document.attributeClasses);
  const chosenClasses = new Set(asked.attributeClasses);
  const approved = new Map(document.peers.map((peer) => [peer.organization, peer.displayName]));
  const chosenPeers = new Set(asked.peerOrganizations);
  const domains = new Map(document.criteria.map((criterion) => [criterion.id, criterion.values]));

  /* The catalogue first and the brief's extras after it, each marked with whether
     the signed document behind it still names it. Sorting the union would reorder
     the node's own list, which is the order the officer's set is read in. */
  const classes = [
    ...document.attributeClasses.map((id) => ({ id, selected: chosenClasses.has(id), declared: true })),
    ...[...chosenClasses].filter((id) => !declared.has(id)).map((id) => ({ id, selected: false, declared: false })),
  ];
  const peers = [
    ...document.peers.map((peer) => ({
      name: peer.displayName,
      organization: peer.organization,
      selected: chosenPeers.has(peer.organization),
      approved: true,
    })),
    ...[...chosenPeers]
      .filter((organization) => !approved.has(organization))
      .map((organization) => ({ name: organization, organization, selected: false, approved: false })),
  ];

  /* The question is the brief's criteria, in the brief's order, because that is
     the question this study asks; the vocabulary decides which of them can be
     narrowed and into what. A criterion the brief does not name is not offered —
     the form chooses among the parts of one question rather than composing a new
     study. */
  const criteria = asked.criteria.map((criterion) => criterionOf(criterion, domains.get(criterion.id)));

  return {
    outputKind: asked.outputKind,
    outputKinds: document.outputKinds,
    classes,
    ...(document.minSampleSize === undefined ? {} : { minimum: document.minSampleSize }),
    ...(document.passportScope === undefined
      ? {}
      : { kMin: document.passportScope.kMin, kMax: document.passportScope.kMax }),
    peers,
    criteria,
  };
}

/**
 * One criterion of the brief, with the members the vocabulary closes its domain
 * with.
 *
 * `named` is whether the vocabulary carries the id at all — the fourth thing the
 * node checks, and the one a brief can fail on its own: a criterion the published
 * vocabulary dropped is a 422 whatever is selected under it, and the row says so
 * rather than offering a choice that cannot be made.
 */
function criterionOf(
  criterion: SessionParameters['criteria'][number],
  domain: readonly string[] | undefined,
): SessionCriterion {
  const { value } = criterion;
  const chosen = new Set(typeof value === 'string' ? [value] : Array.isArray(value) ? value : []);
  /* Members only where the vocabulary closes the domain **and** the brief states
     the value as one or more of them. A `between 35 and 44` over a criterion with
     a closed domain is still a range, and listing members under it would offer a
     narrowing that changes what the comparison is. */
  const members =
    domain === undefined || isRange(value)
      ? []
      : domain.map((member) => ({ value: member, selected: chosen.has(member) }));
  return {
    id: criterion.id,
    op: criterion.op,
    selected: true,
    named: domain !== undefined,
    values: members,
    value,
    ...(members.length === 0 ? { literal: literalOf(value) } : {}),
  };
}

/** How the brief states a value the form offers no members for. */
function literalOf(value: SessionParameters['criteria'][number]['value']): string {
  if (isRange(value)) return `${value.low}–${value.high}`;
  return Array.isArray(value) ? value.join(', ') : value;
}

function isRange(value: unknown): value is { low: number; high: number } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The parameters this draft asks for, in the shape the node signs.
 *
 * `undefined` where the draft asks for nothing the node would accept — no peer,
 * no class or no criterion — because each of those is a `min(1)` on
 * `sessionParametersSchema` and a body the node's own parser refuses answers 400
 * with a list of fields rather than 422 with a sentence. {@link missingOf} is what
 * the screen says instead, before the control is pressed.
 */
export function parametersBody(template: SessionTemplate): SessionParameters | undefined {
  if (missingOf(template) !== undefined) return undefined;
  return {
    peerOrganizations: template.peers.filter((peer) => peer.selected).map((peer) => peer.organization),
    attributeClasses: template.classes.filter((attribute) => attribute.selected).map((attribute) => attribute.id),
    outputKind: template.outputKind as SessionParameters['outputKind'],
    criteria: template.criteria.filter(asks).map(criterionBody),
  } satisfies SessionParameters;
}

/**
 * What this draft is still missing, by the field the node would name.
 *
 * Said on the screen rather than discovered from a refusal, which is the rule the
 * whole form is built on: every bound is on the label beside the control, and a
 * person does not learn their own organization's rule by being refused by it.
 */
export function missingOf(template: SessionTemplate): 'peers' | 'classes' | 'criteria' | undefined {
  if (!template.peers.some((peer) => peer.selected)) return 'peers';
  if (!template.classes.some((attribute) => attribute.selected)) return 'classes';
  if (!template.criteria.some(asks)) return 'criteria';
  return undefined;
}

/**
 * Whether this criterion asks anything.
 *
 * A criterion with a closed domain and no member chosen asks for nothing, and
 * sending it would be sending an empty `value` the schema refuses. It is dropped
 * rather than sent, and the form's own count is what tells the operator.
 */
function asks(criterion: SessionCriterion): boolean {
  if (!criterion.selected) return false;
  return criterion.values.length === 0 || criterion.values.some((member) => member.selected);
}

/**
 * One criterion as the node compares it: `eq` against a member, `in` against
 * several.
 *
 * The operator follows from how many members are chosen and is not the brief's
 * where the two disagree, because the node's own matcher reads them together
 * (`matchesCriterion`): `eq` with an array matches nothing and `in` with a string
 * matches nothing. A criterion with no members keeps the brief's operator and the
 * brief's value, which it never stopped being.
 */
function criterionBody(criterion: SessionCriterion): SessionParameters['criteria'][number] {
  const chosen = criterion.values.filter((member) => member.selected).map((member) => member.value);
  if (chosen.length === 0) {
    return { id: criterion.id, op: criterion.op, value: asValue(criterion.value) };
  }
  if (chosen.length === 1) return { id: criterion.id, op: 'eq', value: chosen[0] as string };
  return { id: criterion.id, op: 'in', value: chosen };
}

/** The brief's value as the body carries it — a copy, so nothing on screen is shared with it. */
function asValue(value: SessionCriterion['value']): SessionParameters['criteria'][number]['value'] {
  if (isRange(value)) return { low: value.low, high: value.high };
  return Array.isArray(value) ? [...value] : (value as string);
}

/* ------------------------------------------------------- one field at a time */

/** The draft with one output kind chosen. */
export function withOutputKind(template: SessionTemplate, outputKind: string): SessionTemplate {
  return { ...template, outputKind };
}

/** The draft with one attribute class added or dropped. A class the set does not declare cannot be. */
export function withClass(template: SessionTemplate, id: string, selected: boolean): SessionTemplate {
  return {
    ...template,
    classes: template.classes.map((attribute) =>
      attribute.id === id && attribute.declared ? { ...attribute, selected } : attribute,
    ),
  };
}

/** The draft with one peer added or dropped. A peer the pack does not approve cannot be. */
export function withPeer(template: SessionTemplate, organization: string, selected: boolean): SessionTemplate {
  return {
    ...template,
    peers: template.peers.map((peer) =>
      peer.organization === organization && peer.approved ? { ...peer, selected } : peer,
    ),
  };
}

/** The draft with one criterion asked or not. */
export function withCriterion(template: SessionTemplate, id: string, selected: boolean): SessionTemplate {
  return {
    ...template,
    criteria: template.criteria.map((criterion) => (criterion.id === id ? { ...criterion, selected } : criterion)),
  };
}

/** The draft with one member of one criterion's closed domain added or dropped. */
export function withCriterionValue(
  template: SessionTemplate,
  id: string,
  value: string,
  selected: boolean,
): SessionTemplate {
  return {
    ...template,
    criteria: template.criteria.map((criterion) =>
      criterion.id === id
        ? {
            ...criterion,
            values: criterion.values.map((member) => (member.value === value ? { ...member, selected } : member)),
          }
        : criterion,
    ),
  };
}
