import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  BoundaryApplied,
  ConsoleBoundary,
  ConsoleExport,
  ConsoleSettings,
  PeersApplied,
} from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  CLOUD_BUILD,
  Cohort,
  type FakeIdentityProvider,
  type Peer,
  policySetNaming,
  startIdentityProvider,
} from '../testing/index.js';

/**
 * The private half of the archive over a chain that has actually been operated
 * (ADR-010 §3.3, §3.7, SUP-1449).
 *
 * ## What this suite is for
 *
 * `?includePrivate=true` answered 500 on Laboratory A during the `0.2.3` rollout,
 * on a node still running `0.2.2`: five applied trust generations, every one of
 * them authorized inside one officer session, and a private token store that filed
 * a token under its `jti` alone — so the second change of the session sealed over
 * the first and the export found bytes that would not open under the earlier
 * generation. That is SUP-1445, fixed by filing the generation in the name, and
 * the suite beside this one asserts the fix over two changes of one token.
 *
 * What it left behind is the two facts this suite holds:
 *
 * - **The bounds of the private half are the bounds of the writes behind it.**
 *   `reason` is free text an officer typed and the archive carries it under
 *   `min(1).max(500)`; `displayName` comes off a verified token and the archive
 *   carries it under `min(1).max(200)`. Both are gated on `includePrivate`, which
 *   is why an over-long one would fail on this half and nowhere else — so both are
 *   driven here **at** each bound, refused beyond it where the officer can see
 *   why, and read back out of the archive verbatim.
 * - **An archive that cannot be assembled says so.** Every read behind an export
 *   is a read of a claim a host operator can truncate and rewrite (§3.2's own
 *   statement of what the envelope does not defend), and every one of them used to
 *   reach the route as Nest's `500 Internal server error`. An officer given that
 *   has no next step at all; the cases at the foot of this file are the two shapes
 *   of failure and the answer each now carries.
 */
