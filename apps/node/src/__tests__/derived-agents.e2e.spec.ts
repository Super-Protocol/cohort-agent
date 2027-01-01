import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AGENT_TYPE, agentSpiffeId, entityKey } from '@cohort-agent/boundary';
import type { PeersApplied } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG } from '../config/node-config.js';
import { RECEIPTS } from '../receipts/receipts.port.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';
import { AppliedTrustService } from '../state/applied-trust.service.js';
import { OrganizationStateService } from '../state/organization-state.service.js';
import { type FakeIdentityProvider, startIdentityProvider } from '../testing/identity-provider.js';
import { CLINIC_PROPOSAL, Cohort, type Peer } from '../testing/index.js';

/**
 * A version approved on the console takes effect, and survives a restart with no
 * re-signed entity store (SUP-1428).
 *
 * This is the claim the whole change exists for. Before it, `trust.approvedDigests`
 * and the agent entities were two statements about the same version inside one
 * officer-signed pack: approving a version on the console moved the first and left
 * the second, so the peer passed the digest check and was then refused at the Cedar
 * pre-check as a principal nobody had described. The console's *approve a version*
 * was inert until somebody re-signed an entity store out of band, and a listing
 * re-pin stranded the store the other way round — which is what cost the recording
 * stand an evening on `0.2.1` (SUP-1417).
 *
 * Laboratory C is the storyboard's own patched deployment: valid, fresh,
 * hardware-bound evidence for a digest the Clinic's officer never approved. So the
 * approve is a real approve of a real version, and the revoke puts it back where
 * the storyboard needs it.
 *
 * The restart is the half a unit test cannot reach. The Clinic is brought up again
 * on the same sealed claim with the same pack — the same `entities.json`, byte for
 * byte, under the same officer signature — and the agent has to be there again,
 * derived from the applied trust generation the chain carries.
 */
