import { beforeAll, describe, expect, it } from 'vitest';

import {
  AGENT_TYPE,
  agentSpiffeId,
  approvedWithoutOrganization,
  buildStore,
  derivedAgents,
  entityKey,
  evaluatedStore,
  peerRoleOf,
} from '../entities.js';
import { approvalsOf, exchangeRequest, loadBoundary, loadSignedStore, ORGANIZATIONS, readPack } from './fixtures.js';

/**
 * What an organization's own signed pack says about its approved peers.
 *
 * The roles here are not a convenience: they are what lets a node name a
 * laboratory before it has spoken to one, which is the whole of the Session
 * Room's opening act (SUP-1352). Since SUP-1428 they are read off
 * `trust.peers[].role` — under the officer's signature, beside `boundary.role`,
 * which is the same statement about this deployment — and land on the agents the
 * node derives, so a role that disappeared from a pack would fail here rather
 * than on a screen.
 */
describe('the roles the committed packs give approved peers', () => {
  let clinic: Awaited<ReturnType<typeof loadBoundary>>;

  beforeAll(async () => {
    clinic = await loadBoundary('clinic');
  });

  it('names the three laboratories and the sponsor of the storyboard', () => {
    expect(peerRoleOf(clinic.entityStore, 'lab-a.conf-apps.superprotocol.dev')).toBe('laboratory');
    expect(peerRoleOf(clinic.entityStore, 'lab-b.conf-apps.superprotocol.dev')).toBe('laboratory');
    expect(peerRoleOf(clinic.entityStore, 'lab-c.conf-apps.superprotocol.dev')).toBe('laboratory');
    expect(peerRoleOf(clinic.entityStore, 'pharma.conf-apps.superprotocol.dev')).toBe('sponsor');
    // Its own agent is in the set too, with the role its pack's boundary carries.
    expect(peerRoleOf(clinic.entityStore, 'clinic.conf-apps.superprotocol.dev')).toBe('clinic');
  });

  it('says nothing about a trust domain the officer never approved', () => {
    expect(peerRoleOf(clinic.entityStore, 'lab-d.conf-apps.superprotocol.dev')).toBeUndefined();
    expect(peerRoleOf(clinic.entityStore, '')).toBeUndefined();
  });

  /**
   * Two signed documents describe the same peer — the pack names it, the entity
   * set says what it is — and a surface drawn from both depends on them agreeing.
   * A pack entry with no organization behind it would reach a screen as a peer
   * with no role, which is drawn nowhere, and would get no derived agent at all.
   */
  it('gives every peer of every committed pack a role', async () => {
    for (const organization of ORGANIZATIONS) {
      const engine = await loadBoundary(organization);
      for (const peer of readPack(organization).trust.peers) {
        expect(peer.role, `${organization} → ${peer.hostname}`).toEqual(
          expect.stringMatching(/^(sponsor|clinic|laboratory)$/),
        );
        expect(peerRoleOf(engine.entityStore, peer.hostname), `${organization} → ${peer.hostname}`).toBe(peer.role);
      }
    }
  });
});

/**
 * The committed entity stores carry no agent entries (SUP-1428).
 *
 * The half a re-pin used to break. A `Cohort::Agent` id embeds the first twelve
 * hex of a deployment digest, so an entity store that restated one was a second
 * statement about a fact the trust section already carried — and the recording
 * stand proved what happens when the two come apart: the pack verifies, the node
 * starts, the four checks pass, and every exchange is refused at the Cedar
 * pre-check as a principal nobody described.
 */
describe('the committed entity stores', () => {
  it('name no agent at all', async () => {
    for (const organization of ORGANIZATIONS) {
      const signed = await loadSignedStore(organization);
      expect(
        signed.entities.map((entity) => entityKey(entity)).filter((key) => key.startsWith(`${AGENT_TYPE}::`)),
        organization,
      ).toEqual([]);
    }
  });

  /**
   * And a set that still does is refused by name, rather than colliding with its
   * own derived agent inside `buildStore`: the two statements are the pair this
   * change exists to remove, and the one thing that repairs it — a re-signed
   * `entities.json` with the agents taken out — is what the message says.
   */
  it('are the only ones an evaluated set can be built from', async () => {
    const signed = await loadSignedStore('clinic');
    const withAnAgent = await buildStore([
      ...signed.entities,
      {
        uid: {
          type: AGENT_TYPE,
          id: agentSpiffeId({
            trustDomain: 'clinic.conf-apps.superprotocol.dev',
            component: 'node',
            evidenceDigest: 'a'.repeat(64),
          }),
        },
        attrs: { role: 'clinic', deploymentDigest: 'a'.repeat(64) },
        parents: [],
      },
    ] as never);

    await expect(evaluatedStore(withAnAgent, approvalsOf('clinic'))).rejects.toThrow(
      'since SUP-1428 the agents are derived from the approved digests and the signed store must name none',
    );
  });

  it('name an organization for every host their pack approves a version for', async () => {
    for (const organization of ORGANIZATIONS) {
      const signed = await loadSignedStore(organization);
      expect(approvedWithoutOrganization(signed, approvalsOf(organization)), organization).toEqual([]);
    }
  });
});