describe('the private half of the archive, at the bounds of what it carries', () => {
  const LAB_D = 'lab-d.conf-apps.superprotocol.dev';
  const LAB_E = 'lab-e.conf-apps.superprotocol.dev';

  /** 500 characters, which is exactly what `reason` carries and not one more. */
  const REASON_AT_BOUND = 'the cohort floor moves, and the whole of why it moves is here: '
    .padEnd(500 - 'see the minute'.length, 'detail, ')
    .concat('see the minute');
  /** 200 characters, which is exactly what `displayName` carries. */
  const NAME_AT_BOUND = 'Ylönen-Þorláksdóttir, '.repeat(9).padEnd(200, '.');

  let cohort: Cohort;
  let clinic: Peer;
  let idp: FakeIdentityProvider;
  let stateDirectory: string;
  let boundary: BoundaryApplied;
  let cloud: string;

  beforeAll(async () => {
    expect(REASON_AT_BOUND).toHaveLength(500);
    expect(NAME_AT_BOUND).toHaveLength(200);

    idp = await startIdentityProvider({ displayName: 'Clinic identity' });
    stateDirectory = mkdtempSync(join(tmpdir(), 'cohort-state-bounds-'));
    cohort = await Cohort.start(['clinic'], {
      policySets: {
        clinic: await policySetNaming({
          organization: 'clinic',
          organizations: [
            { id: 'lab-d', trustDomain: LAB_D },
            { id: 'lab-e', trustDomain: LAB_E },
          ],
        }),
      },
      identityProviders: { clinic: idp.pack },
      oidcClientSecrets: { clinic: 'the-dashboards-secret' },
      stateDirectories: { clinic: stateDirectory },
      stateKeys: { clinic: randomBytes(32).toString('base64') },
    });
    clinic = cohort.peer('clinic');

    /* Five applied generations across the two chains, with the reasons an operator
       would actually type and a display name at the top of its range — the shape
       Laboratory A's claim was in when its private archive stopped being
       obtainable. One session token for the trust chain's three, because that is
       what a console session is and what made the collision reachable (SUP-1445). */
    const page = (await (await get('/internal/console/boundary', await officer())).json()) as ConsoleBoundary;
    boundary = (await (
      await post(
        '/internal/console/boundary/apply',
        {
          slots: page.slots.map((slot) => (slot.id === 'minimum' ? { ...slot, value: '25' } : slot)),
          summaries: summariesOf(page),
          baseGeneration: page.generation ?? 0,
          reason: REASON_AT_BOUND,
        },
        await officer({ name: NAME_AT_BOUND }),
      )
    ).json()) as BoundaryApplied;
    expect(boundary.generation).toBe(1);

    const settings = (await (await get('/internal/console/settings', await officer())).json()) as ConsoleSettings;
    expect(
      (
        await post(
          '/internal/console/settings/apply',
          {
            section: 'organization',
            value: { ...settings.settings.organizationSettings, displayName: 'Clinic, operated' },
            baseGeneration: settings.generation,
            // One character, which is the other end of the same bound.
            reason: 'x',
          },
          await officer({ name: NAME_AT_BOUND }),
        )
      ).status,
    ).toBe(200);

    cloud = (
      (await (await fetch(`${clinic.nodeOrigin}/internal/trust/applied`)).json()) as {
        trust: { roots: { cloud: string }[] };
      }
    ).trust.roots[0]?.cloud as string;

    const session = await officer({ name: NAME_AT_BOUND });
    const changes: { change: object; reason: string }[] = [
      { change: { add: peer(LAB_D, 'lab-d') }, reason: 'Laboratory D joins the cohort' },
      { change: { add: peer(LAB_E, 'lab-e') }, reason: REASON_AT_BOUND },
      {
        change: {
          approve: { hostname: LAB_D, cloudBuild: CLOUD_BUILD, listingVersion: '0.2.3', digest: 'd'.repeat(64) },
        },
        reason: 'x',
      },
    ];
    for (const [index, entry] of changes.entries()) {
      const response = await post(
        '/internal/console/peers/apply',
        { baseGeneration: index, ...entry.change, reason: entry.reason },
        session,
      );
      expect(response.status, entry.reason.slice(0, 40)).toBe(200);
      expect(((await response.json()) as PeersApplied).generation).toBe(index + 1);
    }
  }, 240_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
    if (stateDirectory !== undefined) rmSync(stateDirectory, { recursive: true, force: true });
  });

  const officer = (claims: Record<string, unknown> = {}): Promise<string> =>
    idp.token({ roles: ['officer'], preferredUsername: 'c.officer', ...claims });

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

  const peer = (hostname: string, organization: string) => ({
    hostname,
    organization,
    displayName: organization,
    cloud,
    cloudBuild: CLOUD_BUILD,
  });

  /** The summaries in force, which an apply carries because `@summary` is inside the hashed AST. */
  const summariesOf = (page: ConsoleBoundary): Record<string, string> =>
    Object.fromEntries(
      page.source
        .flatMap((file) => [...file.text.matchAll(/@id\("([^"]+)"\)\s*\n@summary\("((?:[^"\\]|\\.)*)"\)/g)])
        .map((match) => [match[1] as string, (match[2] as string).replace(/\\(["\\])/g, '$1')]),
    );

  const exported = async (includePrivate: boolean): Promise<ConsoleExport> => {
    const response = await get(
      `/internal/console/export${includePrivate ? '?includePrivate=true' : ''}`,
      await officer({ name: NAME_AT_BOUND }),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json()) as ConsoleExport;
  };

  it('serves both halves of a chain with five applied generations behind it', async () => {
    const published = await exported(false);
    expect(published.generations.map((entry) => entry.generation)).toEqual([0, 1, 2]);
    expect(published.trust.map((entry) => entry.generation)).toEqual([0, 1, 2, 3]);
    expect(published.includesPrivate).toBe(false);

    const withPrivate = await exported(true);
    expect(withPrivate.includesPrivate).toBe(true);
    expect(withPrivate.generations.map((entry) => entry.generation)).toEqual([0, 1, 2]);
    expect(withPrivate.trust.map((entry) => entry.generation)).toEqual([0, 1, 2, 3]);
  });

  /**
   * The officer's own words, at each end of the range the archive carries them
   * under, on both chains — the field that is present only here.
   */
  it('carries a boundary reason and a trust reason at each bound, verbatim', async () => {
    const archive = await exported(true);

    expect(archive.generations[1]?.reason).toBe(REASON_AT_BOUND);
    expect(archive.generations[2]?.reason).toBe('x');
    expect(archive.trust[2]?.reason).toBe(REASON_AT_BOUND);
    expect(archive.trust[3]?.reason).toBe('x');
    // And generation 0 is the pack, which nobody gave a reason for.
    expect(archive.generations[0]?.reason).toBeUndefined();
    expect(archive.trust[0]?.reason).toBeUndefined();

    // The published half carries the hash of each and never the text (§2.3).
    const published = await exported(false);
    expect(published.generations.every((entry) => entry.reason === undefined)).toBe(true);
    expect(published.trust.every((entry) => entry.reason === undefined)).toBe(true);
    expect(JSON.stringify(published)).not.toContain(REASON_AT_BOUND);
  });

  /** The display name behind the subject hash, at the top of the range it is carried under. */
  it('carries a display name at its bound, verbatim', async () => {
    const archive = await exported(true);

    expect(Object.values(archive.private?.actors ?? {})).toContainEqual({ displayName: NAME_AT_BOUND });
    expect(JSON.stringify(await exported(false))).not.toContain(NAME_AT_BOUND);
  });

  /**
   * The other half of "the archive can carry it": the write is held to the same
   * bound, where the officer is still looking at the screen they typed it on.
   *
   * A reason over 500 characters is refused by the route, with the field named.
   * A display name over 200 never becomes one — the validator takes the claim a
   * token carried down to the bound before anything writes it — so an apply is not
   * refused over a name the person did not choose, and what the store holds is
   * always a name the archive can carry.
   */
  it('refuses a reason the archive could not carry, and bounds a display name before it is stored', async () => {
    const settings = (await (await get('/internal/console/settings', await officer())).json()) as ConsoleSettings;
    const response = await post(
      '/internal/console/settings/apply',
      {
        section: 'organization',
        value: { ...settings.settings.organizationSettings, displayName: 'Clinic, refused' },
        baseGeneration: settings.generation,
        reason: `${REASON_AT_BOUND}!`,
      },
      await officer(),
    );
    expect(response.status).toBe(400);
    await expect(response.text()).resolves.toContain('reason');

    const longName = `${NAME_AT_BOUND}${' and then some'.repeat(8)}`;
    const trust = (await (await fetch(`${clinic.nodeOrigin}/internal/trust/applied`)).json()) as { generation: number };
    expect(
      (
        await post(
          '/internal/console/peers/apply',
          {
            baseGeneration: trust.generation,
            approve: { hostname: LAB_E, cloudBuild: CLOUD_BUILD, listingVersion: '0.2.3', digest: 'e'.repeat(64) },
            reason: 'Laboratory E is approved for the version the cohort runs',
          },
          await officer({ name: longName }),
        )
      ).status,
    ).toBe(200);

    const archive = await exported(true);
    const names = Object.values(archive.private?.actors ?? {}).map((entry) => entry.displayName);
    expect(names).toContain(longName.slice(0, 200));
    expect(names.every((name) => name.length >= 1 && name.length <= 200)).toBe(true);
  });

  /**
   * An archive this deployment cannot assemble, which is the answer SUP-1449 is
   * about.
   *
   * Last, because both cases rewrite the claim this suite's node is running on.
   * §3.2 says in so many words what the sealed envelope does not defend: a host
   * operator can delete a file on the volume and can rewrite one, and the chain is
   * read off that volume every time an archive is taken. Both used to arrive at the
   * officer as `500 Internal server error` with nothing on it.
   */
  describe('an archive this deployment cannot assemble', () => {
    const claim = (): string => join(stateDirectory, 'v1');

    it('names the private store as the part that failed, and keeps serving the published archive', async () => {
      /* One token envelope of the private store, rewritten with bytes that are not
         an envelope — a host operator's one move on a file it cannot read. The
         store is only ever read with `?includePrivate=true`, so the published
         archive is unaffected, and saying which of the two is the point of the
         answer. */
      const generation = join(claim(), 'private', 'trust-tokens', '1');
      const file = readdirSync(generation)[0] as string;
      writeFileSync(join(generation, file), 'not an envelope\n', 'utf8');

      const response = await get('/internal/console/export?includePrivate=true', await officer());
      expect(response.status).toBe(500);
      const body = (await response.json()) as { status?: string; field?: string; reason?: string };
      expect(body.status).toBe('archive-failed');
      expect(body.field).toBe('private');
      expect(body.reason).toMatch(/private store/);
      // The sentence's own promise, asserted rather than written: the half it
      // points the officer at is there.
      expect(body.reason).toMatch(/the published archive does not read it at all/);
      expect((await exported(false)).includesPrivate).toBe(false);
    });

    it('names the chain as the part that failed when a generation is gone from the volume', async () => {
      rmSync(join(claim(), 'applied', '1.json'));

      const response = await get('/internal/console/export', await officer());
      expect(response.status).toBe(500);
      const body = (await response.json()) as { status?: string; field?: string; reason?: string };
      expect(body.status).toBe('archive-failed');
      expect(body.field).toBe('generations');
      expect(body.reason).toMatch(/nothing applied has been lost/);
      // And never Nest's own, which is what this issue was.
      expect(body.reason).not.toBe('Internal server error');
    });
  });
});