describe('a version approved on the console, across a restart', () => {
  let cohort: Cohort;
  let clinic: Peer;
  let labC: Peer;
  let idp: FakeIdentityProvider;
  let stateDirectory: string;
  let stateKey: string;
  /** What Laboratory C actually attests to: the patched version nobody approved. */
  let patched: string;
  /** The id of the agent the approval means, which no signed store names. */
  let derived: string;
  /** The meaning hash and the signed store's hash before anything was approved. */
  let before: { policy: string; signed: string };

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Clinic identity' });
    stateDirectory = mkdtempSync(join(tmpdir(), 'cohort-state-clinic-'));
    stateKey = randomBytes(32).toString('base64');
    cohort = await start();
    patched = labC.fake.evidenceDigestHex;
    derived = agentSpiffeId({ trustDomain: labC.hostname, component: 'node', evidenceDigest: patched });
    before = { policy: clinic.boundary.policyHash, signed: signedStore().hash };
  }, 180_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  async function start(): Promise<Cohort> {
    const run = await Cohort.start(['clinic', 'lab-c'], {
      identityProviders: { clinic: idp.pack },
      oidcClientSecrets: { clinic: 'the-dashboards-secret' },
      stateDirectories: { clinic: stateDirectory },
      stateKeys: { clinic: stateKey },
    });
    clinic = run.peer('clinic');
    labC = run.peer('lab-c');
    return run;
  }

  /** The store the officer signed, which is what a generation carries. */
  const signedStore = () => clinic.node.get(OrganizationStateService).inForce.entities;
  /** The set the engine evaluates against: the signed store plus the derived agents. */
  const evaluated = () => clinic.node.get(BoundaryService).engine.entityStore;
  const agentsOf = (entities: readonly unknown[]): string[] =>
    entities
      .map((entity) => entityKey(entity as never))
      .filter((key) => key.startsWith(`${AGENT_TYPE}::`))
      .sort();

  const officer = (): Promise<string> => idp.token({ roles: ['officer'], preferredUsername: 'c.officer' });

  const apply = async (body: unknown): Promise<PeersApplied> => {
    const response = await fetch(`${clinic.nodeOrigin}/internal/console/peers/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await officer()}` },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as PeersApplied;
  };

  const askLabC = () =>
    clinic.handshake.initiate({
      peerOrganization: 'lab-c',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });

  it('starts with no agent for the version Laboratory C runs, and BLOCKS it', async () => {
    expect(agentsOf(signedStore().entities)).toEqual([]);
    expect(agentsOf(evaluated().entities)).not.toContain(`${AGENT_TYPE}::"${derived}"`);
    await expect(askLabC()).resolves.toMatchObject({ outcome: 'BLOCKED' });
  });

  it('derives the agent the moment the officer approves the version, with the store untouched', async () => {
    const applied = await apply({
      baseGeneration: 0,
      approve: { hostname: labC.hostname, cloudBuild: 'api-6d36444', listingVersion: 'v0.2.0', digest: patched },
      reason: 'Laboratory C has published the patched build and its evidence was inspected',
    });
    expect(applied.generation).toBe(1);

    expect(agentsOf(evaluated().entities)).toContain(`${AGENT_TYPE}::"${derived}"`);
    // The officer signed nothing here. The boundary did not move either: approving
    // a version is a change to who may ask, and the meaning hash a peer sees at the
    // next handshake is where it was.
    expect(signedStore().hash).toBe(before.signed);
    expect(agentsOf(signedStore().entities)).toEqual([]);
    expect(clinic.boundary.policyHash).toBe(before.policy);
  });

  it('admits the peer running it, which is what the approval was for', async () => {
    await expect(askLabC()).resolves.toMatchObject({ outcome: 'ADMITTED' });
  });

  /**
   * What the next start does, on this node's own applied state.
   *
   * A second `BoundaryService` over the very services the running node holds,
   * initialised the way a start initialises it: it reads the generation in force
   * from `OrganizationStateService` — the signed store, byte for byte as the
   * officer signed it — and the approvals from the applied trust chain, and it has
   * to arrive at the same agent. Nothing here is a stand-in; `onModuleInit` is the
   * production path and this is the object a restart would construct.
   *
   * **Not a process restart, and the harness is why.** `Cohort.start` mints fresh
   * attestation roots for every run and re-signs the packs with them, so the trust
   * section a second run is mounted with is a different document and its chain is
   * legitimately re-anchored — which is `AppliedTrustService`'s `pack.superseded`
   * path working, not this failing. The process-restart half of the acceptance is
   * the stand's to show, and it is the same two reads this makes.
   */
  it('is what the next start derives, from the chain and not from a re-signed store', async () => {
    const started = new BoundaryService(
      clinic.node.get(NODE_CONFIG),
      clinic.node.get(RECEIPTS),
      clinic.node.get(SessionRecorders),
      clinic.node.get(OrganizationStateService),
      clinic.node.get(AppliedTrustService),
    );
    await started.onModuleInit();

    expect(agentsOf(started.engine.entityStore.entities)).toEqual(agentsOf(evaluated().entities));
    expect(agentsOf(started.engine.entityStore.entities)).toContain(`${AGENT_TYPE}::"${derived}"`);
    // The officer signed nothing between the approve and this start.
    expect(signedStore().hash).toBe(before.signed);
    expect(started.policyHash).toBe(before.policy);
  });

  /**
   * Revoking the last approved digest of a hostname removes its agent. The next
   * handshake therefore reaches the digest stage and is BLOCKED there with the
   * version it is running in the span — the one outcome ADR-010 §4.2 promises, and
   * not an ERROR at a pre-check about a principal nobody described.
   */
  it('takes the agent away again on a revoke, and the peer is BLOCKED at the digest step', async () => {
    const policyHash = clinic.boundary.policyHash;
    await apply({
      baseGeneration: 1,
      revoke: { hostname: labC.hostname },
      reason: 'the patched build is withdrawn',
    });

    expect(agentsOf(evaluated().entities)).not.toContain(`${AGENT_TYPE}::"${derived}"`);
    // The boundary did not move: a revoke is a change to who may ask.
    expect(clinic.boundary.policyHash).toBe(policyHash);

    const decision = await askLabC();
    expect(decision.outcome).toBe('BLOCKED');
    expect(decision.reason).toContain('digest');
  });
});
