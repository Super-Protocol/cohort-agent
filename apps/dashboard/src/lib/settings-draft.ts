/**
 * The settings screens' own arithmetic: the node's three documents projected onto
 * what the three screens draw, and the drafts projected back onto what a
 * `settings.apply` body carries (ADR-010 §5.2–5.5, SUP-1405).
 *
 * Here rather than inside the components for the reason `boundary-draft.ts` is:
 * each of these is a decision with a wrong answer, and the wrong answer is
 * invisible on a screenshot. Three of them are worth naming.
 *
 * ## Nothing is invented where the node served nothing
 *
 * `settingsDocumentSchema` makes `model`, `sampling` and `identityProvider`
 * optional, and each absence is a real deployment: a laboratory declares no model
 * dependency and a recording stand names no provider. The projections return
 * `undefined` there rather than a zeroed record, so the screen renders the
 * absence — which is the rule every other read on this surface follows.
 *
 * ## A number is a string until the node has seen it
 *
 * The sampling fields hold text, because that is what a field holds. What travels
 * is a number **where the text is one** and the text itself where it is not
 * ({@link numberOrText}): `temperature: "warm"` is then refused by
 * `modelSamplingSettingsSchema` naming the field, which is the message an
 * operator can act on, where a browser-side guard would have answered with one
 * this screen made up. The one thing it must not do is send `NaN` — that is
 * `null` over JSON, and the node would answer about a field nobody typed.
 *
 * ## The signing key comes out of the chain, because nothing else serves it
 *
 * `GET /internal/console/settings` carries no key: the succession is in the
 * ledger, where `signingKid` is the key in force, `retiredSigningKids` are the
 * ones it succeeded, and a `key.rotated` record's `at` is when each stopped being
 * used ({@link keySuccessionOf}). A console that put a date beside a retired key
 * from anywhere else would be dating a succession nobody recorded.
 */

import type {
  ConsoleDataSources,
  ConsoleSettings,
  Ledger,
  ModelEndpointSettings,
  OrganizationSettings,
  SettingsDocument,
} from '@cohort-agent/schemas';

import type {
  AgentSettings,
  Dataset,
  EditableBy,
  EndpointSettings,
  OrganizationState,
  Role,
  SamplingSettings,
} from '@/lib/operator';

/* ----------------------------------------------------------- agent settings */

/** The two halves of the agent settings, each absent where this pack has none. */
export function agentSettingsOf(settings: SettingsDocument): AgentSettings {
  return {
    ...(settings.model === undefined ? {} : { endpoint: endpointOf(settings.model) }),
    ...(settings.sampling === undefined ? {} : { sampling: samplingOf(settings.sampling) }),
  };
}

function endpointOf(model: SettingsDocument['model'] & object): EndpointSettings {
  return {
    hostname: model.hostname,
    cloud: model.cloud,
    cloudBuild: model.cloudBuild,
    basePath: model.basePath,
    model: model.name,
  };
}

function samplingOf(sampling: SettingsDocument['sampling'] & object): SamplingSettings {
  return {
    temperature: String(sampling.temperature),
    topP: String(sampling.topP),
    seed: String(sampling.seed),
    maxOutputTokens: String(sampling.maxOutputTokens),
  };
}

/**
 * The endpoint as `settingsApplySchema` carries it.
 *
 * The one rename on this surface: the document calls the model `name` and the
 * screen calls it `model`, because `name` beside `hostname` and `cloud` reads as
 * the endpoint's name. The body is the document's spelling, always — the schema
 * is `.strict()`, and a field the node does not know is a 400 about JSON instead
 * of a 422 about a value.
 */
export function endpointBody(endpoint: EndpointSettings): ModelEndpointSettings {
  return {
    hostname: endpoint.hostname.trim(),
    cloud: endpoint.cloud.trim(),
    cloudBuild: endpoint.cloudBuild.trim(),
    basePath: endpoint.basePath.trim(),
    name: endpoint.model.trim(),
  };
}

/**
 * The sampling numbers as the apply carries them: numbers where the text is one.
 *
 * Deliberately not typed as `ModelSamplingSettings`. A field somebody is still
 * typing into does not hold one, and the whole point of sending the text is that
 * the **node** says so, with the field, rather than this screen inventing the
 * sentence.
 */
export function samplingBody(sampling: SamplingSettings): Record<keyof SamplingSettings, number | string> {
  return {
    temperature: numberOrText(sampling.temperature),
    topP: numberOrText(sampling.topP),
    seed: numberOrText(sampling.seed),
    maxOutputTokens: numberOrText(sampling.maxOutputTokens),
  };
}

/**
 * The text as a number where it is one, and as itself where it is not.
 *
 * `NaN` is the value this must never produce: it is `null` over JSON, and the
 * node would then refuse a field nobody typed into instead of the one somebody
 * did. An empty field is text for the same reason.
 */
export function numberOrText(text: string): number | string {
  const trimmed = text.trim();
  if (trimmed === '') return text;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : text;
}

