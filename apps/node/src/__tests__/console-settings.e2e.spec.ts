import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { IdentityDocument } from '@cohort-agent/peer-attestation';
import { FakePeer } from '@cohort-agent/peer-attestation/testing';
import { SPAN } from '@cohort-agent/receipts';
import type {
  ConsoleDataSources,
  ConsoleSettings,
  KeyRotated,
  Ledger,
  SettingsApplied,
  SettingsDocument,
  SignedSettings,
} from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CLINIC_DATASET } from '../agent/__tests__/local-records.js';
import { SettingsService } from '../settings/settings.service.js';
import { SealedState } from '../state/sealed-state.js';
import { Cohort, type FakeIdentityProvider, type Peer, startIdentityProvider } from '../testing/index.js';

/**
 * The settings an officer and an operator changed on the console, applied — end
 * to end (ADR-010 §5.2–5.5, SUP-1382).
 *
 * One real pair of containers with a real records server and a real identity
 * provider beside the Clinic, which is the one organization of the five that has
 * all four things a settings screen is about: a display name, a model
 * dependency, a dataset and a provider to authorize changes through. Every step
 * is the real one — the role split, the step-up on an officer section, the
 * compare-and-swap on the shared generation counter, the organization signing
 * key over `settings/<g>.json`, the AES-256-GCM envelopes on the state volume,
 * the receipt in the published ledger and the document archived into the session
 * bundle — and the only stand-in is the provider's login page.
 *
 * What the suite is for is the claim this part of stage 2 rests on: **the
 * settings in force are the ones the node signed on an authorized request, and
 * the agent runs under them.** Not a copy, not a cache — the document the next
 * model call reads its endpoint and its sampling numbers out of.
 */
