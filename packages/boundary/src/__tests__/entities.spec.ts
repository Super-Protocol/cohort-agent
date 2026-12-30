import { beforeAll, describe, expect, it } from 'vitest';

import { peerRoleOf } from '../entities.js';
import { loadBoundary, ORGANIZATIONS, readPack } from './fixtures.js';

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
