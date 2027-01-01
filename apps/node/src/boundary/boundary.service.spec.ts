import { buildStore, type EntityStore, type PolicySet } from '@cohort-agent/boundary';
import { describe, expect, it } from 'vitest';

import type { NodeConfig } from '../config/node-config.js';
import type { NodeReceipts } from '../receipts/receipts.port.js';
import type { SessionRecorders } from '../receipts/session-recorders.service.js';
import type { OrganizationStateService } from '../state/organization-state.service.js';
import { BoundaryService } from './boundary.service.js';

/**
 * The start-up check that holds the two halves of one signed pack to each other
 * (SUP-1417).
 *
 * The trust section approves a digest for a host; `entities.json` says who the
 * agent at that host is; and the id that joins them embeds the first twelve hex
 * of the digest. On the recording stand the listing was re-pinned to `0.2.1`, the
 * trust sections took the new digest and the entity stores kept the one before
 * it — and every exchange was refused at the Cedar pre-check as an unknown
 * principal, after the four checks had passed, for an hour and a half.
 *
 * Constructed directly rather than through a `Cohort`: what is under test is a
 * pack nothing in the repository can produce any more, so there is no fixture
 * deployment to bring up, and the check runs before anything else in
 * `onModuleInit` touches the engine.
 */
describe('a node whose entity store does not name its own agent', () => {
  const OWN = 'pharma.conf-apps.superprotocol.dev';
  const PACKED = '45ef61b522120f996faeeacf7f8308650dbd39b27acbce1a116da63f72868942';
  const REPINNED = '6bb70cdfa027212b03fffda4103a8ece639ea98a644445bac0758561e14f4e47';

  async function serviceOn(args: {
    evidenceDigest: string;
    entityDigest: string;
    approvals?: { hostname: string; digest: string }[];
  }): Promise<BoundaryService> {
    const entities = await buildStore([
      {
        uid: { type: 'Cohort::Agent', id: `spiffe://${OWN}/cohort-agent/node/${args.entityDigest.slice(0, 12)}` },
        attrs: { role: 'sponsor', deploymentDigest: args.entityDigest },
        parents: [{ type: 'Cohort::Organization', id: 'pharma' }],
      },
      { uid: { type: 'Cohort::Organization', id: 'pharma' }, attrs: { trustDomain: OWN }, parents: [] },
    ] as never);

    const set = {
      hash: 'sha256/set',
      signerKid: 'officer',
      cedarLangVersion: '4.7',
      manifest: { version: '0.1.0' },
    } as unknown as PolicySet;

    const config = {
      organization: 'pharma',
      hostname: OWN,
      boundary: { evidenceDigest: args.evidenceDigest },
      trust: { approvals: args.approvals ?? [] },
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

    return new BoundaryService(config, receipts, recorders, state);
  }

  it('refuses to start, naming the principal every exchange would be refused on', async () => {
    const service = await serviceOn({ evidenceDigest: REPINNED, entityDigest: PACKED });

    await expect(service.onModuleInit()).rejects.toThrow(
      `the entity store of pharma does not name this node's own agent spiffe://${OWN}/cohort-agent/node/6bb70cdfa027`,
    );
  });

  it('starts when the two halves name the same version', async () => {
    const service = await serviceOn({ evidenceDigest: PACKED, entityDigest: PACKED });

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(service.policyHash).toBe('sha256/set');
  });

  /**
   * A peer at a version nobody described breaks that peer alone, and an officer
   * approving a new version through the console reaches it legitimately — the
   * approval changes the applied trust and never the entity store. Refusing to
   * start on it would turn that approval into an outage at the next restart.
   */
  it('starts, and does not refuse, when it is a peer the store does not name', async () => {
    const service = await serviceOn({
      evidenceDigest: PACKED,
      entityDigest: PACKED,
      approvals: [{ hostname: 'clinic.conf-apps.superprotocol.dev', digest: REPINNED }],
    });

    await expect(service.onModuleInit()).resolves.toBeUndefined();
  });
});
