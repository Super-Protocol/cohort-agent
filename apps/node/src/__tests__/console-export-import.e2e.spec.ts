import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { jcs } from '@cohort-agent/boundary';
import type { IdentityDocument } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type {
  AppliedTrust,
  BoundaryApplied,
  ConsoleBoundary,
  ConsoleExport,
  ConsolePeers,
  ConsoleSettings,
  KeyRotated,
  Ledger,
  PeersApplied,
  SetImported,
} from '@cohort-agent/schemas';
import { CompactSign, calculateJwkThumbprint, exportJWK, importJWK, type JWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ExportScheduleService } from '../archive/export-schedule.service.js';
import { BoundaryService } from '../boundary/boundary.service.js';
import { SealedState } from '../state/sealed-state.js';
import {
  CLOUD_BUILD,
  Cohort,
  type FakeIdentityProvider,
  type Peer,
  policySetNaming,
  startIdentityProvider,
} from '../testing/index.js';

/**
 * An organization's applied state, exported and imported — end to end
 * (ADR-010 §3.7, §5.4, SUP-1404).
 *
 * ## The claim this suite is for
 *
 * §3.1 says what the state claim does not survive: a listing version move, which
 * is a new namespace and a new empty claim, and a boot of the confidential VM,
 * whose state disk the platform wipes. So the whole of "an organization's applied
 * boundary, its peers and its history come back" rests on one archive and one
 * import, and nothing else. This suite is that sentence asserted rather than
 * described: a deployment with four applied generations and an applied peers
 * list, its claim **deleted**, and the same deployment brought back from the file
 * it exported before the wipe.
 *
 * The wipe is real — `rmSync` over the claim — and it is the one in §3.6: the
 * node that starts on it rebuilds generation 0 from the pack and says
 * `state.absent`, which is exactly what a version move and a VM boot look like
 * from inside the Pod.
 *
 * One real pair of containers with a real identity provider beside the Clinic,
 * and the peers half asserted where it is enforced: the peers page, and
 * `GET /internal/trust/applied` — the document the gate pulls on every hello and
 * every `/a2a` request, which is what "who may ask this organization anything" is
 * decided by (ADR-010 §4.4). A peer the officer added before the wipe is in that
 * document again after the import, at the imported generation, under this node's
 * own signature.
 *
 * The laboratory deployments are deliberately **not** in this cohort. A
 * `FakePeer` collects fresh Deployment Evidence every time the harness stands one
 * up, so a digest approved before the wipe is not the digest the laboratory
 * attests to after it — a handshake assertion across the restart would be
 * asserting the harness's own key generation and not the import.
 */