/* ------------------------------------------------------------- data sources */

/** The datasets the node listed, with the bound one marked. */
export function datasetsOf(sources: ConsoleDataSources): Dataset[] {
  return sources.datasets.map((dataset) => ({
    datasetId: dataset.datasetId,
    declaredInBoundary: dataset.declaredInBoundary,
    attributeClasses: [...dataset.attributeClasses],
    synthetic: dataset.synthetic,
    ...(dataset.noteCount === undefined ? {} : { noteCount: dataset.noteCount }),
    ...(dataset.identifierCount === undefined ? {} : { identifierCount: dataset.identifierCount }),
    ...(sources.bound === dataset.datasetId ? { bound: true } : {}),
  }));
}

/* ------------------------------------------------------------ organization */

/**
 * The organization screen, out of the settings document and the chain.
 *
 * `ledger` may be `null`, which is a read that failed and not an organization
 * with no key: the key card is then absent, like every other absent document on
 * this surface, rather than drawn with a blank in it.
 */
export function organizationStateOf(
  page: ConsoleSettings,
  ledger: Ledger | null,
  adminHref?: string,
): OrganizationState {
  const organization: OrganizationSettings = page.settings.organizationSettings;
  const provider = page.settings.identityProvider;
  const succession = keySuccessionOf(ledger);
  return {
    displayName: organization.displayName,
    ...(provider === undefined
      ? {}
      : {
          provider: {
            name: provider.displayName,
            issuer: provider.issuer,
            clientId: provider.clientId,
            roleClaim: provider.roleClaim,
            ...(provider.evidence === undefined ? {} : { evidenceDigest: provider.evidence.digest }),
            ...(adminHref === undefined ? {} : { adminHref }),
          },
        }),
    officers: organization.officers.map((officer) => ({
      subjectHash: officer.subjectHash,
      ...(officer.displayName === undefined ? {} : { name: officer.displayName }),
    })),
    fourEyes: page.settings.approvals.fourEyes,
    export: { schedule: organization.export.schedule, includePrivate: organization.export.includePrivate },
    ...(succession.key === undefined ? {} : { key: succession.key }),
    retiredKeys: succession.retiredKeys,
    generation: page.generation,
  };
}

/**
 * The signing key in force and the ones it succeeded, read off the chain.
 *
 * The dates are the `key.rotated` records' own: the record that **retired** a key
 * names it in `previousKid`, so its moment is when that key stopped being used
 * and, equally, when the key after it came into use. The key in force at
 * generation 0 has no such record and therefore no date — nobody rotated into it,
 * the pack anchored it — and `since` is absent rather than filled in with the
 * anchor's own moment, which would date a succession that never happened.
 */
export function keySuccessionOf(ledger: Ledger | null): Pick<OrganizationState, 'key' | 'retiredKeys'> {
  if (ledger === null) return { retiredKeys: [] };
  const rotations = ledger.records.map((signed) => signed.record).filter((record) => record.previousKid !== undefined);
  const retiredAt = new Map(rotations.map((record) => [record.previousKid as string, record.at]));
  /* The newest rotation is the one that put the key in force, whichever order the
     chain is read in: the generation is the chain's own counter. */
  const newest = rotations.reduce<(typeof rotations)[number] | undefined>(
    (latest, record) => (latest === undefined || record.generation > latest.generation ? record : latest),
    undefined,
  );
  return {
    key: { kid: ledger.signingKid, ...(newest === undefined ? {} : { since: newest.at }) },
    retiredKeys: ledger.retiredSigningKids.map((kid) => ({
      kid,
      ...(retiredAt.get(kid) === undefined ? {} : { retired: retiredAt.get(kid) as string }),
    })),
  };
}

/* ------------------------------------------------------------------ drafts */

/** A draft is a change only where it differs from what is applied. */
export function changedFields<T extends Record<string, string>>(applied: T, draft: T): (keyof T)[] {
  return (Object.keys(applied) as (keyof T)[]).filter((field) => applied[field] !== draft[field]);
}

/**
 * Whether anything in this draft moved.
 *
 * An apply that changes nothing is still a generation, a signature and a receipt,
 * so the control is not offered for one — the same rule `boundary-draft.ts`'s
 * `isChanged` applies to a slot set.
 */
export function hasChanges<T extends Record<string, string>>(applied: T, draft: T): boolean {
  return changedFields(applied, draft).length > 0;
}

/**
 * The sections of this document a role may change, in the appendix's own order.
 *
 * For the one sentence a screen owes a reader whose role changes nothing on it:
 * which sections are theirs at all. Reads `editableBy` and ranks against it, so a
 * section the node stopped describing disappears from the answer.
 */
export function sectionsFor(role: Role, editableBy: EditableBy): string[] {
  return Object.entries(editableBy)
    .filter(([, required]) => RANK[role] >= RANK[required as Role])
    .map(([section]) => section);
}

const RANK: Record<Role, number> = { viewer: 0, operator: 1, officer: 2 };
