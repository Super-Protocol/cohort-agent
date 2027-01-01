import { AGENT_TYPE, buildStore, type EntityStore, entityKey, type PolicySet } from '@cohort-agent/boundary';
import { describe, expect, it } from 'vitest';

import type { NodeConfig } from '../config/node-config.js';
import type { NodeReceipts } from '../receipts/receipts.port.js';
import type { SessionRecorders } from '../receipts/session-recorders.service.js';
import type { AppliedTrustService } from '../state/applied-trust.service.js';
import type { OrganizationStateService } from '../state/organization-state.service.js';
import { BoundaryService } from './boundary.service.js';

/**
 * The set the engine is built on, and the one thing a pack still has to say about
 * it (SUP-1417, reduced by SUP-1428).
 *
 * The digests are no longer restated in `entities.json` — the node derives one
 * `Cohort::Agent` per approved `(hostname, digest)` — so the pair that stranded
 * the recording stand on listing `0.2.1` cannot come apart. What is left is the
 * half only the officer can say: an approved trust domain needs a
 * `Cohort::Organization` entry, because the derived agent takes its role and its
 * Cedar parent from there.
 *
 * Constructed directly rather than through a `Cohort`: the check runs before
 * anything else in `onModuleInit` touches the engine, and a fixture deployment
 * would be a deployment brought up to observe one throw.
 */
describe('the evaluated set a node starts on', () => {
  const OWN = 'pharma.conf-apps.superprotocol.dev';
  const PEER = 'clinic.conf-apps.superprotocol.dev';
  const PACKED = '45ef61b522120f996faeeacf7f8308650dbd39b27acbce1a116da63f72868942';
  const REPINNED = '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47';

  async function serviceOn(args: {
    evidenceDigest: string;
    organizations?: { id: string; trustDomain: string }[];
    approvals?: { hostname: string; digest: string }[];
  }): Promise<BoundaryService> {
    const organizations = args.organizations ?? [
      { id: 'pharma', trustDomain: OWN },
      { id: 'clinic', trustDomain: PEER },
    ];
    const entities = await buildStore(
      organizations.map((organization) => ({
        uid: { type: 'Cohort::Organization', id: organization.id },
        attrs: { trustDomain: organization.trustDomain },
        parents: [],
      })) as never,
    );

    const set = {
      hash: 'sha256/set',
      signerKid: 'officer',
      cedarLangVersion: '4.7',
      manifest: { version: '0.1.0' },
    } as unknown as PolicySet;

    const config = {
      organization: 'pharma',
      hostname: OWN,
      boundary: { evidenceDigest: args.evidenceDigest, role: 'sponsor' },
      trust: {
        approvals: args.approvals ?? [],
        peers: [{ hostname: PEER, organization: 'clinic', role: 'clinic' }],
      },
    } as unknown as NodeConfig;

    const receipts = { emit: () => undefined } as unknown as NodeReceipts;
    const recorders = {
      recordPolicySet: async () => undefined,
      recordProvenance: async () => undefined,
    } as unknown as SessionRecorders;
    const state = {
      inForce: { set, entities: entities as EntityStore, generation: 0, durable: false },
      records: [],
    } as unknown as OrganizationStateService;
    const trust = { ensure: async () => undefined } as unknown as AppliedTrustService;

    return new BoundaryService(config, receipts, recorders, state, trust);
  }

  const agentsOf = (service: BoundaryService): string[] =>
    service.engine.entityStore.entities
      .map((entity) => entityKey(entity))
      .filter((key) => key.startsWith(`${AGENT_TYPE}::`))
      .sort();

  it('derives this node under the version it runs, whatever the store says', async () => {
    const service = await serviceOn({ evidenceDigest: REPINNED });

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(service.policyHash).toBe('sha256/set');
    expect(agentsOf(service)).toEqual([`${AGENT_TYPE}::"spiffe://${OWN}/cohort-agent/node/6bb70cdfa027"`]);
  });

  /**
   * The state the console reaches and SUP-1417 could not: an officer approves a
   * version for a peer, the node restarts, and the agent is there with no
   * re-signed entity store behind it.
   */
  it('derives an approved peer at the version the trust in force approves', async () => {
    const service = await serviceOn({
      evidenceDigest: PACKED,
      approvals: [{ hostname: PEER, digest: REPINNED }],
    });

    await service.onModuleInit();
    expect(agentsOf(service)).toEqual([
      `${AGENT_TYPE}::"spiffe://${PEER}/cohort-agent/node/6bb70cdfa027"`,
      `${AGENT_TYPE}::"spiffe://${OWN}/cohort-agent/node/45ef61b52212"`,
    ]);
  });

  it('refuses to start when the store names no organization for an approved peer', async () => {
    const service = await serviceOn({
      evidenceDigest: PACKED,
      organizations: [{ id: 'pharma', trustDomain: OWN }],
      approvals: [{ hostname: PEER, digest: PACKED }],
    });

    await expect(service.onModuleInit()).rejects.toThrow(
      `the entity store of pharma names no Cohort::Organization for ${PEER}, which this organization approves a version for`,
    );
  });

  it('refuses to start when the store names no organization for this node itself', async () => {
    const service = await serviceOn({
      evidenceDigest: PACKED,
      organizations: [{ id: 'clinic', trustDomain: PEER }],
    });

    await expect(service.onModuleInit()).rejects.toThrow(
      `the entity store of pharma names no Cohort::Organization for ${OWN}`,
    );
  });

  /**
   * `reviseApprovals` is what the peers apply path calls after the section it
   * signed is in force. The boundary does not move, so the meaning hash stays
   * where it was and only the derived agents change — an approve adds one, and a
   * revoke of the last digest of a host removes its agent entirely.
   */
  it('revises the derived agents on an applied approve and revoke', async () => {
    const approvals: { hostname: string; digest: string }[] = [];
    const service = await serviceOn({ evidenceDigest: PACKED, approvals });
    await service.onModuleInit();
    const before = service.policyHash;

    approvals.push({ hostname: PEER, digest: REPINNED });
    await service.reviseApprovals();
    expect(agentsOf(service)).toContain(`${AGENT_TYPE}::"spiffe://${PEER}/cohort-agent/node/6bb70cdfa027"`);
    expect(service.policyHash).toBe(before);

    approvals.length = 0;
    await service.reviseApprovals();
    expect(agentsOf(service)).toEqual([`${AGENT_TYPE}::"spiffe://${OWN}/cohort-agent/node/45ef61b52212"`]);
  });
});