/**
 * The set a decision is taken against, built from a pack (SUP-1428).
 *
 * One `Cohort::Agent` per approved `(hostname, digest)`, with the role and the
 * Cedar parent of the organization entry the officer signed and the digest of the
 * approval. This is what makes `agentSpiffeId`'s own documented claim true — "the
 * principal of an incoming request is always an entity the pack already
 * describes" — rather than a property two files had to be kept in step for.
 */
describe('the agents an approved trust section means', () => {
  it('derives one agent per approved version of a committed pack', async () => {
    const signed = await loadSignedStore('clinic');
    const approvals = approvalsOf('clinic');
    const agents = derivedAgents(signed, approvals);
    const pack = readPack('clinic');
    expect(agents).toHaveLength(new Set(approvals.map((approval) => approval.hostname)).size);
    for (const agent of agents) {
      expect(agent.attrs.role).toEqual(expect.stringMatching(/^(sponsor|clinic|laboratory)$/));
      expect(agent.parents).toHaveLength(1);
    }
    expect(agents.map((agent) => entityKey(agent))).toContain(
      `${AGENT_TYPE}::"${agentSpiffeId({
        trustDomain: 'lab-a.conf-apps.superprotocol.dev',
        component: 'node',
        evidenceDigest: pack.trust.boundary.evidenceDigest,
      })}"`,
    );
  });

  /**
   * The storyboard's own case. Laboratory C attests a version nobody approved, so
   * its own pack approves one digest for its own host and its deployment runs
   * another — and both agents exist, because the node is the principal of every
   * exchange it requests and is held to the version it actually runs.
   */
  it('derives this node under the version it runs as well as the one it approves', async () => {
    const signed = await loadSignedStore('lab-c');
    const pack = readPack('lab-c');
    const own = 'lab-c.conf-apps.superprotocol.dev';
    const approvedForItself = (pack.trust.approvedDigests as { hostname: string; digest: string }[]).find(
      (entry) => entry.hostname === own,
    );
    const ids = derivedAgents(signed, approvalsOf('lab-c')).map((agent) => entityKey(agent));
    expect(ids).toContain(
      `${AGENT_TYPE}::"${agentSpiffeId({ trustDomain: own, component: 'node', evidenceDigest: pack.trust.boundary.evidenceDigest })}"`,
    );
    expect(ids).toContain(
      `${AGENT_TYPE}::"${agentSpiffeId({ trustDomain: own, component: 'node', evidenceDigest: approvedForItself?.digest as string })}"`,
    );
  });

  /**
   * The re-pin that stranded the recording stand, as it behaves now: every digest
   * moves, the entity store is untouched, and the derived agents are the new ones.
   * No re-signed policy set, no refusal.
   */
  it('follows a re-pin that moves every digest, with the store untouched', async () => {
    const signed = await loadSignedStore('pharma');
    const repinned = '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47';
    const ids = derivedAgents(
      signed,
      approvalsOf('pharma').map((approval) => ({ ...approval, digest: repinned })),
    ).map((agent) => entityKey(agent));
    expect(ids).toContain(
      `${AGENT_TYPE}::"spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/6bb70cdfa027"`,
    );
    expect(ids.every((id) => id.endsWith('/6bb70cdfa027"'))).toBe(true);
  });

  it('derives one agent however many approvals name the same version', async () => {
    const signed = await loadSignedStore('pharma');
    const digest = '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47';
    const twice = [
      { hostname: 'clinic.conf-apps.superprotocol.dev', digest, role: 'clinic' },
      { hostname: 'clinic.conf-apps.superprotocol.dev', digest, role: 'clinic' },
    ];
    expect(derivedAgents(signed, twice)).toHaveLength(1);
  });

  /**
   * An approved host the officer never named. Nothing is invented for it — a role
   * is not a value to default (SUP-1352) — so it gets no agent, and the refusal is
   * reported by name rather than met one handshake at a time.
   */
  it('derives nothing for an approved host with no organization entry', async () => {
    const signed = await loadSignedStore('clinic');
    const stranger = [
      {
        hostname: 'lab-d.conf-apps.superprotocol.dev',
        digest: '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47',
        role: 'laboratory',
      },
    ];
    expect(derivedAgents(signed, stranger)).toEqual([]);
    expect(approvedWithoutOrganization(signed, stranger)).toEqual(['lab-d.conf-apps.superprotocol.dev']);
  });

  /**
   * The principal the engine refuses is the one no approval derives. Two
   * derivations of the same id — one here, one in the pre-check — would be the
   * mistake this check exists to catch, in another file.
   */
  it('leaves the engine refusing exactly the version nobody approved', async () => {
    const engine = await loadBoundary('clinic');
    const unapproved = agentSpiffeId({
      trustDomain: 'clinic.conf-apps.superprotocol.dev',
      component: 'node',
      evidenceDigest: '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47',
    });
    const request = exchangeRequest();
    await expect(
      engine.evaluate({
        request: { ...request, subject: { ...request.subject, id: unapproved } },
        side: 'responder',
        round: 0,
      }),
    ).rejects.toThrow(`the principal Cohort::Agent::"${unapproved}" is not in this organization's entity store`);
  });
});
