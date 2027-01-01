import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  generateNodeKey,
  importPublicKey,
  type JsonValue,
  jcs,
  type NodeKey,
  type PackTrust,
  TrustStore,
} from '@cohort-agent/peer-attestation';
import { buildPack } from '@cohort-agent/peer-attestation/testing';
import { SPAN } from '@cohort-agent/receipts';
import type { PublishedTrustChain, SignedTrustRecord } from '@cohort-agent/schemas';
import { CompactSign } from 'jose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clinicConfig } from '../../agent/__tests__/clinic-config.js';
import type { SessionRecorders } from '../../receipts/session-recorders.service.js';
import { AppliedTrustService } from '../applied-trust.service.js';
import type { LedgerService } from '../ledger.service.js';
import { SealedState } from '../sealed-state.js';
import type { SigningKeyService } from '../signing-key.service.js';
import { STATE_VERSION } from '../signing-key.service.js';

/**
 * A claim that holds a chain a re-signed pack superseded (SUP-1458).
 *
 * A rollout re-signs each organization's pack twice and the second pass keeps the
 * claim, so a node starts on a pack whose trust section is not the one its
 * generation 0 was built from. That is a deliberate reset and wins: the old chain
 * is archived under `superseded/<stamp>/` and a new generation 0 is built from the
 * new pack (ADR-010 §3.4). What it used to leave behind was a published chain
 * beginning at the new pack and nothing at all about the one the node had been
 * running — while the receipts of that lifetime stay published, and a session store
 * re-opened at every start keeps its sections. The node's own opening act is such
 * a store, and its archived trust section became unloadable the moment a round's
 * second pass landed.
 *
 * What is asserted here is the node's half: both chains are read, both are verified
 * the way the live one is, and both are published.
 *
 * The officer keys, the packs, the signing key and the sealed envelopes are real.
 * The ledger and the session registry are stand-ins, because what they do with the
 * document is their own suites' and the end-to-end one's; what is asserted is the
 * document.
 */
