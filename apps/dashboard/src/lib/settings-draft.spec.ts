import type { ConsoleDataSources, ConsoleSettings, Ledger, SettingsDocument } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import {
  agentSettingsOf,
  changedFields,
  datasetsOf,
  endpointBody,
  hasChanges,
  keySuccessionOf,
  numberOrText,
  organizationStateOf,
  samplingBody,
  sectionsFor,
} from './settings-draft';

/**
 * The settings screens' arithmetic, held by a test rather than by a reviewer.
 *
 * Every case below is one a screenshot would not have caught: a number sent as
 * `NaN`, a key dated from the wrong record, a dataset marked bound because the
 * screen remembered the one before it, a section a role may change that the node
 * never said they may.
 */

const SETTINGS: SettingsDocument = {
  version: '1',
  organization: 'clinic',
  generation: 3,
  organizationSettings: {
    displayName: 'Clinic',
    officers: [
      {
        subjectHash: 'sha256/9f2b7c10a4d6e835b1c70f94d62a8e539f2b7c10a4d6e835b1c70f94d62a8e53',
        displayName: 'M. Halvorsen',
      },
    ],
    export: { schedule: 'weekly', includePrivate: false },
  },
  model: {
    hostname: 'router.test',
    cloud: 'router-cloud',
    cloudBuild: 'router',
    basePath: '/v1',
    name: 'qwen/qwen3-coder-next',
  },
  sampling: { temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 2048 },
  dataSource: { datasetId: 'clinic-records' },
  approvals: { fourEyes: false },
};

const PAGE: ConsoleSettings = {
  version: '1',
  observedAt: '2026-12-31T10:00:00.000Z',
  generation: 3,
  editable: true,
  editableBy: {
    organization: 'officer',
    'model.endpoint': 'officer',
    'model.sampling': 'operator',
    'data.source': 'operator',
    'identity.provider': 'officer',
  },
  settings: SETTINGS,
  history: [],
};

describe('the agent settings, projected off the document in force', () => {
  it('is two halves of strings, because strings are what the fields hold', () => {
    expect(agentSettingsOf(SETTINGS)).toEqual({
      endpoint: {
        hostname: 'router.test',
        cloud: 'router-cloud',
        cloudBuild: 'router',
        basePath: '/v1',
        model: 'qwen/qwen3-coder-next',
      },
      sampling: { temperature: '0', topP: '1', seed: '1248', maxOutputTokens: '2048' },
    });
  });

  /**
   * A laboratory's pack declares no model dependency, and the absence is the
   * deployment rather than a gap: the node answers a change to either section with
   * 422 naming it, and a zeroed record on screen would be a value nobody set.
   */
  it('has neither half where the pack declares no model dependency', () => {
    const { model: _m, sampling: _s, ...withoutModel } = SETTINGS;
    expect(agentSettingsOf(withoutModel as SettingsDocument)).toEqual({});
  });

  it('keeps `0` as `0` and not as an absent field', () => {
    // `temperature: 0` is the determinism this product claims; a falsy check here
    // would have shipped a sampling card with an empty temperature on it.
    expect(agentSettingsOf(SETTINGS).sampling?.temperature).toBe('0');
  });
});

describe('what travels in an apply body', () => {
  it('spells the model the way the document does, not the way the screen does', () => {
    /* `settingsApplySchema` is `.strict()`: a body with `model` in it is a 400
       about JSON instead of a 422 about a value. */
    expect(endpointBody({ hostname: 'a.test', cloud: 'c', cloudBuild: 'b', basePath: '/v1', model: 'm' })).toEqual({
      hostname: 'a.test',
      cloud: 'c',
      cloudBuild: 'b',
      basePath: '/v1',
      name: 'm',
    });
  });

  it('trims what a person typed, because a trailing space is not a hostname', () => {
    expect(endpointBody({ hostname: ' a.test ', cloud: 'c', cloudBuild: 'b', basePath: '/v1', model: ' m ' })).toEqual({
      hostname: 'a.test',
      cloud: 'c',
      cloudBuild: 'b',
      basePath: '/v1',
      name: 'm',
    });
  });

  it('sends numbers as numbers where the text is one', () => {
    expect(samplingBody({ temperature: '0.7', topP: '1', seed: '-4', maxOutputTokens: '2048' })).toEqual({
      temperature: 0.7,
      topP: 1,
      seed: -4,
      maxOutputTokens: 2048,
    });
  });

  /**
   * The one thing this must never produce.
   *
   * `NaN` is `null` over JSON, and the node would then refuse a field nobody
   * typed into instead of the one somebody did. The text travels instead, and
   * `modelSamplingSettingsSchema` names the field in its own sentence — which is
   * the message an operator can act on.
   */
  it('sends the text itself where it is not a number, and never NaN', () => {
    const body = samplingBody({ temperature: 'warm', topP: '', seed: '  ', maxOutputTokens: '2048' });
    expect(body).toEqual({ temperature: 'warm', topP: '', seed: '  ', maxOutputTokens: 2048 });
    expect(Object.values(body).some((value) => typeof value === 'number' && Number.isNaN(value))).toBe(false);
  });

  it('reads a number the way a field does, including the edges', () => {
    expect(numberOrText('0')).toBe(0);
    expect(numberOrText(' 2 ')).toBe(2);
    expect(numberOrText('1e3')).toBe(1000);
    expect(numberOrText('')).toBe('');
    expect(numberOrText('Infinity')).toBe('Infinity');
    expect(numberOrText('0x10')).toBe(16);
  });
});