describe('an organization’s applied state, exported and imported', () => {
  /** The laboratory the officer added, named by the Clinic's officer and approved for nothing. */
  const LAB_D = 'lab-d.conf-apps.superprotocol.dev';
  /* The two the one-token describe below adds. Named in the signed policy set
     like `lab-d`, because since SUP-1428 a peers add is refused for an
     organization the set does not name — the entity store is derived from it. */
  const LAB_E = 'lab-e.conf-apps.superprotocol.dev';
  const LAB_F = 'lab-f.conf-apps.superprotocol.dev';
  let cohort: Cohort;
  let clinic: Peer;
  let idp: FakeIdentityProvider;
  let stateDirectory: string;
  let stateKey: string;
  /**
   * The Clinic's set, with Laboratory D's organization named in its signed store
   * (SUP-1428).
   *
   * Every derived agent is a child of the `Cohort::Organization` entry of its
   * trust domain, so an add of a host the signed store describes nowhere is
   * refused — and the committed set names the five of the storyboard. Built once
   * and given to every start, because the import has to find the same anchor it
   * was exported from: a second directory would be a second pack, and a second
   * pack re-anchors the chain.
   */
  let policySet: string;
  /** The peer the officer added before the wipe, which the import has to bring back. */
  let added: { hostname: string; organization: string; displayName: string; cloud: string; cloudBuild: string };

  /** The archive taken from the deployment below, with four generations behind it. */
  let archive: ConsoleExport;
  /** The identity document of the deployment the archive came from. */
  let exported: IdentityDocument;
  let appliedBoundary: BoundaryApplied;
  let rotated: KeyRotated;
  let appliedPeers: PeersApplied;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Clinic identity' });
    stateDirectory = mkdtempSync(join(tmpdir(), 'cohort-state-clinic-'));
    stateKey = randomBytes(32).toString('base64');
    policySet = await policySetNaming({
      organization: 'clinic',
      organizations: [
        { id: 'lab-d', trustDomain: LAB_D },
        { id: 'lab-e', trustDomain: LAB_E },
        { id: 'lab-f', trustDomain: LAB_F },
      ],
    });
    cohort = await start(stateDirectory);

    // ---- three applied generations and an applied peers list, so the archive is
    // an archive of something rather than of a pack.
    const page = await boundaryPage();
    appliedBoundary = (await (
      await post(
        '/internal/console/boundary/apply',
        {
          slots: page.slots.map((slot) => (slot.id === 'minimum' ? { ...slot, value: '25' } : slot)),
          // Pre-filled from the set in force, because a summary is the officer's
          // own reading of the rule and sits inside the hashed AST.
          summaries: Object.fromEntries(
            page.source
              .flatMap((file) => [...file.text.matchAll(/@id\("([^"]+)"\)\s*\n@summary\("((?:[^"\\]|\\.)*)"\)/g)])
              .map((match) => [match[1] as string, (match[2] as string).replace(/\\(["\\])/g, '$1')]),
          ),
          baseGeneration: page.generation ?? 0,
          reason: 'the cohort floor goes to 25 before the version move',
        },
        await officer(),
      )
    ).json()) as BoundaryApplied;
    expect(appliedBoundary.generation).toBe(1);

    const settings = (await (await get('/internal/console/settings', await viewer())).json()) as ConsoleSettings;
    const appliedSettings = await post(
      '/internal/console/settings/apply',
      {
        section: 'organization',
        value: { ...settings.settings.organizationSettings, displayName: 'Clinic before the move' },
        baseGeneration: settings.generation,
        reason: 'name this deployment before the version move',
      },
      await officer(),
    );
    expect(appliedSettings.status).toBe(200);

    rotated = (await (
      await post('/internal/console/keys/rotate', { reason: 'rotate before exporting' }, await officer())
    ).json()) as KeyRotated;
    expect(rotated.generation).toBe(3);

    /* A peer added, rather than a digest approved: the cloud is one this
       organization already pins a root for — `#validate` refuses an addition on a
       cloud with none — and a hostname is the one thing about a peer that is the
       same before and after the harness stands a cohort up again. */
    added = {
      hostname: LAB_D,
      organization: 'lab-d',
      displayName: 'Laboratory D',
      // A cloud this organization already pins a root for, read off the trust in
      // force rather than named here: which clouds a pack pins is the harness's
      // business and a hard-coded one would make this suite depend on it.
      cloud: ((await appliedTrust()).trust.roots[0] as { cloud: string }).cloud,
      cloudBuild: CLOUD_BUILD,
    };
    appliedPeers = (await (
      await post(
        '/internal/console/peers/apply',
        { baseGeneration: 0, add: added, reason: 'Laboratory D joins the cohort' },
        await officer(),
      )
    ).json()) as PeersApplied;
    expect(appliedPeers.generation).toBe(1);

    exported = (await (await fetch(`${clinic.nodeOrigin}/internal/identity`)).json()) as IdentityDocument;
    archive = (await (await get('/internal/console/export', await officer())).json()) as ConsoleExport;
  }, 240_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
    rmSync(stateDirectory, { recursive: true, force: true });
  });

  async function start(directory: string): Promise<Cohort> {
    const run = await Cohort.start(['clinic'], {
      policySets: { clinic: policySet },
      identityProviders: { clinic: idp.pack },
      oidcClientSecrets: { clinic: 'the-dashboards-secret' },
      stateDirectories: { clinic: directory },
      stateKeys: { clinic: stateKey },
    });
    clinic = run.peer('clinic');
    return run;
  }

  const officer = (claims: Record<string, unknown> = {}): Promise<string> =>
    idp.token({ roles: ['officer'], preferredUsername: 'c.officer', ...claims });
  const operator = (): Promise<string> => idp.token({ roles: ['operator'], preferredUsername: 'c.operator' });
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

  const boundaryPage = async (): Promise<ConsoleBoundary> =>
    (await (await get('/internal/console/boundary', await officer())).json()) as ConsoleBoundary;

  /**
   * The document the gate pulls on every hello, read the way the gate reads it.
   *
   * No token, because the gate holds none: it is the Pod's own surface and what
   * keeps it off the network is the gate's 404 (ADR-010 §4.4). This is the
   * enforcement point for "who may ask this organization anything", so it is where
   * "the peers come back" is asserted.
   */
  const appliedTrust = async (): Promise<AppliedTrust> =>
    (await (await fetch(`${clinic.nodeOrigin}/internal/trust/applied`)).json()) as AppliedTrust;

  describe('the archive an officer downloads', () => {
    it('carries both chains whole and contiguous, generation 0 first', () => {
      expect(archive.organization).toBe('clinic');
      expect(archive.source.generation).toBe(rotated.generation);
      expect(archive.source.trustGeneration).toBe(appliedPeers.generation);
      expect(archive.generations.map((entry) => entry.generation)).toEqual([0, 1, 2, 3]);
      expect(archive.trust.map((entry) => entry.generation)).toEqual([0, 1]);
      // The chain the ledger publishes, carried beside the generations so a reader
      // with no claim has the same document `verify` step 5a walks.
      expect(archive.provenance.records.map((entry) => entry.record.generation)).toEqual([0, 1, 2, 3]);
      expect(archive.trustProvenance.records).toHaveLength(2);
    });

    it('carries the set of the generations that moved the boundary and not of the ones that did not', () => {
      // Generation 0 is the pack, 1 is the officer's apply; 2 moved the sampling
      // and 3 retired a key, and neither moved the boundary — so neither carries a
      // second copy of the same kilobytes under a hash to keep in step (§3.3).
      expect(archive.generations[0]?.files).toBeDefined();
      expect(archive.generations[1]?.files).toBeDefined();
      expect(archive.generations[2]?.files).toBeUndefined();
      expect(archive.generations[3]?.files).toBeUndefined();
      expect(archive.generations[1]?.signed.record.policyHash).toBe(appliedBoundary.policyHash);
    });

    it('carries the public half of the key in force and of the one the rotation retired', () => {
      expect(archive.keys.signing?.kid).toBe(rotated.kid);
      expect(archive.keys.retiredSigning.map((key) => key.kid)).toContain(rotated.previousKid);
      // The officer's own key, which is what generation 0 is signed by — not the
      // node's signing key, which is what signed every generation after it.
      expect(archive.officerKid).toBe(archive.generations[0]?.signed.record.signerKid);
      expect(archive.officerKid).not.toBe(archive.keys.signing?.kid);
    });

    /**
     * The claim the schema makes and this asserts over a real export: a retired
     * key verifies what it signed and signs nothing ever again, so no private half
     * has any business in a file an officer downloads (§3.7).
     */
    it('carries no private key material at all', () => {
      for (const key of [archive.keys.signing, ...archive.keys.retiredSigning]) {
        expect(key === undefined ? {} : key.publicJwk).not.toHaveProperty('d');
      }
      expect(JSON.stringify(archive)).not.toContain('"d":');
    });

    it('carries the published ledger as it is served, manifest included', () => {
      expect(Object.keys(archive.ledger)).toContain('manifest.json');
      expect(Object.keys(archive.ledger).some((name) => name.startsWith('spans/'))).toBe(true);
    });

    it('leaves the private store out unless it is asked for, and says which it did', () => {
      expect(archive.includesPrivate).toBe(false);
      expect(archive.private).toBeUndefined();
      // The officer's own words are in the private store's half of the archive too:
      // the chain publishes the hash of a reason and never the text (§2.3).
      expect(archive.generations[1]?.reason).toBeUndefined();
    });

    it('carries the access tokens that authorized each change with ?includePrivate=true', async () => {
      const response = await get('/internal/console/export?includePrivate=true', await officer());
      expect(response.status).toBe(200);
      const withPrivate = (await response.json()) as ConsoleExport;

      expect(withPrivate.includesPrivate).toBe(true);
      // One token per applied generation, under the generation it authorized —
      // which is the pairing the sealed envelope binds and a listing could not
      // reproduce (§3.2).
      expect(withPrivate.private?.tokens.map((entry) => entry.generation).sort()).toEqual([1, 2, 3]);
      expect(withPrivate.private?.trustTokens.map((entry) => entry.generation)).toEqual([1]);
      // And the display names the console's own history screen draws, which are
      // published nowhere.
      expect(Object.values(withPrivate.private?.actors ?? {})).toContainEqual({ displayName: 'c.officer' });
      expect(withPrivate.generations[1]?.reason).toBe('the cohort floor goes to 25 before the version move');
    });

    it('reads the flag strictly: ?includePrivate=false hands over nothing', async () => {
      const response = await get('/internal/console/export?includePrivate=false', await officer());
      expect(((await response.json()) as ConsoleExport).includesPrivate).toBe(false);
      // And a bare `?includePrivate`, which a hand-written URL produces, is not a
      // request for a file of bearer credentials either.
      const bare = await get('/internal/console/export?includePrivate', await officer());
      expect(((await bare.json()) as ConsoleExport).includesPrivate).toBe(false);
    });

    it('refuses a viewer and an operator: it is every document this deployment holds', async () => {
      for (const token of [await viewer(), await operator()]) {
        const response = await get('/internal/console/export', token);
        expect(response.status).toBe(403);
        await expect(response.json()).resolves.toMatchObject({ requiredRole: 'officer' });
      }
    });

    /**
     * An export authorizes nothing, so the route carries no step-up — but a file
     * of access tokens is a decision of the same weight as an apply, and the query
     * parameter a route decorator cannot see is where that is checked (§1.2).
     */
    it('serves the published half behind a stale authentication and refuses the private store', async () => {
      const stale = await officer({ authenticatedMinutesAgo: 30 });
      expect((await get('/internal/console/export', stale)).status).toBe(200);

      const response = await get('/internal/console/export?includePrivate=true', stale);
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ reason: 'stale-auth', requiredRole: 'officer' });
    });

    it('is not reachable through the gate, which is the one thing on the network', async () => {
      for (const path of ['/internal/console/export', '/internal/console/import']) {
        expect((await fetch(`${clinic.gateOrigin}${path}`)).status, path).toBe(404);
      }
    });
  });

  describe('an archive this deployment will not import', () => {
    const importArchive = async (body: unknown, token?: string): Promise<Response> =>
      await post('/internal/console/import', body, token ?? (await officer()));

    it('refuses one exported from another organization', async () => {
      const response = await importArchive({ ...archive, organization: 'pharma' });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ status: 'archive-refused', field: 'organization' });
    });

    /**
     * **The anchor.** Changing officers is a re-signed pack (§3.4) — which wins by
     * archiving the chain and re-anchoring generation 0 — and it is deliberately
     * not something an upload can do. The archive below is the real one with
     * generation 0's policy-set signature replaced by one from a key this
     * organization's officer never held.
     */
    it('refuses one whose generation 0 another officer signed, and says so', async () => {
      const response = await importArchive(await signedByAnotherOfficer(archive));

      expect(response.status).toBe(422);
      const body = (await response.json()) as { field: string; reason: string };
      expect(body.field).toBe('officer');
      expect(body.reason).toMatch(/another officer/);
    });

    it('refuses one carrying a key that is not the thumbprint of the id it travels under', async () => {
      const other = await freshKey();
      const response = await importArchive({
        ...archive,
        keys: { ...archive.keys, retiredSigning: [{ kid: rotated.previousKid, publicJwk: other.publicJwk }] },
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'keys' });
    });

    it('refuses one whose chain has a hole in it', async () => {
      const response = await importArchive({
        ...archive,
        generations: archive.generations.filter((entry) => entry.generation !== 1),
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'generations' });
    });

    it('refuses one whose newest generation names a set it does not carry', async () => {
      const generations = archive.generations.map((entry) =>
        entry.generation === 1
          ? {
              ...entry,
              signed: { ...entry.signed, record: { ...entry.signed.record, policyHash: `sha256/${'B'.repeat(43)}` } },
            }
          : entry,
      );
      const response = await importArchive({ ...archive, generations });

      // The record's signature no longer covers the record, which is the first
      // thing that fails — the hash check behind it would fail too.
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ status: 'archive-refused' });
    });

    /**
     * The one edit that leaves every signature intact: a generation's inline copy
     * of the settings says one thing and the signed `settings/<g>.json` beside it
     * says another. Both travel so the copy can be held to the document, which is
     * the rule a start applies to the same pair on the claim.
     */
    it('refuses one whose inline settings are not the ones its own signed document holds', async () => {
      const generations = archive.generations.map((entry) =>
        entry.settings === undefined || entry.settings.generation === 0
          ? entry
          : {
              ...entry,
              settings: {
                ...entry.settings,
                organizationSettings: { ...entry.settings.organizationSettings, displayName: 'Somebody else' },
              },
            },
      );
      const response = await importArchive({ ...archive, generations });

      expect(response.status).toBe(422);
      const body = (await response.json()) as { field: string; reason: string };
      expect(body.field).toBe('generations');
      expect(body.reason).toMatch(/are not the ones its own settings/);
    });

    /**
     * `source` is the archive's own account of where it came from and the only
     * field nothing else checks: it travels onto the `set.imported` record and
     * into `verify`'s headline for that generation, so an archive that
     * over-claimed its last generation would have this node sign a record naming
     * a generation the archive does not carry (CTO review of #112).
     */
    it('refuses one whose source names a generation it does not carry', async () => {
      const response = await importArchive({
        ...archive,
        source: { ...archive.source, generation: archive.source.generation + 5 },
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ field: 'generations' });

      const trust = await importArchive({
        ...archive,
        source: { ...archive.source, trustGeneration: archive.source.trustGeneration + 5 },
      });
      expect(trust.status).toBe(422);
      await expect(trust.json()).resolves.toMatchObject({ field: 'trust' });
    });

    it('refuses an officer whose authentication is older than ten minutes', async () => {
      const response = await importArchive(archive, await officer({ authenticatedMinutesAgo: 30 }));

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ reason: 'stale-auth' });
    });

    it('refuses a body that is not an archive at all, naming the field', async () => {
      const response = await importArchive({ version: '1' });
      expect(response.status).toBe(400);
    });

    it('applied nothing through any of it: the generation has not moved', async () => {
      expect((await boundaryPage()).generation).toBe(rotated.generation);
    });
  });

  describe('the scheduled export the setting names (§5.4)', () => {
    const schedule = async (value: {
      schedule: 'off' | 'daily' | 'weekly';
      includePrivate: boolean;
    }): Promise<void> => {
      const page = (await (await get('/internal/console/settings', await viewer())).json()) as ConsoleSettings;
      const response = await post(
        '/internal/console/settings/apply',
        {
          section: 'organization',
          value: { ...page.settings.organizationSettings, export: value },
          baseGeneration: page.generation,
          reason: `the export schedule is ${value.schedule}`,
        },
        await officer(),
      );
      expect(response.status).toBe(200);
    };

    it('writes nothing where the setting says off, which is what a pack carries', async () => {
      const scheduler = clinic.node.get(ExportScheduleService);
      expect(await scheduler.run()).toMatchObject({ wrote: false, reason: 'off' });
      expect(await scheduler.list()).toEqual([]);
    });

    it('writes one archive when the schedule declares one, and seals it', async () => {
      await schedule({ schedule: 'daily', includePrivate: false });
      const scheduler = clinic.node.get(ExportScheduleService);

      const run = await scheduler.run();
      expect(run).toMatchObject({ wrote: true, reason: 'daily' });
      expect(await scheduler.list()).toHaveLength(1);

      // Sealed like everything else on the claim: a host operator who can read the
      // volume must not find an organization's whole applied history in clear,
      // and must not be able to rewrite it into a chain to re-import (§3.2).
      const sealed = new SealedState(stateDirectory, stateKey);
      const stored = await sealed.get<ConsoleExport>(run.path as string, 0);
      expect(stored?.organization).toBe('clinic');
      expect(stored?.source.generation).toBeGreaterThanOrEqual(rotated.generation);
    });

    it('does not write a second one before the interval it declares has passed', async () => {
      const scheduler = clinic.node.get(ExportScheduleService);
      expect(await scheduler.run()).toMatchObject({ wrote: false, reason: 'not-due' });
      expect(await scheduler.list()).toHaveLength(1);
    });

    it('writes again once the interval has passed, and keeps the newest two', async () => {
      const scheduler = clinic.node.get(ExportScheduleService);
      const aDayOn = new Date(Date.now() + 25 * 60 * 60 * 1000);
      expect(await scheduler.run(aDayOn)).toMatchObject({ wrote: true });
      const twoDaysOn = new Date(Date.now() + 49 * 60 * 60 * 1000);
      expect(await scheduler.run(twoDaysOn)).toMatchObject({ wrote: true });

      // Three were written and two are kept: the claim is 1 Gi and permanent for
      // the listing version, and an archive is the one thing on it that grows with
      // the chain and is written on a timer (§3.1).
      expect(await scheduler.list()).toHaveLength(2);
    });

    it('stops writing again the moment the setting goes back to off', async () => {
      await schedule({ schedule: 'off', includePrivate: false });
      const scheduler = clinic.node.get(ExportScheduleService);
      const before = await scheduler.list();

      expect(await scheduler.run(new Date(Date.now() + 90 * 60 * 60 * 1000))).toMatchObject({
        wrote: false,
        reason: 'off',
      });
      expect(await scheduler.list()).toEqual(before);
    });
  });

  /**
   * Two changes inside one access token's five minutes (SUP-1445).
   *
   * Everything above mints a fresh token per request, which is what a test does
   * and not what a console session is: a session holds one token until it
   * expires and spends it on every apply the officer makes in those minutes —
   * the replay guards of §6 exist precisely because it does. The private store
   * is keyed on the pairing of a token with the generation it authorized, and
   * the second apply of a session must not take the first one's token with it:
   * filed under the `jti` alone, it did, and `?includePrivate=true` then answered
   * 500 on every organization that had applied more than one thing — the archive
   * the documented procedure asks for before a version move, unavailable to
   * exactly the deployments with a history worth carrying.
   */
  describe('two changes authorized by one access token', () => {
    /** The token both applies on each chain are made with, as a session holds it. */
    let session: string;
    let settingsGenerations: [number, number];
    let trustGenerations: [number, number];

    beforeAll(async () => {
      session = await officer();

      const rename = async (displayName: string): Promise<number> => {
        const page = (await (await get('/internal/console/settings', session)).json()) as ConsoleSettings;
        const response = await post(
          '/internal/console/settings/apply',
          {
            section: 'organization',
            value: { ...page.settings.organizationSettings, displayName },
            baseGeneration: page.generation,
            reason: `renamed to ${displayName} inside one session`,
          },
          session,
        );
        expect(response.status).toBe(200);
        return ((await response.json()) as { generation: number }).generation;
      };
      settingsGenerations = [await rename('Clinic, once'), await rename('Clinic, twice')];

      const addPeer = async (organization: string, hostname: string): Promise<number> => {
        const trust = await appliedTrust();
        const response = await post(
          '/internal/console/peers/apply',
          {
            baseGeneration: trust.generation,
            add: {
              hostname,
              organization,
              displayName: organization,
              cloud: added.cloud,
              cloudBuild: added.cloudBuild,
            },
            reason: `${organization} joins inside one session`,
          },
          session,
        );
        expect(response.status).toBe(200);
        return ((await response.json()) as PeersApplied).generation;
      };
      trustGenerations = [await addPeer('lab-e', LAB_E), await addPeer('lab-f', LAB_F)];
    }, 120_000);

    it('took a generation of its own for each, on each chain', () => {
      expect(settingsGenerations[1]).toBe(settingsGenerations[0] + 1);
      expect(trustGenerations[1]).toBe(trustGenerations[0] + 1);
    });

    it('serves the archive with the private store, which is the request that answered 500', async () => {
      const response = await get('/internal/console/export?includePrivate=true', session);
      expect(response.status).toBe(200);
      const withPrivate = (await response.json()) as ConsoleExport;

      // The token itself, under each of the two generations it authorized and
      // under one `jti`: the pairing is what an import files it back by, and the
      // store holds one entry per pairing rather than one per token.
      const tokens = (withPrivate.private?.tokens ?? []).filter((entry) => entry.token === session);
      expect(tokens.map((entry) => entry.generation)).toEqual(settingsGenerations);
      expect(new Set(tokens.map((entry) => entry.jti)).size).toBe(1);

      const trustTokens = (withPrivate.private?.trustTokens ?? []).filter((entry) => entry.token === session);
      expect(trustTokens.map((entry) => entry.generation)).toEqual(trustGenerations);
      expect(new Set(trustTokens.map((entry) => entry.jti)).size).toBe(1);
    }, 60_000);

    it('still carries the token of every earlier generation beside them', async () => {
      const withPrivate = (await (
        await get('/internal/console/export?includePrivate=true', await officer())
      ).json()) as ConsoleExport;

      // Every generation an actor applied has its token in the store — the first
      // apply of the session included, which is the one the collision consumed.
      const authorized = withPrivate.generations
        .filter((entry) => entry.signed.record.actor !== undefined)
        .map((entry) => entry.generation);
      expect(authorized.length).toBeGreaterThan(settingsGenerations.length);
      expect(withPrivate.private?.tokens.map((entry) => entry.generation)).toEqual(authorized);
    }, 60_000);

    /**
     * The same failure on a timer, which is the half nobody presses a button for
     * (§5.4).
     *
     * `ExportScheduleService.run` goes through the very `archive.export({
     * includePrivate })` the route does, so an organization whose *Scheduled
     * export* names the private store met this on every tick — and a tick's
     * failure is caught in `onModuleInit` and logged as a warn, so it fell over
     * inside the node's own log and nowhere an officer looks. The schedule's own
     * case above runs with `includePrivate: false`, so until this one the
     * scheduled private export had never been taken over a chain with two
     * generations of one token in it. This runs last in this describe, deliberately:
     * it is the archive of everything above.
     */
    it('writes the scheduled archive with the private store, which is this call on a timer', async () => {
      const page = (await (await get('/internal/console/settings', await viewer())).json()) as ConsoleSettings;
      const applied = await post(
        '/internal/console/settings/apply',
        {
          section: 'organization',
          value: { ...page.settings.organizationSettings, export: { schedule: 'daily', includePrivate: true } },
          baseGeneration: page.generation,
          reason: 'the scheduled export carries the private store',
        },
        await officer(),
      );
      expect(applied.status).toBe(200);

      // Far enough on that one is due whatever the schedule's own cases left
      // behind, which is the only thing `run` asks about the clock.
      const scheduler = clinic.node.get(ExportScheduleService);
      const run = await scheduler.run(new Date(Date.now() + 200 * 60 * 60 * 1000));
      expect(run).toMatchObject({ wrote: true, reason: 'daily' });

      const sealed = new SealedState(stateDirectory, stateKey);
      const stored = await sealed.get<ConsoleExport>(run.path as string, 0);
      expect(stored?.includesPrivate).toBe(true);
      // The generations of the one-token session included: they are what the read
      // of the earlier generation's envelope used to fail on.
      expect(stored?.private?.tokens.map((entry) => entry.generation)).toEqual(
        expect.arrayContaining(settingsGenerations),
      );
      expect(stored?.private?.trustTokens.map((entry) => entry.generation)).toEqual(
        expect.arrayContaining(trustGenerations),
      );
    }, 120_000);
  });

  /**
   * The version move and the VM boot of §3.6, asserted rather than described.
   *
   * The claim is deleted and the deployment is started again on an empty one —
   * which is what a new namespace and a `luksFormat`ted state disk both leave —
   * and then brought back from the archive it exported before the wipe.
   */
  describe('after the claim is wiped and the archive is imported', () => {
    let wiped: string;
    let imported: SetImported;

    beforeAll(async () => {
      await cohort.stop();
      rmSync(stateDirectory, { recursive: true, force: true });
      wiped = mkdtempSync(join(tmpdir(), 'cohort-state-clinic-wiped-'));
      cohort = await start(wiped);
    }, 240_000);

    afterAll(() => {
      rmSync(wiped, { recursive: true, force: true });
    });

    it('starts on the pack alone and says it found no applied state', async () => {
      const ledger = (await (await get('/internal/console/ledger', await viewer())).json()) as Ledger;

      expect(ledger.generation).toBe(0);
      expect(ledger.records[0]?.record.name).toBe(SPAN.consoleInitialised);
      expect(ledger.records[0]?.record.reason).toBe('state.absent');
      // The officer's apply is gone with the claim, and so is the key that signed
      // it: the signing key is generated per claim, not per pack.
      expect((await boundaryPage()).policy.hash).not.toBe(appliedBoundary.policyHash);
      const document = (await (await fetch(`${clinic.nodeOrigin}/internal/identity`)).json()) as IdentityDocument;
      expect(document.keys.signing?.kid).not.toBe(exported.keys.signing?.kid);
    }, 60_000);

    it('and the peer the officer had added is not in the trust the gate pulls', async () => {
      const trust = await appliedTrust();

      expect(trust.generation).toBe(0);
      expect(trust.trust.peers.map((peer) => peer.hostname)).not.toContain(added.hostname);
    }, 60_000);

    it('imports the archive, taking a generation of its own on both chains', async () => {
      const response = await post('/internal/console/import', archive, await officer());
      expect(response.status).toBe(200);
      imported = (await response.json()) as SetImported;

      expect(imported.previousGeneration).toBe(0);
      expect(imported.generation).toBe(1);
      expect(imported.previousTrustGeneration).toBe(0);
      expect(imported.trustGeneration).toBe(1);
      expect(imported.policyHash).toBe(appliedBoundary.policyHash);
      expect(imported.source).toMatchObject({ organization: 'clinic', generation: rotated.generation });
      expect(imported.receiptSpanId).toMatch(/^[0-9a-f]{16}$/);
    }, 120_000);

    it('adopts the archive’s signing keys as retired, and publishes them', async () => {
      // Both halves of the rotation the source deployment made: the key that
      // signed generations 1-3 and the one it retired on the way.
      expect(imported.adoptedKeys).toEqual(expect.arrayContaining([rotated.kid, rotated.previousKid]));

      const document = (await (await fetch(`${clinic.nodeOrigin}/internal/identity`)).json()) as IdentityDocument;
      const retired = (document.keys.retiredSigning ?? []).map((entry) => entry.kid);
      expect(retired).toEqual(expect.arrayContaining([rotated.kid, rotated.previousKid]));
      // And this node's own key is still its own: an import adopts and never
      // demotes, or the node would have signed its last document.
      expect(document.keys.signing?.kid).not.toBe(rotated.kid);
      expect(retired).not.toContain(document.keys.signing?.kid);
    });

    /**
     * The point of adopting them. The imported generation's set is the document
     * the **source** deployment signed, carried verbatim — not recompiled, not
     * re-signed — so the record names a `signerKid` this node has only ever had as
     * a retired key, and the signature still checks.
     */
    it('puts the imported set in force under the key that signed it, not under its own', async () => {
      const page = await boundaryPage();

      expect(page.generation).toBe(1);
      expect(page.policy.hash).toBe(appliedBoundary.policyHash);
      expect(page.slots.find((slot) => slot.id === 'minimum')?.value).toBe('25');
      // The engine, not the page: the set in force is what the next Cedar decision
      // is taken under.
      expect(clinic.node.get(BoundaryService).policyHash).toBe(appliedBoundary.policyHash);
      /* The key that signed the newest **boundary** generation, which is the one
         the source deployment held before it rotated: generations 2 and 3 moved
         the settings and the key and left the set exactly where it was. So the set
         in force here is signed by a key this node has only ever had as retired,
         which is the whole claim. */
      expect(clinic.node.get(BoundaryService).signerKid).toBe(rotated.previousKid);
    });

    it('records the import in the chain, naming the deployment it came from', async () => {
      const ledger = (await (await get('/internal/console/ledger', await viewer())).json()) as Ledger;
      const record = ledger.records.find((entry) => entry.record.generation === 1)?.record;

      expect(record?.name).toBe(SPAN.setImported);
      expect(record?.importedFrom).toMatchObject({
        organization: 'clinic',
        generation: rotated.generation,
        hostname: clinic.hostname,
      });
      expect(record?.previousHash).toBe(ledger.records[0]?.record.policyHash);
      expect(record?.receiptSpanId).toBe(imported.receiptSpanId);
      // And on the trust chain beside it, because the two are read separately.
      expect(ledger.trustRecords?.find((entry) => entry.record.generation === 1)?.record.importedFrom).toBeDefined();
    });

    it('brings the peers back, into the very document the gate decides by', async () => {
      const page = (await (await get('/internal/console/peers', await officer())).json()) as ConsolePeers;
      expect(page.generation).toBe(1);
      expect(page.peers.map((peer) => peer.hostname)).toContain(added.hostname);

      // The enforcement point, not the page: this is what the gate pulls on every
      // hello and what this node's own outbound verifier is built on.
      const trust = await appliedTrust();
      expect(trust.generation).toBe(1);
      expect(trust.trust.peers.map((peer) => peer.hostname)).toContain(added.hostname);
      // Signed by **this** node's key in force, not carried over from the source:
      // a trust section is a value this node applies, and the one document it
      // re-signs on an import (§3.7).
      const identity = (await (await fetch(`${clinic.nodeOrigin}/internal/identity`)).json()) as IdentityDocument;
      expect(trust.signerKid).toBe(identity.keys.signing?.kid);
    }, 120_000);

    it('brings the history back, display names and all', async () => {
      const page = await boundaryPage();
      const entry = page.history?.find((change) => change.generation === 1);

      expect(entry?.appliedBy).toBe('c.officer');
      expect(page.history?.map((change) => change.generation)).toEqual([1, 0]);
    });

    it('brings the settings the source was running under back with it', async () => {
      const page = (await (await get('/internal/console/settings', await viewer())).json()) as ConsoleSettings;

      expect(page.settings.organizationSettings.displayName).toBe('Clinic before the move');
      // Stamped at **this** node's generation and signed by the key in force: a
      // settings document is this node's own state and the slot it is filed in is
      // read by its own `generation` (§3.3).
      expect(page.settings.generation).toBe(1);
    });

    /**
     * The claim an import would be worth nothing without: a restart has to load
     * the imported generation off the claim and verify the **source's** signature
     * over its set, resolving the `kid` through the `keys.json` the import wrote.
     * A node that could not would refuse to start — the no-degraded-mode rule —
     * on the very state it had just recovered.
     */
    it('starts again on the imported claim, and the imported set is still in force', async () => {
      await cohort.stop();
      cohort = await start(wiped);

      const page = await boundaryPage();
      expect(page.generation).toBe(1);
      expect(page.policy.hash).toBe(appliedBoundary.policyHash);
      expect(clinic.node.get(BoundaryService).signerKid).toBe(rotated.previousKid);

      const document = (await (await fetch(`${clinic.nodeOrigin}/internal/identity`)).json()) as IdentityDocument;
      expect((document.keys.retiredSigning ?? []).map((entry) => entry.kid)).toEqual(
        expect.arrayContaining([rotated.kid, rotated.previousKid]),
      );
      /* The **boundary** chain and the keys, and deliberately not the trust
         chain. The harness collects fresh Deployment Evidence every time it stands
         a cohort up, so the pack's own trust section — the anchor of that chain —
         is a different document in this process from the one trust generation 0
         was built from, and §3.4 says a pack like that wins: the chain is archived
         under `superseded/` and re-anchored. That is the harness and not the
         product — a deployment restarts on the same mounted Secret — and the
         import's own trust half is asserted above, on the process that imported
         it. */
    }, 240_000);
  });
});