describe('a claim whose applied trust chain a re-signed pack superseded', () => {
  const CLINIC = 'clinic.conf-apps.superprotocol.dev';
  const CLOUD = 'recording-cloud-1';
  const CLOUD_BUILD = 'api-6d36444';
  /** The version the first pack approved, and the only one its lifetime admitted. */
  const FIRST_DIGEST = 'a'.repeat(64);
  /** The version an officer approved during that lifetime, through the console. */
  const APPLIED_DIGEST = 'b'.repeat(64);
  /** The version the re-signed pack approves. */
  const SECOND_DIGEST = 'c'.repeat(64);

  let directory: string;
  let signing: NodeKey;
  let officer: NodeKey;
  let published: PublishedTrustChain | undefined;
  let recorded: PublishedTrustChain | undefined;

  /** One pack, signed by the one officer of this organization. */
  const packOf = async (digests: string[]) =>
    await buildPack({
      organization: 'clinic',
      officer,
      roots: [],
      peers: [
        {
          hostname: CLINIC,
          organization: 'clinic-peer',
          displayName: 'The Clinic',
          cloud: CLOUD,
          cloudBuild: CLOUD_BUILD,
        },
      ],
      approvedDigests: digests.map((digest) => ({
        hostname: CLINIC,
        cloudBuild: CLOUD_BUILD,
        listingVersion: 'v0.2.4',
        digest,
      })),
    });

  /** One start of the node over this claim, with the pack it is mounted with. */
  const start = async (pack: Awaited<ReturnType<typeof packOf>>): Promise<AppliedTrustService> => {
    const sealed = new SealedState(directory, stateKey);
    const keys = {
      ensure: async (): Promise<void> => {},
      sealed,
      durable: true,
      key: { kid: signing.kid },
      sign: async (canonical: string): Promise<string> =>
        await new CompactSign(new TextEncoder().encode(canonical))
          .setProtectedHeader({ alg: 'ES256', kid: signing.kid })
          .sign(signing.privateKey),
      verifierFor: (kid: string) => (kid === signing.kid ? verifier : undefined),
    } as unknown as SigningKeyService;
    const ledger = {
      ensure: async (): Promise<void> => {},
      publishTrust: async (chain: PublishedTrustChain): Promise<void> => {
        published = chain;
      },
      emit: (): string => '0123456789abcdef',
    } as unknown as LedgerService;
    const recorders = {
      recordAppliedTrust: async (): Promise<void> => {},
      recordTrustChain: async (chain: PublishedTrustChain): Promise<void> => {
        recorded = chain;
      },
    } as unknown as SessionRecorders;

    const service = new AppliedTrustService(
      clinicConfig({
        trust: await TrustStore.load(pack.pack),
        officer: { kid: pack.pack.officer.kid, jwk: pack.pack.officer.jwk as Record<string, unknown> },
        packDocument: pack.pack,
        stateDirectory: directory,
        stateKey,
      }),
      keys,
      ledger,
      recorders,
    );
    await service.onModuleInit();
    return service;
  };

  let stateKey: string;
  let verifier: Awaited<ReturnType<typeof importPublicKey>>;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cohort-trust-superseded-'));
    stateKey = randomBytes(32).toString('base64');
    [signing, officer] = await Promise.all([generateNodeKey(), generateNodeKey()]);
    verifier = await importPublicKey(signing.publicJwk, signing.kid);
    published = undefined;
    recorded = undefined;
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  /**
   * The first lifetime: generation 0 from the first pack, then one apply — the
   * shape a round's first pass leaves behind, where the officer approved a version
   * the pack itself did not name.
   */
  const firstLifetime = async (): Promise<{ anchor: string; applied: string }> => {
    const pack = await packOf([FIRST_DIGEST]);
    const service = await start(pack);
    expect(service.generation).toBe(0);
    const anchor = service.inForce.trustHash;

    const widened: PackTrust = {
      ...pack.pack.trust,
      approvedDigests: [
        ...pack.pack.trust.approvedDigests,
        { hostname: CLINIC, cloudBuild: CLOUD_BUILD, listingVersion: 'v0.2.5', digest: APPLIED_DIGEST },
      ],
    };
    await service.append({
      trust: widened,
      change: {
        approve: { hostname: CLINIC, cloudBuild: CLOUD_BUILD, listingVersion: 'v0.2.5', digest: APPLIED_DIGEST },
      },
      record: {
        name: SPAN.peersApplied,
        at: '2027-01-01T10:00:00.000Z',
        actor: {
          subjectHash: `sha256/${'S'.repeat(43)}`,
          role: 'officer',
          tokenHash: `sha256/${'T'.repeat(43)}`,
          issuer: 'https://idp.test/realms/clinic',
        },
      },
    });
    expect(service.generation).toBe(1);
    return { anchor, applied: service.inForce.trustHash };
  };

  it('publishes the chain it superseded beside the one in force, with every section of both', async () => {
    const first = await firstLifetime();

    // The second pass of the round: the same officer, a pack whose trust section
    // hashes differently. `unpublish → reconfigure → publish` keeps the claim.
    const second = await packOf([SECOND_DIGEST]);
    const service = await start(second);

    expect(service.generation).toBe(0);
    const chain = service.chain;
    // The chain in force is the new pack's, as it has always been.
    expect(chain.records.map((signed) => signed.record.generation)).toEqual([0]);
    expect(chain.records[0]?.record.reason).toBe('pack.superseded');
    expect(chain.sections.map((section) => section.trustHash)).toEqual([service.inForce.trustHash]);
    expect(chain.officer.kid).toBe(officer.kid);

    // And the chain it replaced, whole: both records and both sections, so a
    // reader holding a store from that lifetime can resolve either generation by
    // its hash.
    expect(chain.superseded).toHaveLength(1);
    const epoch = chain.superseded[0];
    expect(epoch?.records.map((signed) => signed.record.generation)).toEqual([0, 1]);
    expect(epoch?.sections.map((section) => section.trustHash)).toEqual([first.anchor, first.applied]);
    expect(epoch?.officer?.kid).toBe(officer.kid);
    // The start that observed the re-anchoring, not an invented instant.
    expect(Date.parse(epoch?.supersededAt ?? '')).not.toBeNaN();
    // Both publishers get the same document: the ledger and every session bundle.
    expect(published?.superseded).toHaveLength(1);
    expect(recorded?.superseded).toHaveLength(1);
  });

  it('reads the superseded chain back off the claim at every later start', async () => {
    await firstLifetime();
    const second = await packOf([SECOND_DIGEST]);
    await start(second);

    // A restart on the same pack: nothing is re-anchored, and the archive is still
    // published. Read off the claim rather than carried forward in memory, because
    // this process is not the one that archived anything.
    const restarted = await start(second);

    expect(restarted.found).toBe(true);
    expect(restarted.chain.superseded).toHaveLength(1);
    expect(restarted.chain.superseded[0]?.records.map((signed) => signed.record.generation)).toEqual([0, 1]);
  });

  it('refuses to start on a superseded chain with a broken link', async () => {
    await firstLifetime();
    const second = await packOf([SECOND_DIGEST]);
    await start(second);

    await editArchivedGeneration(1, (stored) => {
      const record = { ...stored.signed.record, previousHash: `sha256/${'z'.repeat(43)}` };
      return { ...stored, signed: { ...stored.signed, record } };
    });

    await expect(start(second)).rejects.toThrow(/the chain is broken and the node will not start on it/);
  });

  it('refuses to start on a superseded chain signed by a key it neither holds nor has retired', async () => {
    await firstLifetime();
    const second = await packOf([SECOND_DIGEST]);
    await start(second);

    const stranger = await generateNodeKey();
    await editArchivedGeneration(1, (stored) => ({
      ...stored,
      signerKid: stranger.kid,
      signed: { ...stored.signed, record: { ...stored.signed.record, signerKid: stranger.kid } },
    }));

    // The record's own signature is what names the key: re-signing the edited
    // record is exactly the edit a host operator with the state key would make,
    // and it is the `signerKid` of the **section** that has nowhere to resolve.
    await expect(start(second)).rejects.toThrow(/neither holds nor has retired/);
  });

  /** Re-seal one generation of the archive, the way a host with the state key could. */
  async function editArchivedGeneration(
    generation: number,
    edit: (stored: StoredGeneration) => StoredGeneration,
  ): Promise<void> {
    const sealed = new SealedState(directory, stateKey);
    const [stamp] = await sealed.list('superseded');
    if (stamp === undefined) throw new Error('nothing was archived');
    const path = `superseded/${stamp}/trust-${generation}.json`;
    const stored = await sealed.get<StoredGeneration>(path, generation);
    if (stored === undefined) throw new Error(`${path} is not on the claim`);
    const edited = edit(stored);
    if (edited.signed.record !== stored.signed.record) {
      // Re-sign the record it edited, so what the case is about is the edit and
      // not a signature that stopped covering its own bytes.
      edited.signed = {
        record: edited.signed.record,
        signature: await new CompactSign(new TextEncoder().encode(jcs(edited.signed.record as unknown as JsonValue)))
          .setProtectedHeader({ alg: 'ES256', kid: signing.kid })
          .sign(signing.privateKey),
      };
    }
    await sealed.put(path, generation, edited);
    // The live chain of the second lifetime is untouched, so a start that refuses
    // refuses because of the archive.
    expect(await sealed.get(`${STATE_VERSION}/trust/0.json`, 0)).toBeDefined();
  }
});

interface StoredGeneration {
  generation: number;
  trust: PackTrust;
  trustHash: string;
  signature: string;
  signerKid: string;
  signed: SignedTrustRecord;
  officer?: { kid: string; jwk: Record<string, unknown> };
}