describe('the datasets, as the node listed them', () => {
  const sources: ConsoleDataSources = {
    version: '1',
    observedAt: '2026-12-31T10:00:00.000Z',
    available: true,
    bound: 'clinic-records',
    datasets: [
      {
        datasetId: 'clinic-records',
        declaredInBoundary: true,
        attributeClasses: ['age.band'],
        synthetic: true,
        noteCount: 120,
      },
      { datasetId: 'lab-a-assays', declaredInBoundary: false, attributeClasses: [], synthetic: false },
    ],
  };

  it('marks the bound one off the document and not off a memory of the last apply', () => {
    const [bound, other] = datasetsOf(sources);
    expect(bound?.bound).toBe(true);
    expect(other?.bound).toBeUndefined();
  });

  it('keeps `declaredInBoundary` per row, because it is a reason and not a filter', () => {
    expect(datasetsOf(sources)).toHaveLength(2);
    expect(datasetsOf(sources)[1]?.declaredInBoundary).toBe(false);
  });

  it('marks nothing bound where nothing is', () => {
    expect(datasetsOf({ ...sources, bound: null }).every((dataset) => dataset.bound === undefined)).toBe(true);
  });
});

describe('the organization, out of the document and the chain', () => {
  const rotation = (generation: number, at: string, previousKid: string) => ({
    record: {
      version: '1' as const,
      organization: 'clinic',
      name: 'key.rotated',
      generation,
      at,
      policyHash: 'sha256/'.padEnd(71, 'a'),
      policyVersion: '1',
      signerKid: 'kid-new',
      previousKid,
    },
    signature: 'x',
  });

  const ledger: Ledger = {
    version: '1',
    organization: 'clinic',
    observedAt: '2026-12-31T10:00:00.000Z',
    signingKid: 'kid-3',
    retiredSigningKids: ['kid-1', 'kid-2'],
    generation: 3,
    records: [
      rotation(2, '2026-12-10T09:00:00.000Z', 'kid-1'),
      rotation(3, '2026-12-20T09:00:00.000Z', 'kid-2'),
    ] as Ledger['records'],
  };

  it('dates each retired key by the rotation that retired it', () => {
    expect(keySuccessionOf(ledger)).toEqual({
      key: { kid: 'kid-3', since: '2026-12-20T09:00:00.000Z' },
      retiredKeys: [
        { kid: 'kid-1', retired: '2026-12-10T09:00:00.000Z' },
        { kid: 'kid-2', retired: '2026-12-20T09:00:00.000Z' },
      ],
    });
  });

  /**
   * The key at generation 0 has no `since`, and that is the honest answer:
   * nobody rotated into it, the pack anchored it, and a date there would be
   * dating a succession that never happened.
   */
  it('gives the anchored key no date at all', () => {
    expect(keySuccessionOf({ ...ledger, signingKid: 'kid-1', retiredSigningKids: [], records: [] })).toEqual({
      key: { kid: 'kid-1' },
      retiredKeys: [],
    });
  });

  it('is the newest rotation that put the key in force, whatever order the chain is read in', () => {
    const reversed = { ...ledger, records: [...ledger.records].reverse() };
    expect(keySuccessionOf(reversed).key?.since).toBe('2026-12-20T09:00:00.000Z');
  });

  it('has no key card at all where the chain could not be read', () => {
    expect(keySuccessionOf(null)).toEqual({ retiredKeys: [] });
  });

  it('carries the officers as the node serves them: a hash, and a name only where there is one', () => {
    const state = organizationStateOf(PAGE, ledger);
    expect(state.officers).toEqual([
      { subjectHash: SETTINGS.organizationSettings.officers[0]?.subjectHash, name: 'M. Halvorsen' },
    ]);
    expect(state.fourEyes).toBe(false);
    expect(state.export).toEqual({ schedule: 'weekly', includePrivate: false });
    expect(state.generation).toBe(3);
  });

  it('draws no provider card where the document names none', () => {
    expect(organizationStateOf(PAGE, ledger).provider).toBeUndefined();
  });

  it('draws no admin link unless one was given, because the node serves none', () => {
    const withProvider: ConsoleSettings = {
      ...PAGE,
      settings: {
        ...SETTINGS,
        identityProvider: {
          issuer: 'https://id.clinic.test/realms/clinic',
          clientId: 'cohort-console',
          displayName: 'Clinic identity',
          roleClaim: '/realm_access/roles',
          roles: { officer: 'officer', operator: 'operator', viewer: 'viewer' },
          audienceClaim: 'aud',
        },
      },
    };
    expect(organizationStateOf(withProvider, ledger).provider?.adminHref).toBeUndefined();
    expect(organizationStateOf(withProvider, ledger, '/admin').provider?.adminHref).toBe('/admin');
  });
});

describe('what counts as a change', () => {
  it('is only a field that differs from what is applied', () => {
    expect(changedFields({ a: '1', b: '2' }, { a: '1', b: '2' })).toEqual([]);
    expect(changedFields({ a: '1', b: '2' }, { a: '1', b: '3' })).toEqual(['b']);
    expect(hasChanges({ a: '1' }, { a: '1' })).toBe(false);
    expect(hasChanges({ a: '1' }, { a: '2' })).toBe(true);
  });
});

describe('which sections a role may change, for the sentence that says so', () => {
  it('ranks against the served record and nothing else', () => {
    expect(sectionsFor('operator', PAGE.editableBy).sort()).toEqual(['data.source', 'model.sampling']);
    expect(sectionsFor('viewer', PAGE.editableBy)).toEqual([]);
    expect(sectionsFor('officer', PAGE.editableBy)).toHaveLength(5);
  });

  it('forgets a section the node stopped describing', () => {
    const { 'data.source': _withdrawn, ...rest } = PAGE.editableBy;
    expect(sectionsFor('operator', rest)).toEqual(['model.sampling']);
  });
});
