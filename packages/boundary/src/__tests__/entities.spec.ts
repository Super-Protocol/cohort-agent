import { beforeAll, describe, expect, it } from 'vitest';

import { missingAgentEntities, peerRoleOf } from '../entities.js';
import { exchangeRequest, loadBoundary, ORGANIZATIONS, readPack } from './fixtures.js';

/**
 * What an organization's own signed entity set says about its approved peers.
 *
 * The roles here are not a convenience: they are what lets a node name a
 * laboratory before it has spoken to one, which is the whole of the Session
 * Room's opening act (SUP-1352). They are read off the committed `entities.json`
 * files, each of them one of the files the policy set's signed manifest hashes,
 * so a role that disappeared from a pack would fail here rather than on a screen.
 */
describe('the roles the committed entity sets give approved peers', () => {
  let clinic: Awaited<ReturnType<typeof loadBoundary>>;

  beforeAll(async () => {
    clinic = await loadBoundary('clinic');
  });

  it('names the three laboratories and the sponsor of the storyboard', () => {
    const store = clinic.entityStore;
    expect(peerRoleOf(store, 'lab-a.conf-apps.superprotocol.dev')).toBe('laboratory');
    expect(peerRoleOf(store, 'lab-b.conf-apps.superprotocol.dev')).toBe('laboratory');
    expect(peerRoleOf(store, 'lab-c.conf-apps.superprotocol.dev')).toBe('laboratory');
    expect(peerRoleOf(store, 'pharma.conf-apps.superprotocol.dev')).toBe('sponsor');
    // Its own agent is in the set too, with the role its pack's boundary carries.
    expect(peerRoleOf(store, 'clinic.conf-apps.superprotocol.dev')).toBe('clinic');
  });

  it('says nothing about a trust domain the officer never approved', () => {
    expect(peerRoleOf(clinic.entityStore, 'lab-d.conf-apps.superprotocol.dev')).toBeUndefined();
    expect(peerRoleOf(clinic.entityStore, '')).toBeUndefined();
  });

  /**
   * Two signed documents describe the same peer — the pack names it, the entity
   * set says what it is — and a surface drawn from both depends on them agreeing.
   * A pack entry with no entity behind it would reach a screen as a peer with no
   * role, which is drawn nowhere.
   */
  it('gives every peer of every committed pack a role', async () => {
    for (const organization of ORGANIZATIONS) {
      const engine = await loadBoundary(organization);
      for (const peer of readPack(organization).trust.peers) {
        expect(peerRoleOf(engine.entityStore, peer.hostname), `${organization} → ${peer.hostname}`).toEqual(
          expect.stringMatching(/^(sponsor|clinic|laboratory)$/),
        );
      }
    }
  });
});

/**
 * The join between the two halves of one signed pack (SUP-1417).
 *
 * The trust section approves a digest for a host; the entity store says who the
 * agent at that host is; and the id that joins them embeds the first twelve hex
 * of the digest. Nothing used to hold the two to each other, so a listing re-pin
 * moved the first and left the second — and every exchange on the recording
 * stand was refused at the pre-check as an unknown principal, after the four
 * checks had passed.
 */
describe('the approved agents an entity store does not name', () => {
  it('finds nothing in a committed pack, whose two halves agree', async () => {
    for (const organization of ORGANIZATIONS) {
      const engine = await loadBoundary(organization);
      const pack = readPack(organization);
      const peers = new Set(pack.trust.peers.map((peer) => peer.hostname));
      /* The peers' approvals and this organization's own agent, which is built from
         the version it runs rather than from its own entry in the approvals: a pack
         records a digest for its own host too, and Laboratory C of the storyboard
         deliberately attests a version its own pack does not approve. */
      const required = (pack.trust.approvedDigests as { hostname: string; digest: string }[])
        .filter((approved) => peers.has(approved.hostname))
        .concat({
          hostname: `${organization}.conf-apps.superprotocol.dev`,
          digest: pack.trust.boundary.evidenceDigest,
        });
      expect(missingAgentEntities(engine.entityStore, required), organization).toEqual([]);
    }
  });

  /**
   * The recording stand's own failure, in one assertion: the listing was re-pinned
   * to `0.2.1`, the trust section took the new digest and `entities.json` kept the
   * one before it.
   */
  it('names the agent of a digest the store describes at another version', async () => {
    const engine = await loadBoundary('pharma');
    const repinned = [
      {
        hostname: 'pharma.conf-apps.superprotocol.dev',
        digest: '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47',
      },
      {
        hostname: 'clinic.conf-apps.superprotocol.dev',
        digest: '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47',
      },
    ];
    expect(missingAgentEntities(engine.entityStore, repinned)).toEqual([
      'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/6bb70cdfa027',
      'spiffe://pharma.conf-apps.superprotocol.dev/cohort-agent/node/6bb70cdfa027',
    ]);
  });

  it('reports one id once, however many approvals name it', async () => {
    const engine = await loadBoundary('pharma');
    const digest = '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47';
    const twice = [
      { hostname: 'clinic.conf-apps.superprotocol.dev', digest },
      { hostname: 'clinic.conf-apps.superprotocol.dev', digest },
    ];
    expect(missingAgentEntities(engine.entityStore, twice)).toHaveLength(1);
  });

  /**
   * The principal the engine refuses is the one this function reports missing.
   * Two derivations of the same id — one here, one in the pre-check — would be
   * the mistake this check exists to catch, in another file.
   */
  it('reports exactly the principal the engine then refuses', async () => {
    const engine = await loadBoundary('clinic');
    const digest = '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47';
    const [missing] = missingAgentEntities(engine.entityStore, [
      { hostname: 'clinic.conf-apps.superprotocol.dev', digest },
    ]);
    const request = exchangeRequest();
    await expect(
      engine.evaluate({
        request: {
          ...request,
          subject: { ...request.subject, id: missing as string },
        },
        side: 'responder',
        round: 0,
      }),
    ).rejects.toThrow(`the principal Cohort::Agent::"${missing}" is not in this organization's entity store`);
  });
});
