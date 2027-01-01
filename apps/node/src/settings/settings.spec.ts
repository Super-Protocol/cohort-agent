import type { SettingsDocument } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { clinicConfig } from '../agent/__tests__/clinic-config.js';
import type { NodeConfig } from '../config/node-config.js';
import { packSettings } from '../testing/pack-settings.js';
import { type AppliedSettings, PACK_SETTINGS_ONLY, SettingsService } from './settings.service.js';

/**
 * Generation 0 of the settings, which **is** the pack (ADR-010 §5, §3.4).
 *
 * The one property worth holding at this level: every value is read out of the
 * signed trust section, and a value the pack does not carry is **absent** rather
 * than defaulted. The console draws a different screen for "this organization
 * reaches no model" than it would for "the endpoint is unset", and a default here
 * would collapse the two into the second — which is the one of the pair nobody
 * could act on.
 */
describe('the settings a pack alone produces', () => {
  const MODEL = {
    basePath: '/v1',
    name: 'qwen/qwen3-coder-next',
    sampling: { temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 2048 },
  } as const;

  const withEndpoint = (overrides: Partial<NodeConfig> = {}): NodeConfig =>
    clinicConfig({
      model: MODEL,
      trust: {
        modelEndpoint: { hostname: 'router.test', cloud: 'router-cloud', cloudBuild: 'router' },
      } as NodeConfig['trust'],
      ...overrides,
    });

  it('is generation 0, and takes the display name and the dataset from the signed pack', () => {
    const settings = packSettings(withEndpoint()).fromPack();

    expect(settings.generation).toBe(0);
    expect(settings.organizationSettings.displayName).toBe(clinicConfig().boundary.displayName);
    expect(settings.dataSource.datasetId).toBe(clinicConfig().boundary.datasetId);
  });

  /**
   * A subject hash is something a token produced and a pack is written before
   * anybody has signed in, so the officers list starts empty. The export schedule
   * starts off, because a schedule nobody asked for would surprise an
   * organization by writing archives.
   */
  it('starts with no officers listed and no export scheduled', () => {
    const settings = packSettings(withEndpoint()).fromPack();

    expect(settings.organizationSettings.officers).toEqual([]);
    expect(settings.organizationSettings.export).toEqual({ schedule: 'off', includePrivate: false });
  });

  it('carries the endpoint and the sampling numbers together, or neither', () => {
    expect(packSettings(withEndpoint()).fromPack().model).toEqual({
      hostname: 'router.test',
      cloud: 'router-cloud',
      cloudBuild: 'router',
      basePath: '/v1',
      name: 'qwen/qwen3-coder-next',
    });

    // A deployment with no model dependency: the laboratories, and a laboratory
    // whose settings named an endpoint would be a laboratory with one.
    const laboratory = packSettings(clinicConfig({ model: null })).fromPack();
    expect(laboratory.model).toBeUndefined();
    expect(laboratory.sampling).toBeUndefined();

    // A pack that declares a model and no endpoint for it. Also absent — there is
    // no endpoint to name — and `RouterModelClient` is what says which of the two
    // configurations this is, because only it knows the pack is asking for one.
    const withoutEndpoint = packSettings(clinicConfig({ model: MODEL })).fromPack();
    expect(withoutEndpoint.model).toBeUndefined();
  });

  it('reports four-eyes approval as off rather than leaving the section out', () => {
    expect(packSettings(withEndpoint()).fromPack().approvals).toEqual({ fourEyes: false });
  });

  it('names the identity provider the pack names, and none where it names none', () => {
    expect(packSettings(withEndpoint()).fromPack().identityProvider?.issuer).toBe(
      clinicConfig().identityProvider?.issuer,
    );
    expect(packSettings(withEndpoint({ identityProvider: null })).fromPack().identityProvider).toBeUndefined();
  });
});