/**
 * An archive whose newest set is the one the **officer** signed (ADR-010 §3.7,
 * SUP-1404, CTO review of #112).
 *
 * The case the suite above cannot reach, because its source applies a boundary at
 * generation 1 and every archive it takes therefore carries a set signed by a
 * signing key. A deployment that configured itself and never touched its boundary
 * — settings, peers, a rotation — has generation 0's own set as the newest one
 * there is, and that set is signed by the officer.
 *
 * Importing it writes an officer-signed set at a generation above 0, which is the
 * one shape neither `#materialise` nor the import's own verification used to have
 * a key for: both reached for the officer key on `generation === 0` alone and
 * otherwise resolved the `kid` through the signing keys, which an officer kid is
 * not one of. The import answered 200 and the **next start** refused the claim it
 * had just recovered — the no-degraded-mode rule firing on state that was in fact
 * sound.
 *
 * So the restart is the assertion, not a postscript to it: an import whose set no
 * adopted key signed is exactly where "documents still verify at every later
 * start" is load-bearing.
 */
describe('an archive whose newest set is the one its officer signed', () => {
  let cohort: Cohort;
  let clinic: Peer;
  let idp: FakeIdentityProvider;
  let stateKey: string;
  let archive: ConsoleExport;
  let officerKid: string;
  let packHash: string;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Clinic identity' });
    stateKey = randomBytes(32).toString('base64');
    cohort = await start(mkdtempSync(join(tmpdir(), 'cohort-state-clinic-settings-only-')));

    // One generation, and it moves the **settings**: the boundary stays exactly
    // where the officer signed it, so generation 0's set is the newest set the
    // archive will carry.
    const page = (await (await get('/internal/console/settings', await viewer())).json()) as ConsoleSettings;
    const applied = await post(
      '/internal/console/settings/apply',
      {
        section: 'organization',
        value: { ...page.settings.organizationSettings, displayName: 'Clinic, configured only' },
        baseGeneration: page.generation,
        reason: 'this deployment configures itself and never edits its boundary',
      },
      await officer(),
    );
    expect(applied.status).toBe(200);

    const boundary = (await (await get('/internal/console/boundary', await officer())).json()) as ConsoleBoundary;
    packHash = boundary.policy.hash;
    officerKid = boundary.policy.signerKid;
    archive = (await (await get('/internal/console/export', await officer())).json()) as ConsoleExport;
  }, 240_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  async function start(directory: string): Promise<Cohort> {
    const run = await Cohort.start(['clinic'], {
      identityProviders: { clinic: idp.pack },
      oidcClientSecrets: { clinic: 'the-dashboards-secret' },
      stateDirectories: { clinic: directory },
      stateKeys: { clinic: stateKey },
    });
    clinic = run.peer('clinic');
    return run;
  }

  const officer = (): Promise<string> => idp.token({ roles: ['officer'], preferredUsername: 'c.officer' });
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

  it('is an archive whose only set is generation 0’s, signed by the officer', () => {
    expect(archive.source.generation).toBe(1);
    expect(archive.generations.map((entry) => entry.generation)).toEqual([0, 1]);
    // The settings generation carries no set of its own, so the newest set in the
    // archive is the officer's own — which is the whole point of this suite.
    expect(archive.generations[1]?.files).toBeUndefined();
    expect(archive.generations[0]?.signed.record.signerKid).toBe(officerKid);
    expect(archive.officerKid).toBe(officerKid);
  });

  it('imports onto a wiped claim and survives the restart that follows', async () => {
    await cohort.stop();
    const wiped = mkdtempSync(join(tmpdir(), 'cohort-state-clinic-settings-only-wiped-'));
    cohort = await start(wiped);

    const imported = await post('/internal/console/import', archive, await officer());
    expect(imported.status).toBe(200);
    const body = (await imported.json()) as SetImported;
    expect(body.generation).toBe(1);
    // The officer's own set, put in force at a generation above 0 and recorded
    // under the officer's `kid` — the shape that used to break the next start.
    expect(body.policyHash).toBe(packHash);

    /* The assertion. A start re-reads the generation off the claim and verifies
       the signature over its set against the key the record names; an officer kid
       resolved through the signing keys alone is a node refusing the state it
       just recovered. */
    await cohort.stop();
    cohort = await start(wiped);

    const page = (await (await get('/internal/console/boundary', await officer())).json()) as ConsoleBoundary;
    expect(page.generation).toBe(1);
    expect(page.policy.hash).toBe(packHash);
    expect(page.policy.signerKid).toBe(officerKid);
    expect(clinic.node.get(BoundaryService).signerKid).toBe(officerKid);

    // And the settings the source was configured with came back with it.
    const settings = (await (await get('/internal/console/settings', await viewer())).json()) as ConsoleSettings;
    expect(settings.settings.organizationSettings.displayName).toBe('Clinic, configured only');
  }, 240_000);

  /**
   * And once more from the deployment that was itself recovered this way: its own
   * export carries an officer-signed set at a generation above 0, which the
   * import's verification has to have a key for as well — otherwise recovery
   * works once and not twice.
   */
  it('exports again from the recovered deployment, and that archive imports too', async () => {
    const second = (await (await get('/internal/console/export', await officer())).json()) as ConsoleExport;
    expect(second.generations.at(-1)?.signed.record.signerKid).toBe(officerKid);
    expect(second.generations.at(-1)?.files).toBeDefined();

    await cohort.stop();
    const twice = mkdtempSync(join(tmpdir(), 'cohort-state-clinic-settings-only-twice-'));
    cohort = await start(twice);

    const imported = await post('/internal/console/import', second, await officer());
    expect(imported.status).toBe(200);
    expect(clinic.node.get(BoundaryService).policyHash).toBe(packHash);
  }, 240_000);
});

