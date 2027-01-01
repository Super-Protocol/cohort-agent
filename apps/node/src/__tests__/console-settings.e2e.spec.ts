import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { IdentityDocument } from '@cohort-agent/peer-attestation';
import { FakePeer } from '@cohort-agent/peer-attestation/testing';
import { SPAN } from '@cohort-agent/receipts';
import type {
  ConsoleBoundary,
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
import { SigningKeyService } from '../state/signing-key.service.js';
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

    /**
     * The other half of what verifying this endpoint needs. A hostname with no
     * approved digest for its cloud build is one `PeerVerifier` would refuse at
     * `attestation.digest`, so an officer is owed that at apply time with the
     * field rather than as a model outage at the next `agent.model.call`.
     */
    it('refuses a hostname this organization approves no digest for', async () => {
      const page = await settingsPage();
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'model.endpoint',
          value: { ...nonNull(page.settings.model), hostname: 'router-two.test' },
          baseGeneration: page.generation,
          reason: 'move the Router to its sibling',
        },
        await officer(),
      );

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ status: 'uncheckable', field: 'model.hostname' });
    });

    /**
     * The same refusal, attributed to the half of the pair that moved (SUP-1427).
     *
     * The approved digests are looked up by hostname and cloud build together, so
     * the one refusal answers two different drafts. An officer who moved the build
     * and is pointed at `model.hostname` goes and reads a field that is already
     * right, and the message — which names the build — has already told them
     * otherwise.
     */
    it('names the cloud build when the cloud build is what the draft moved', async () => {
      const page = await settingsPage();
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'model.endpoint',
          value: { ...nonNull(page.settings.model), cloudBuild: 'router-qa' },
          baseGeneration: page.generation,
          reason: 'move the Router to its QA build',
        },
        await officer(),
      );

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ status: 'uncheckable', field: 'model.cloudBuild' });
    });

    /** Both halves moved is not a field, and the hostname is the one named. */
    it('names the hostname when both halves of the pair moved', async () => {
      const page = await settingsPage();
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'model.endpoint',
          value: { ...nonNull(page.settings.model), hostname: 'router-two.test', cloudBuild: 'router-qa' },
          baseGeneration: page.generation,
          reason: 'move the Router to its sibling’s QA build',
        },
        await officer(),
      );

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ status: 'uncheckable', field: 'model.hostname' });
    });
  });

  /**
   * The identity provider is the one setting whose apply can take the console
   * away from the organization that applied it: the validator drops its key set,
   * the sign-in page is drawn from the new issuer, and an officer who applied a
   * typo has locked every role out with a pack re-anchor as the only way back
   * (§3.4). So the discovery document is read and held to the two things the node
   * checks against it before anything is signed.
   */
  describe('the officer’s identity-provider change', () => {
    let second: FakeIdentityProvider;

    beforeAll(async () => {
      second = await startIdentityProvider({ displayName: 'Clinic identity, restored' });
    }, 60_000);

    afterAll(async () => {
      await second?.close();
    });

    it('refuses an issuer nothing answers at, naming the field', async () => {
      const page = await settingsPage();
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'identity.provider',
          value: { ...nonNull(page.settings.identityProvider), issuer: 'https://127.0.0.1:1/realms/nowhere' },
          baseGeneration: page.generation,
          reason: 'point at a realm that is not there',
        },
        await officer(),
      );

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ status: 'uncheckable', field: 'identityProvider.issuer' });
      // Nothing applied, so the door this organization signs in through is the one
      // it signed in through a moment ago.
      expect((await settingsPage()).settings.identityProvider?.issuer).toBe(idp.issuer);
    });

    /**
     * `iss` is compared by equality and never by prefix (§1.2), so a provider that
     * disagrees with the pack about who it is has nothing more to say — and this
     * is where that is cheap to find out, rather than on every token afterwards.
     */
    it('refuses an issuer whose own discovery document names another', async () => {
      const page = await settingsPage();
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'identity.provider',
          // The second provider's host with the first one's path: discovery
          // answers, and it names itself rather than what is being applied.
          value: { ...nonNull(page.settings.identityProvider), issuer: `${second.issuer}/..` },
          baseGeneration: page.generation,
          reason: 'a typo in the realm path',
        },
        await officer(),
      );

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ field: 'identityProvider.issuer' });
    });

    it('applies a provider that answers, and the node then verifies against it', async () => {
      const applied = await post(
        '/internal/console/settings/apply',
        {
          section: 'identity.provider',
          value: second.pack,
          baseGeneration: (await settingsPage()).generation,
          reason: 'the realm was restored under a new hostname',
        },
        await officer(),
      );
      expect(applied.status).toBe(200);

      // The sign-in page is drawn from this, so it has to be the new one: a node
      // serving the old issuer would send everybody to a door it no longer accepts
      // a token from (§1.3). Served without a token, which is how a sign-in page
      // can be drawn before anybody is signed in.
      const provider = (await (await fetch(`${clinic.nodeOrigin}/internal/console/identity-provider`)).json()) as {
        issuer: string;
      };
      expect(provider.issuer).toBe(second.issuer);

      // And the enforcement point followed: a token from the provider that was in
      // force a moment ago is a token from an issuer this node does not accept.
      const stale = await fetch(`${clinic.nodeOrigin}/internal/console/settings`, {
        headers: { authorization: `Bearer ${await viewer()}` },
      });
      expect(stale.status).toBe(401);
      /* `signature` and not `issuer`: the key set the validator now holds is the
         new provider's, so a token the old one signed fails the signature before
         `iss` is ever compared. Either way it is a 401 and the sign-in screen draws
         its "this deployment's issuer settings disagree with the provider" state —
         which is the right screen for somebody holding a token from the realm this
         organization has just moved off. */
      expect(await stale.json()).toMatchObject({ status: 'unauthorized', reason: 'signature' });

      // A token from the new one is accepted, and the document says which provider
      // is in force.
      const fresh = await get('/internal/console/settings', await second.token({ roles: ['viewer'] }));
      expect(fresh.status).toBe(200);
      expect(((await fresh.json()) as ConsoleSettings).settings.identityProvider?.issuer).toBe(second.issuer);

      // Put it back, signed in through the provider that is in force now, so the
      // rest of the suite signs in where it started.
      const current = (await (
        await get('/internal/console/settings', await second.token({ roles: ['viewer'] }))
      ).json()) as ConsoleSettings;
      const back = await post(
        '/internal/console/settings/apply',
        {
          section: 'identity.provider',
          value: idp.pack,
          baseGeneration: current.generation,
          reason: 'back to the pack’s realm',
        },
        await second.token({ roles: ['officer'], preferredUsername: 'c.officer' }),
      );
      expect(back.status).toBe(200);
      expect((await settingsPage()).settings.identityProvider?.issuer).toBe(idp.issuer);
    });
  });

  /**
   * One counter, two services that move it (§3.3).
   *
   * A boundary apply and a settings apply used to hold a lock each, which made two
   * of a kind safe and one of each not: both read the generation in force, both
   * awaited a signature, and both wrote `applied/<N+1>.json`. The lock is now the
   * one in `OrganizationStateService`, with the compare-and-swap inside it, and
   * this is what says so.
   */
  describe('a boundary apply and a settings apply at the same moment', () => {
    it('takes two generations, not one, with a record for each', async () => {
      const before = await settingsPage();
      const boundary = (await (await get('/internal/console/boundary', await officer())).json()) as ConsoleBoundary;

      const [boundaryResult, settingsResult] = await Promise.all([
        post(
          '/internal/console/boundary/apply',
          {
            slots: boundary.slots.map((slot) => (slot.id === 'minimum' ? { ...slot, value: '15' } : slot)),
            summaries: summariesOf(boundary),
            baseGeneration: boundary.generation ?? 0,
            reason: 'raise the floor',
          },
          await officer(),
        ),
        post(
          '/internal/console/settings/apply',
          {
            section: 'model.sampling',
            value: { temperature: 0.4, topP: 0.9, seed: 7, maxOutputTokens: 512 },
            baseGeneration: before.generation,
            reason: 'at the same moment as the boundary',
          },
          await operator(),
        ),
      ]);

      // Whichever went first took N+1. The other either took N+2 or was refused
      // with the generation in force — both are correct, and both are the
      // opposite of two records at one generation.
      const statuses = [boundaryResult.status, settingsResult.status].sort();
      expect(statuses[0]).toBe(200);
      expect([200, 409]).toContain(statuses[1]);

      const after = await settingsPage();
      const records = (await ledger()).records;
      const generations = records.map((entry) => entry.record.generation);

      expect(generations).toEqual([...generations].sort((left, right) => left - right));
      expect(new Set(generations).size).toBe(generations.length);
      expect(after.generation).toBe(generations.at(-1));
      expect(after.generation).toBeGreaterThan(before.generation);
    });
  });

  describe('rotating the organization signing key', () => {
    let rotated: KeyRotated;
    /**
     * The **counter**, which is not the settings document's own generation.
     *
     * `SettingsService.inForce.generation` is the generation the settings were
     * last applied at; the counter moves on a boundary apply too (§3.3). Reading
     * the first for the second is the mistake the concurrency case above made
     * visible, and the page's `generation` is the counter.
     */
    let beforeRotation: number;

    beforeAll(async () => {
      beforeRotation = (await settingsPage()).generation;
      rotated = (await (
        await post('/internal/console/keys/rotate', { reason: 'the quarterly rotation' }, await officer())
      ).json()) as KeyRotated;
    }, 60_000);

    it('retires the old key for a new one and takes a generation of its own', () => {
      expect(rotated.kid).not.toBe(rotated.previousKid);
      expect(rotated.generation).toBe(beforeRotation + 1);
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

  /**
   * A rotation whose write fails, in both directions (ADR-010 §5.5).
   *
   * The succession is two writes — the `key.rotated` record on the claim, then
   * `keys.json` with the successor in force — and the order between them decides
   * what a failure looks like. It used to be the other way round, which made a
   * failure **silent**: the key moved, the record did not land, and every record
   * on the volume still verified against the key now sitting in `retired[]`, so
   * the node started cleanly on a successor no succession introduces.
   *
   * Its own deployment and its own claim, because one of the two cases
   * deliberately leaves a claim no node will start on again.
   */
  describe('a rotation whose seal fails', () => {
    const failing = async (
      fail: (path: string) => boolean,
    ): Promise<{ started: Cohort; peer: Peer; directory: string; key: string; token: string }> => {
      const directory = mkdtempSync(join(tmpdir(), 'cohort-state-rotate-'));
      const key = randomBytes(32).toString('base64');
      const started = await Cohort.start(['clinic'], {
        datasets: { clinic: CLINIC_DATASET },
        identityProviders: { clinic: idp.pack },
        oidcClientSecrets: { clinic: 'the-dashboards-secret' },
        stateDirectories: { clinic: directory },
        stateKeys: { clinic: key },
      });
      const peer = started.peer('clinic');
      const sealed = peer.node.get(SigningKeyService).sealed as SealedState;
      const put = sealed.put.bind(sealed);
      // The one write this case is about, and only that one: everything else on
      // the claim behaves exactly as it does in a deployment.
      sealed.put = async (path: string, generation: number, value: unknown): Promise<void> => {
        if (fail(path)) throw new Error(`the state volume refused ${path}`);
        await put(path, generation, value);
      };
      return { started, peer, directory, key, token: await officer() };
    };

    it('leaves the key and the chain untouched when the record does not land', async () => {
      const { started, peer, directory, key, token } = await failing((path) => path.startsWith('v1/applied/'));
      try {
        const before = peer.node.get(SigningKeyService).key.kid;
        const response = await fetch(`${peer.nodeOrigin}/internal/console/keys/rotate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ reason: 'the write will fail' }),
        });

        expect(response.status).toBe(500);
        // The successor is signed and discarded: `commit` runs only after the
        // record is on the claim, so the key in force is the one that was.
        expect(peer.node.get(SigningKeyService).key.kid).toBe(before);
        expect(peer.node.get(SigningKeyService).retired).toEqual([]);
        await started.stop();

        // And the claim is a claim a node starts on, because nothing happened to it.
        const again = await Cohort.start(['clinic'], {
          datasets: { clinic: CLINIC_DATASET },
          identityProviders: { clinic: idp.pack },
          oidcClientSecrets: { clinic: 'the-dashboards-secret' },
          stateDirectories: { clinic: directory },
          stateKeys: { clinic: key },
        });
        expect(again.peer('clinic').node.get(SigningKeyService).key.kid).toBe(before);
        await again.stop();
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }, 180_000);

    /**
     * The other direction, and the loud one. The record is on the claim naming a
     * key `keys.json` does not hold, so the next start refuses rather than
     * resolving it — which is what the old order could not do.
     */
    it('refuses to start when the record landed and the key did not', async () => {
      const { started, peer, directory, key, token } = await failing((path) => path === 'v1/keys.json');
      try {
        const response = await fetch(`${peer.nodeOrigin}/internal/console/keys/rotate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ reason: 'the key will not be committed' }),
        });
        expect(response.status).toBe(500);
        await started.stop();

        await expect(
          Cohort.start(['clinic'], {
            datasets: { clinic: CLINIC_DATASET },
            identityProviders: { clinic: idp.pack },
            oidcClientSecrets: { clinic: 'the-dashboards-secret' },
            stateDirectories: { clinic: directory },
            stateKeys: { clinic: key },
          }),
        ).rejects.toThrow(/a signing key this node neither holds nor has retired/);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }, 180_000);
  });
});

/**
 * The `@summary` of each policy, as the apply body has to carry them.
 *
 * Read off the Cedar the boundary page serves rather than invented: the summary is
 * the officer's own reading of the rule and sits inside the hashed AST, so a body
 * that wrote one would be a body rewriting what they signed.
 */
function summariesOf(page: ConsoleBoundary): Record<string, string> {
  return Object.fromEntries(
    page.source
      .flatMap((file) => [...file.text.matchAll(/@id\("([^"]+)"\)\s*\n@summary\("((?:[^"\\]|\\.)*)"\)/g)])
      .map((match) => [match[1] as string, (match[2] as string).replace(/\\(["\\])/g, '$1')]),
  );
}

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