/**
 * The applied document wins over the pack, and the pack is still what `fromPack`
 * answers — which is what makes a re-anchoring from a superseded pack possible at
 * all (§3.4): the two are different questions and this service answers both.
 */
describe('the settings in force', () => {
  const applied = (settings: SettingsDocument): AppliedSettings => ({ settings, adoptSettings: () => undefined });

  it('is the applied document where the chain carries one', () => {
    const pack = packSettings(clinicConfig()).fromPack();
    const moved: SettingsDocument = {
      ...pack,
      generation: 4,
      organizationSettings: { ...pack.organizationSettings, displayName: 'Clinic of the North' },
    };
    const service = new SettingsService(clinicConfig(), applied(moved));

    expect(service.inForce.generation).toBe(4);
    expect(service.organization.displayName).toBe('Clinic of the North');
    // And the pack is still the pack.
    expect(service.fromPack().organizationSettings.displayName).toBe('Clinic');
  });

  it('is the pack’s own where it carries none', () => {
    expect(packSettings(clinicConfig()).inForce.generation).toBe(0);
  });
});

/**
 * The enforcement point follows the settings across a restart (ADR-010 §1.3,
 * §6a.1, SUP-1422).
 *
 * `TokenValidator` is built from the **pack**: `AuthModule` is constructed before
 * there is any applied state to read, and `reconfigure` had only ever been called
 * from the apply itself. So a node that restarted after an officer moved the
 * organization to another realm came back verifying tokens against the old issuer
 * — applied on screen, unchanged in the lock, which is the one defect
 * `reconfigure`'s own docblock exists to prevent — and, since this issue, would
 * have come back attesting the old provider's pin too and writing the observation
 * onto every receipt.
 */
describe('the provider the validator is pointed at after a restart', () => {
  const applied = (settings: SettingsDocument): AppliedSettings => ({ settings, adoptSettings: () => undefined });
  const provider = {
    issuer: 'https://clinic-idp.conf-apps.superprotocol.dev/realms/clinic',
    clientId: 'cohort-agent',
    displayName: 'Clinic identity',
    roleClaim: '/realm_access/roles',
    roles: { officer: 'officer', operator: 'operator', viewer: 'viewer' },
    audienceClaim: 'aud',
  } as const;

  /** As much of the validator as this hand-over touches. */
  const recorder = () => {
    const seen: string[] = [];
    return { seen, validator: { reconfigure: (p: { issuer: string }) => seen.push(p.issuer) } };
  };

  it('is the one the applied document names, not the one the pack did', () => {
    const config = clinicConfig({ identityProvider: provider });
    const pack = packSettings(config).fromPack();
    const moved: SettingsDocument = {
      ...pack,
      generation: 7,
      identityProvider: { ...provider, issuer: 'https://clinic-idp-2.conf-apps.superprotocol.dev/realms/clinic' },
    };
    const { seen, validator } = recorder();

    new SettingsService(config, applied(moved), validator as never).onModuleInit();

    expect(seen).toEqual(['https://clinic-idp-2.conf-apps.superprotocol.dev/realms/clinic']);
  });

  /**
   * On a deployment that applied nothing the hand-over is the pack's own value,
   * which `reconfigure` compares and drops nothing for. Said here rather than
   * assumed, because the cost of getting it wrong is every node paying a
   * discovery round trip on its first console request after a restart.
   */
  it('hands over the pack’s own provider where nothing was applied', () => {
    const config = clinicConfig({ identityProvider: provider });
    const { seen, validator } = recorder();

    new SettingsService(config, PACK_SETTINGS_ONLY, validator as never).onModuleInit();

    expect(seen).toEqual([provider.issuer]);
  });

  it('hands over nothing at all on a deployment whose pack names no provider', () => {
    const { seen, validator } = recorder();

    new SettingsService(clinicConfig(), PACK_SETTINGS_ONLY, validator as never).onModuleInit();

    expect(seen).toEqual([]);
  });
});