/** A fresh ES256 key, for the two refusals that need one nobody's officer holds. */
async function freshKey(): Promise<{ kid: string; publicJwk: JWK; privateKey: Awaited<ReturnType<typeof importJWK>> }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicJwk = (await exportJWK(pair.publicKey)) as JWK;
  publicJwk.alg = 'ES256';
  publicJwk.use = 'sig';
  const kid = await calculateJwkThumbprint(publicJwk, 'sha256');
  publicJwk.kid = kid;
  return { kid, publicJwk, privateKey: pair.privateKey };
}

/**
 * The same archive with generation 0's policy-set signature made by another key.
 *
 * `policy-set.sig` is a compact JWS over the canonical `policy-set.json`, and
 * `verifyPolicySet` holds its `kid` to the officer the pack names — so replacing
 * it with a signature from a key nobody's officer holds is exactly "an archive
 * exported from a deployment another officer signed", built out of the real one
 * rather than out of a fixture that could drift from it.
 */
async function signedByAnotherOfficer(archive: ConsoleExport): Promise<ConsoleExport> {
  const origin = archive.generations[0] as ConsoleExport['generations'][number];
  const files = origin.files as Record<string, string>;
  const manifest = JSON.parse(Buffer.from(files['policy-set.json'] as string, 'base64').toString('utf8')) as unknown;
  const other = await freshKey();
  const signature = await new CompactSign(new TextEncoder().encode(jcs(manifest as never)))
    .setProtectedHeader({ alg: 'ES256', kid: other.kid, typ: 'JOSE' })
    .sign(other.privateKey);

  return {
    ...archive,
    generations: [
      { ...origin, files: { ...files, 'policy-set.sig': Buffer.from(signature, 'utf8').toString('base64') } },
      ...archive.generations.slice(1),
    ],
  };
}
