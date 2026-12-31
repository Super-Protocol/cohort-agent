import { describe, expect, it } from 'vitest';

import {
  appliedRecordSchema,
  consoleSettingsSchema,
  SETTINGS_SECTIONS,
  settingsApplySchema,
  settingsDocumentSchema,
  signedRecordSchema,
} from '../console.js';

/**
 * The settings documents as a contract (ADR-010 §5.2–5.5, SUP-1382).
 *
 * What these hold is the part a reader of the ledger and a writer of the console
 * both depend on and neither can check at run time: that a section carries its
 * own section's body, that a value which is absent is absent rather than
 * defaulted, and that a succession carries two signatures.
 */
const HASH = `sha256/${'A'.repeat(43)}`;

const SETTINGS = {
  version: '1',
  organization: 'clinic',
  generation: 3,
  organizationSettings: {
    displayName: 'Clinic',
    officers: [{ subjectHash: HASH, displayName: 'C. Officer' }],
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
} as const;

describe('the settings document', () => {
  it('accepts a deployment with a model dependency and one without', () => {
    expect(settingsDocumentSchema.parse(SETTINGS).model?.name).toBe('qwen/qwen3-coder-next');

    const { model, sampling, ...laboratory } = SETTINGS;
    void model;
    void sampling;
    const parsed = settingsDocumentSchema.parse(laboratory);
    // Absent, not an endpoint with empty fields: the laboratories reach no model
    // and must not be given one, and the console draws a different screen for
    // "this organization reaches no model" than for "the endpoint is unset".
    expect(parsed.model).toBeUndefined();
    expect(parsed.sampling).toBeUndefined();
  });

  it('refuses a dataset that is not a boundary token, because it becomes an entity id', () => {
    expect(settingsDocumentSchema.safeParse({ ...SETTINGS, dataSource: { datasetId: '../escaped' } }).success).toBe(
      false,
    );
  });

  it('takes `null` for a deployment that exchanges over no dataset', () => {
    expect(settingsDocumentSchema.parse({ ...SETTINGS, dataSource: { datasetId: null } }).dataSource.datasetId).toBe(
      null,
    );
  });

  /**
   * Four-eyes approval is deferred past stage 2 (Q20). A document that could
   * carry `true` would be a document claiming a rule the node does not enforce.
   */
  it('refuses four-eyes approval set to true', () => {
    expect(settingsDocumentSchema.safeParse({ ...SETTINGS, approvals: { fourEyes: true } }).success).toBe(false);
  });

  it('refuses a credential smuggled in beside a section', () => {
    expect(settingsDocumentSchema.safeParse({ ...SETTINGS, modelApiKey: 'k' }).success).toBe(false);
  });
});

describe('a settings change', () => {
  const base = { baseGeneration: 3, reason: 'because' };

  it('parses each section’s body with that section’s own schema', () => {
    expect(
      settingsApplySchema.safeParse({ ...base, section: 'model.sampling', value: SETTINGS.sampling }).success,
    ).toBe(true);
    // A sampling body under the endpoint section is not an endpoint, and a union
    // keyed on the section is what makes that a parse error rather than a
    // document signed with the wrong shape in it.
    expect(
      settingsApplySchema.safeParse({ ...base, section: 'model.endpoint', value: SETTINGS.sampling }).success,
    ).toBe(false);
  });

  it('names a section the receipt vocabulary spells the same way', () => {
    expect([...SETTINGS_SECTIONS]).toEqual([
      'organization',
      'model.endpoint',
      'model.sampling',
      'data.source',
      'identity.provider',
    ]);
  });

  it('requires a reason, which is published as a hash and never as text', () => {
    expect(
      settingsApplySchema.safeParse({ section: 'data.source', value: { datasetId: null }, baseGeneration: 0 }).success,
    ).toBe(false);
  });

  it('has no section for the approvals or for a role', () => {
    for (const section of ['approvals', 'roles', 'officers']) {
      expect(settingsApplySchema.safeParse({ ...base, section, value: {} }).success).toBe(false);
    }
  });
});

describe('the chain record of a change that moved no boundary', () => {
  const record = {
    version: '1',
    organization: 'clinic',
    name: 'settings.applied',
    generation: 4,
    at: '2026-12-31T11:00:00.000Z',
    policyHash: HASH,
    previousHash: HASH,
    policyVersion: '1.0.0',
    signerKid: 'zF7Qd1aKk3',
    settingsSection: 'model.sampling',
    actor: {
      subjectHash: HASH,
      role: 'operator',
      tokenHash: HASH,
      issuer: 'https://identity.test/realms/cohort',
    },
  } as const;

  it('carries the section, so a reader of the chain can tell one change from another', () => {
    expect(appliedRecordSchema.parse(record).settingsSection).toBe('model.sampling');
  });

  /**
   * The succession's second signature is the retiring key's. A `key.rotated`
   * record with one signature is a succession nobody authorized, which is exactly
   * what a host operator who reached the state volume would write.
   */
  it('carries both signatures on a rotation, and the key that was retired', () => {
    const rotation = {
      ...record,
      name: 'key.rotated',
      settingsSection: undefined,
      previousKid: 'oD7gFJvYXC',
    };
    const signed = signedRecordSchema.parse({
      record: appliedRecordSchema.parse(rotation),
      signature: 'eyJ.a.b',
      previousSignature: 'eyJ.c.d',
    });

    expect(signed.record.previousKid).toBe('oD7gFJvYXC');
    expect(signed.previousSignature).toBe('eyJ.c.d');
  });
});

describe('the console settings page', () => {
  it('serves which role may change each section, so the screen keeps no table', () => {
    const page = consoleSettingsSchema.parse({
      version: '1',
      observedAt: '2026-12-31T11:00:00.000Z',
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
    });

    expect(Object.keys(page.editableBy).sort()).toEqual([...SETTINGS_SECTIONS].sort());
  });
});