describe('settings an officer and an operator applied', () => {
  let cohort: Cohort;
  let clinic: Peer;
  let idp: FakeIdentityProvider;
  let stateDirectory: string;
  let stateKey: string;
  /**
   * The Confidential Router, as a host that serves Deployment Evidence.
   *
   * Nothing calls it: the endpoint section is about which endpoint this
   * organization approves and whether a cloud with no pinned root is refused, and
   * both are decided before a byte leaves. What it is here for is a real root to
   * pin, so the pack holds one for `router-cloud` and the 422 below refuses
   * something that could otherwise have been applied.
   */
  let router: FakePeer;

  beforeAll(async () => {
    router = await FakePeer.create({ hostname: 'router.test' });
    idp = await startIdentityProvider({ displayName: 'Clinic identity' });
    stateDirectory = mkdtempSync(join(tmpdir(), 'cohort-state-clinic-'));
    stateKey = randomBytes(32).toString('base64');
    cohort = await Cohort.start(['clinic'], {
      datasets: { clinic: CLINIC_DATASET },
      identityProviders: { clinic: idp.pack },
      oidcClientSecrets: { clinic: 'the-dashboards-secret' },
      stateDirectories: { clinic: stateDirectory },
      stateKeys: { clinic: stateKey },
      modelEndpoints: routerEndpoint(router),
    });
    clinic = cohort.peer('clinic');
  }, 180_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
    await router?.close();
  });

  const officer = (claims: Record<string, unknown> = {}): Promise<string> =>
    idp.token({ roles: ['officer'], preferredUsername: 'c.officer', ...claims });
  const operator = (claims: Record<string, unknown> = {}): Promise<string> =>
    idp.token({ roles: ['operator'], preferredUsername: 'c.operator', ...claims });
  const viewer = (): Promise<string> => idp.token({ roles: ['viewer'] });

  const get = async (path: string, token: string): Promise<Response> =>
    await fetch(`${clinic.nodeOrigin}${path}`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });

  const post = async (path: string, body: unknown, token: string): Promise<Response> =>
    await fetch(`${clinic.nodeOrigin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });

  const settingsPage = async (): Promise<ConsoleSettings> =>
    (await (await get('/internal/console/settings', await viewer())).json()) as ConsoleSettings;

  const ledger = async (): Promise<Ledger> =>
    (await (await get('/internal/console/ledger', await viewer())).json()) as Ledger;

  describe('before anything is applied', () => {
    it('is the pack’s own values at generation 0, with nothing invented', async () => {
      const page = await settingsPage();

      expect(page.generation).toBe(0);
      expect(page.editable).toBe(true);
      expect(page.settings.generation).toBe(0);
      expect(page.settings.organizationSettings).toEqual({
        displayName: 'Clinic',
        // The pack names no subject hashes: a subject hash is something a token
        // produced, and a pack is written before anybody has signed in.
        officers: [],
        // Off, because a schedule nobody asked for is a schedule that would
        // surprise an organization by writing archives.
        export: { schedule: 'off', includePrivate: false },
      });
      expect(page.settings.model).toEqual({
        hostname: 'router.test',
        cloud: 'router-cloud',
        cloudBuild: 'router',
        basePath: '/v1',
        name: 'qwen/qwen3-coder-next',
      });
      expect(page.settings.sampling).toEqual({ temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 2048 });
      expect(page.settings.dataSource).toEqual({ datasetId: 'clinic-records' });
      expect(page.settings.identityProvider?.issuer).toBe(idp.issuer);
      expect(page.history).toEqual([]);
    });

    /**
     * Four-eyes approval is designed as a setting and not built in stage 2
     * (Q20). The honest shape of that is a field that says `false`, not a section
     * missing from the document: a console with no approvals row would leave a
     * reader to conclude that one officer is all this organization ever required.
     */
    it('reports four-eyes approval as off rather than leaving it out', async () => {
      expect((await settingsPage()).settings.approvals).toEqual({ fourEyes: false });
    });

    it('serves which role may change each section, so the screen does not keep its own table', async () => {
      expect((await settingsPage()).editableBy).toEqual({
        organization: 'officer',
        'model.endpoint': 'officer',
        'model.sampling': 'operator',
        'data.source': 'operator',
        'identity.provider': 'officer',
      });
    });

    it('nothing is sealed for generation 0: the pack is the anchor and is re-read at every start', () => {
      // The settings in force are derived, and the service says so by producing
      // the same document from the pack alone.
      expect(clinic.node.get(SettingsService).fromPack().generation).toBe(0);
    });
  });

  describe('the role each section needs', () => {
    it('refuses an operator the three sections an officer changes, naming the role', async () => {
      for (const section of ['organization', 'model.endpoint', 'identity.provider'] as const) {
        const response = await post(
          '/internal/console/settings/apply',
          { section, value: valueFor(section, await settingsPage()), baseGeneration: 0, reason: 'r' },
          await operator(),
        );

        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ reason: 'role', requiredRole: 'officer', role: 'operator' });
      }
    });

    it('refuses a viewer the route itself, before the body is read', async () => {
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'model.sampling',
          value: { temperature: 0, topP: 1, seed: 1, maxOutputTokens: 8 },
          baseGeneration: 0,
          reason: 'r',
        },
        await viewer(),
      );

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ requiredRole: 'operator' });
    });

    /**
     * An officer section needs an `auth_time` inside ten minutes, which a silent
     * refresh does not move (§1.2). It cannot be on the route: which role the
     * route needs depends on the body, so the step-up is checked where the
     * section is known — and the answer is the same shape the guard produces, so
     * a caller cannot tell which half of the node refused.
     */
    it('refuses an officer section behind a stale authentication', async () => {
      const page = await settingsPage();
      const response = await post(
        '/internal/console/settings/apply',
        { section: 'organization', value: page.settings.organizationSettings, baseGeneration: 0, reason: 'r' },
        await officer({ authenticatedMinutesAgo: 30 }),
      );

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ reason: 'stale-auth', requiredRole: 'officer' });
    });

    it('does not need a step-up for an operator section: sampling is not a trust decision', async () => {
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'model.sampling',
          value: { temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 1024 },
          baseGeneration: 0,
          reason: 'the recording needs shorter completions',
        },
        await operator({ authenticatedMinutesAgo: 120 }),
      );

      expect(response.status).toBe(200);
    });
  });

  describe('the operator’s sampling change, which the agent then runs under', () => {
    let applied: SettingsApplied;

    beforeAll(async () => {
      const page = await settingsPage();
      applied = (await (
        await post(
          '/internal/console/settings/apply',
          {
            section: 'model.sampling',
            value: { temperature: 0.2, topP: 0.9, seed: 7, maxOutputTokens: 512 },
            baseGeneration: page.generation,
            reason: 'widen the sampling for the walkthrough',
          },
          await operator(),
        )
      ).json()) as SettingsApplied;
    }, 60_000);

    it('answers with the generation it took and the one it followed', () => {
      expect(applied.section).toBe('model.sampling');
      expect(applied.generation).toBe(applied.previousGeneration + 1);
      expect(applied.receiptSpanId).toMatch(/^[0-9a-f]{16}$/);
    });

    it('is what the next completion is sampled with, read off the service and not off the pack', () => {
      expect(clinic.node.get(SettingsService).sampling).toEqual({
        temperature: 0.2,
        topP: 0.9,
        seed: 7,
        maxOutputTokens: 512,
      });
      // The pack still says what it always said, which is the point: generation 0
      // is the anchor and a change is a generation on top of it, never an edit.
      expect(clinic.node.get(SettingsService).fromPack().sampling?.seed).toBe(1248);
    });

    it('moves the one generation counter the whole organization shares', async () => {
      expect((await settingsPage()).generation).toBe(applied.generation);
    });

    /**
     * The boundary did not move, and the chain says so: a settings generation
     * records the meaning hash already in force as both its own and its
     * predecessor's, which is what keeps `verify` step 5a walking a contiguous
     * chain over an organization that configures more than its Cedar.
     */
    it('links into the chain without claiming the boundary moved', async () => {
      const records = (await ledger()).records;
      const record = records.find((entry) => entry.record.generation === applied.generation)?.record;

      expect(record?.name).toBe(SPAN.settingsApplied);
      expect(record?.settingsSection).toBe('model.sampling');
      expect(record?.policyHash).toBe(record?.previousHash);
      expect(record?.receiptSpanId).toBe(applied.receiptSpanId);
    });

    it('publishes a receipt that names the section, the role and no name at all', async () => {
      const { records } = await ledger();
      const record = records.find((entry) => entry.record.generation === applied.generation)?.record;

      expect(record?.actor?.role).toBe('operator');
      expect(record?.actor?.subjectHash).toMatch(/^sha256\//);
      expect(record?.reasonHash).toMatch(/^sha256\//);
      // The reason is the officer's own words and is published as a hash only.
      expect(JSON.stringify(records)).not.toContain('widen the sampling');
      expect(JSON.stringify(records)).not.toContain('c.operator');
    });

    it('archives the document into the session bundle, which is what the determinism claim is about', () => {
      const archived = JSON.parse(
        readFileSync(join(clinic.bundle.bundleDir, 'settings', 'clinic.json'), 'utf8'),
      ) as SettingsDocument;

      expect(archived.sampling).toEqual({ temperature: 0.2, topP: 0.9, seed: 7, maxOutputTokens: 512 });
      expect(archived.generation).toBe(applied.generation);
      // A settings document carries no credential and never has: the Router key
      // is in the pack's unsigned `credentials` sibling (SUP-1296).
      expect(JSON.stringify(archived)).not.toContain('test-key');
      expect(JSON.stringify(archived)).not.toContain('the-dashboards-secret');
    });
  });

  describe('the compare-and-swap, which one counter makes shared', () => {
    it('refuses a screen drawn against a generation that has moved, with the one in force', async () => {
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'model.sampling',
          value: { temperature: 1, topP: 1, seed: 1, maxOutputTokens: 16 },
          baseGeneration: 0,
          reason: 'from a stale screen',
        },
        await operator(),
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        status: 'stale-generation',
        currentGeneration: (await settingsPage()).generation,
      });
    });
  });

  describe('the datasets an operator may bind', () => {
    it('lists what the records server serves, joined to what the signed set declares', async () => {
      const sources = (await (
        await get('/internal/console/data-sources', await operator())
      ).json()) as ConsoleDataSources;

      expect(sources.available).toBe(true);
      expect(sources.bound).toBe('clinic-records');
      expect(sources.datasets).toContainEqual({
        datasetId: 'clinic-records',
        declaredInBoundary: true,
        // The classes of the signed `Cohort::Dataset`, which is what Cedar decides on.
        attributeClasses: ['age.band', 'biomarker.x.presence', 'dx.c50'],
        synthetic: true,
        noteCount: 120,
      });
    });

    it('is an operator’s read and not a viewer’s', async () => {
      expect((await get('/internal/console/data-sources', await viewer())).status).toBe(403);
    });

    /**
     * The attribute classes and the `synthetic` flag are attributes of the signed
     * `Cohort::Dataset` entity, so a dataset the set does not declare cannot be
     * bound: widening the set is a boundary change, which is an officer's. The
     * refusal names the field, because a console is a surface a person drives.
     */
    it('refuses a dataset the signed entity set does not declare, naming the field', async () => {
      const page = await settingsPage();
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'data.source',
          value: { datasetId: 'lab-a-assays' },
          baseGeneration: page.generation,
          reason: 'bind the laboratory’s set',
        },
        await operator(),
      );

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ status: 'uncheckable', field: 'datasetId' });
    });

    it('binds a dataset the set does declare, and says so on the next read', async () => {
      const page = await settingsPage();
      const applied = await post(
        '/internal/console/settings/apply',
        {
          section: 'data.source',
          value: { datasetId: 'clinic-records' },
          baseGeneration: page.generation,
          reason: 'confirm the bound dataset',
        },
        await operator(),
      );

      expect(applied.status).toBe(200);
      expect((await settingsPage()).settings.dataSource).toEqual({ datasetId: 'clinic-records' });
    });
  });

  describe('the officer’s endpoint change, which stays a trust decision', () => {
    it('refuses an endpoint on a cloud this organization pins no root for', async () => {
      const page = await settingsPage();
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'model.endpoint',
          value: { ...nonNull(page.settings.model), hostname: 'elsewhere.test', cloud: 'some-other-cloud' },
          baseGeneration: page.generation,
          reason: 'move the Router',
        },
        await officer(),
      );

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ status: 'uncheckable', field: 'model.cloud' });
    });

    it('applies a model name change on the cloud whose root is pinned', async () => {
      const page = await settingsPage();
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'model.endpoint',
          value: { ...nonNull(page.settings.model), name: 'qwen/qwen3-coder-next-2' },
          baseGeneration: page.generation,
          reason: 'the Router published a newer model',
        },
        await officer(),
      );

      expect(response.status).toBe(200);
      expect(clinic.node.get(SettingsService).model?.name).toBe('qwen/qwen3-coder-next-2');
    });
  });

  describe('rotating the organization signing key', () => {
    let rotated: KeyRotated;
    let beforeRotation: string;

    beforeAll(async () => {
      beforeRotation = clinic.node.get(SettingsService).inForce.generation.toString();
      rotated = (await (
        await post('/internal/console/keys/rotate', { reason: 'the quarterly rotation' }, await officer())
      ).json()) as KeyRotated;
    }, 60_000);

    it('retires the old key for a new one and takes a generation of its own', () => {
      expect(rotated.kid).not.toBe(rotated.previousKid);
      expect(rotated.generation).toBe(Number(beforeRotation) + 1);
    });

    it('publishes both halves in identity.json, so a document the old key signed still verifies', async () => {
      const document = (await (await fetch(`${clinic.nodeOrigin}/internal/identity`)).json()) as IdentityDocument;

      expect(document.keys.signing?.kid).toBe(rotated.kid);
      expect(document.keys.retiredSigning?.map((key) => key.kid)).toContain(rotated.previousKid);
      // The private half is in the sealed state and in this process, and in no
      // document: `d` is what a JWK carries a private key in.
      expect(JSON.stringify(document.keys)).not.toContain('"d"');
    });

    /**
     * The succession has two signatures: the new key proves possession and the
     * old key proves that whoever held it authorized being succeeded. A rotation
     * signed only by the key that appeared is a rotation an attacker who reached
     * the state volume could have written (§5.5).
     */
    it('records the succession counter-signed by the key it retires', async () => {
      const signed = (await ledger()).records.find((entry) => entry.record.generation === rotated.generation);

      expect(signed?.record.name).toBe(SPAN.keyRotated);
      expect(signed?.record.previousKid).toBe(rotated.previousKid);
      expect(signed?.previousSignature).toBeTypeOf('string');
      expect(kidOf(signed?.previousSignature)).toBe(rotated.previousKid);
      expect(kidOf(signed?.signature)).toBe(rotated.kid);
    });

    it('signs the next change with the new key and nothing with the old one', async () => {
      const page = await settingsPage();
      await post(
        '/internal/console/settings/apply',
        {
          section: 'model.sampling',
          value: { temperature: 0.3, topP: 0.9, seed: 7, maxOutputTokens: 512 },
          baseGeneration: page.generation,
          reason: 'after the rotation',
        },
        await operator(),
      );

      const records = (await ledger()).records;
      expect(kidOf(records.at(-1)?.signature)).toBe(rotated.kid);
    });
  });

  /**
   * A restart is what the sealed state is for: the generations are read back off
   * the claim, every signature is re-checked, and the settings in force come back
   * as the document they were — including across the rotation, whose retired key
   * is what the earlier generations' records are verified against.
   */
  describe('a restart of the same deployment, on the same claim', () => {
    let restarted: Cohort;
    let before: ConsoleSettings;

    beforeAll(async () => {
      before = await settingsPage();
      await cohort.stop();
      restarted = await Cohort.start(['clinic'], {
        datasets: { clinic: CLINIC_DATASET },
        identityProviders: { clinic: idp.pack },
        oidcClientSecrets: { clinic: 'the-dashboards-secret' },
        stateDirectories: { clinic: stateDirectory },
        stateKeys: { clinic: stateKey },
        modelEndpoints: routerEndpoint(router),
      });
      clinic = restarted.peer('clinic');
      cohort = restarted;
    }, 180_000);

    it('comes back at the generation it left, with the settings it had', async () => {
      const after = await settingsPage();

      expect(after.generation).toBe(before.generation);
      expect(after.settings).toEqual(before.settings);
    });

    it('keeps the history of what was changed, section by section', async () => {
      const page = await settingsPage();

      expect(page.history.map((entry) => entry.section)).toEqual(before.history.map((entry) => entry.section));
      expect(page.history[0]?.generation).toBe(before.history[0]?.generation);
    });

    it('still holds the retired key, so the records it signed verify years later', async () => {
      const document = (await (await fetch(`${clinic.nodeOrigin}/internal/identity`)).json()) as IdentityDocument;
      expect(document.keys.retiredSigning?.length).toBeGreaterThan(0);
    });
  });

  /**
   * The envelope proves only that whoever wrote it held the state key, which a
   * host operator who can read the pack Secret would too. What makes a settings
   * document this node's is the organization signing key over its canonical form
   * — so a document that opens and does not verify is a refusal to start, the
   * same no-degraded-mode rule as a broken chain (ADR-010 §3.2).
   *
   * The attacker here is given the state key on purpose. A tamper that cannot
   * even open the envelope is the sealed state's own case; this is the one the
   * signature is for, and a node that started on a model endpoint nobody signed
   * would be a node whose officer's authority stopped at the volume boundary.
   */
  describe('a settings document somebody with the state key rewrote', () => {
    beforeAll(async () => {
      await cohort.stop();
      const sealed = new SealedState(stateDirectory, stateKey);
      const generation = Number(
        (await sealed.list('v1/settings'))
          .map((name) => name.replace(/\.json$/, ''))
          .sort((a, b) => Number(b) - Number(a))[0],
      );
      const document = (await sealed.get<SignedSettings>(
        `v1/settings/${generation}.json`,
        generation,
      )) as SignedSettings;
      const rewritten = { ...document.settings, dataSource: { datasetId: null } };
      await sealed.put(`v1/settings/${generation}.json`, generation, {
        ...document,
        settings: rewritten,
      } satisfies SignedSettings);
      // Both slots, consistently. Rewriting only one is caught by the cross-check
      // between the chain's copy and the signed document; rewriting both leaves
      // the **signature** as the only thing that can refuse it, which is the check
      // this case is about.
      const applied = (await sealed.get<{ settings?: unknown }>(`v1/applied/${generation}.json`, generation)) as Record<
        string,
        unknown
      >;
      await sealed.put(`v1/applied/${generation}.json`, generation, { ...applied, settings: rewritten });
    }, 60_000);

    it('refuses to start, naming the document rather than the bytes', async () => {
      await expect(
        Cohort.start(['clinic'], {
          datasets: { clinic: CLINIC_DATASET },
          identityProviders: { clinic: idp.pack },
          oidcClientSecrets: { clinic: 'the-dashboards-secret' },
          stateDirectories: { clinic: stateDirectory },
          stateKeys: { clinic: stateKey },
          modelEndpoints: routerEndpoint(router),
        }),
      ).rejects.toThrow(/the settings document of generation \d+ does not verify/);
      // Nothing to stop: the suite's `afterAll` would otherwise stop a cohort
      // this case never managed to start.
      cohort = undefined as unknown as Cohort;
    }, 180_000);
  });
});

/** A value for a section that changes nothing, for the role cases. */
function valueFor(section: 'organization' | 'model.endpoint' | 'identity.provider', page: ConsoleSettings): unknown {
  if (section === 'organization') return page.settings.organizationSettings;
  if (section === 'model.endpoint') return nonNull(page.settings.model);
  return nonNull(page.settings.identityProvider);
}

function nonNull<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('the settings document carries no such section');
  return value;
}

/** The `kid` a detached compact JWS was made with. */
function kidOf(jws: string | undefined): string | undefined {
  if (jws === undefined) return undefined;
  return (JSON.parse(Buffer.from(jws.split('.')[0] ?? '', 'base64url').toString('utf8')) as { kid?: string }).kid;
}

/** The Router as the Clinic's pack declares it, with its cloud's root pinned. */
function routerEndpoint(endpoint: FakePeer) {
  return {
    clinic: {
      trust: {
        hostname: 'router.test',
        cloud: 'router-cloud',
        cloudBuild: 'router',
        rootPem: endpoint.rootPem,
        evidenceDigest: endpoint.evidenceDigestHex,
      },
      model: {
        basePath: '/v1',
        name: 'qwen/qwen3-coder-next',
        sampling: { temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 2048 },
      },
      apiKey: 'test-key',
    },
  };
}
