import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  buildIdentityDocument,
  generateNodeKey,
  generateNodeKeys,
  jcs,
  type NodeKey,
  type PackTrust,
  sha256OfText,
} from '@cohort-agent/peer-attestation';
import { buildPack } from '@cohort-agent/peer-attestation/testing';
import { type BundleManifest, hashTree, MANIFEST_FILE } from '@cohort-agent/receipts';
import type { SignedTrustRecord } from '@cohort-agent/schemas';
import { signedTrustRecordSchema } from '@cohort-agent/schemas';
import { CompactSign } from 'jose';

import { BUNDLE } from '../../verify/bundle.js';

/**
 * The trust part of a session bundle from a deployment whose officer applied a
 * generation that **changed the approved digests** (SUP-1452).
 *
 * The shape QA found on the recording stand, with the one difference that makes
 * it matter: generation 1 of `lab-a` approves a version of the Clinic that the
 * officer-signed pack does not, so which of the two sections a reader checks the
 * session's digest decisions against is the difference between a clean verdict
 * and `digest.not-approved` over a node that acted correctly.
 *
 * Only the files the trust loader reads are here — the officer's section, the
 * applied generations, the chain and the identity document that publishes the key
 * the chain's records are signed with. There are no spans, no evidence and no
 * Cedar, because this fixture is about `loadTrustSections` and a step with
 * nothing to check says so. The signatures are real: a real officer key over the
 * pack, a real organization signing key over each applied section and each
 * record.
 */

/** A session opened **after** the apply: the case the recording stand had and nothing covered. */
export const SESSION_ID = 's-after-the-apply';
export const ORGANIZATION = 'lab-a';
export const CLINIC_HOST = 'clinic.example';
const LAB_HOST = 'lab-a.example';
const LAB_DIGEST = 'b'.repeat(64);
const CLOUD = 'recording-cloud-1';
const CLOUD_BUILD = 'api-6d36444';
/** The version the officer's own pack approves for the Clinic. */
export const PACK_DIGEST = 'c'.repeat(64);
/** The version generation 1 approved, which the pack does not name at all. */
export const APPLIED_DIGEST = 'd'.repeat(64);

export interface TrustInForce {
  dir: string;
  /** The key `identity/<org>.json` publishes as `keys.signing`. */
  signing: NodeKey;
  officerKid: string;
  /** The hash of the officer-signed section: generation 0, and the anchor of the chain. */
  anchorHash: string;
  /** The hash of the section generation 1 put in force. */
  appliedHash: string;
  records: SignedTrustRecord[];
}

/** The bundle on disk, with a manifest that covers it. */
export async function writeTrustInForce(): Promise<TrustInForce> {
  const dir = await mkdtemp(join(tmpdir(), 'cohort-verify-trust-in-force-'));
  const [keys, signing] = await Promise.all([generateNodeKeys(), generateNodeKey()]);

  const built = await buildPack({
    organization: ORGANIZATION,
    // No pinned root: the loader checks a root's fingerprint and its pin-time
    // verdict, and neither is what this fixture is about. A section that pins
    // none is a section whose peers are reached over a root another part of the
    // bundle carries, which is what step 2 reports.
    roots: [],
    peers: [
      {
        hostname: CLINIC_HOST,
        organization: 'clinic',
        displayName: 'The Clinic',
        cloud: CLOUD,
        cloudBuild: CLOUD_BUILD,
      },
    ],
    approvedDigests: [
      { hostname: CLINIC_HOST, cloudBuild: CLOUD_BUILD, listingVersion: 'v0.1.0', digest: PACK_DIGEST },
    ],
  });

  const identity = await buildIdentityDocument({
    hostname: LAB_HOST,
    evidenceDigest: LAB_DIGEST,
    spiffeId: `spiffe://${LAB_HOST}/cohort-agent/node/${LAB_DIGEST.slice(0, 12)}`,
    instance: 'i-01',
    keys,
    signing: { kid: signing.kid, publicJwk: signing.publicJwk },
    issuedAt: new Date('2027-01-01T07:30:00.000Z'),
  });

  const anchorHash = await sha256OfText(jcs(built.pack.trust as never));
  /* Generation 1: one more approved version of the Clinic, and nothing else
     moved. This is exactly what a `peers/apply` with an `approve` writes. */
  const applied: PackTrust = {
    ...built.pack.trust,
    approvedDigests: [
      ...built.pack.trust.approvedDigests,
      { hostname: CLINIC_HOST, cloudBuild: CLOUD_BUILD, listingVersion: 'v0.2.0', digest: APPLIED_DIGEST },
    ],
  };
  const appliedHash = await sha256OfText(jcs(applied as never));
  const appliedSignature = await sign(signing, jcs(applied as never));

  const origin = await record(signing, {
    version: '1',
    organization: ORGANIZATION,
    name: 'console.initialised',
    generation: 0,
    at: '2027-01-01T07:30:00.000Z',
    trustHash: anchorHash,
    // The officer's, because generation 0 **is** the officer's own section: this
    // is what lets a reader anchor an applied generation without trusting a key
    // the node publishes (ADR-010 §4.4a item 2).
    signerKid: built.officer.kid,
    reason: 'state.absent',
  });
  const approval = await record(signing, {
    version: '1',
    organization: ORGANIZATION,
    name: 'peers.applied',
    generation: 1,
    at: '2027-01-01T07:59:44.000Z',
    trustHash: appliedHash,
    previousHash: anchorHash,
    signerKid: signing.kid,
    actor: {
      subjectHash: `sha256/${'e'.repeat(43)}`,
      role: 'officer',
      tokenHash: `sha256/${'f'.repeat(43)}`,
      issuer: 'https://identity.lab-a.example/realms/lab-a',
    },
    receiptSpanId: 'a1b2c3d4e5f60718',
  });
  const records = [origin, approval];

  const files: Record<string, string> = {
    [BUNDLE.identity(ORGANIZATION)]: `${jcs(identity as never)}\n`,
    [BUNDLE.approvedDigests(ORGANIZATION)]: `${jcs(built.pack as never)}\n`,
    [BUNDLE.appliedTrust(ORGANIZATION, 0)]: `${jcs({
      version: '1',
      organization: ORGANIZATION,
      generation: 0,
      trust: built.pack.trust,
      trustHash: anchorHash,
      signature: built.pack.trustSignature,
      signerKid: built.officer.kid,
      records: [origin],
      closed: [],
    } as never)}\n`,
    [BUNDLE.appliedTrust(ORGANIZATION, 1)]: `${jcs({
      version: '1',
      organization: ORGANIZATION,
      generation: 1,
      trust: applied,
      trustHash: appliedHash,
      signature: appliedSignature,
      signerKid: signing.kid,
      records,
      closed: [],
    } as never)}\n`,
    [BUNDLE.trustProvenance(ORGANIZATION)]: `${jcs({
      version: '1',
      organization: ORGANIZATION,
      records,
    } as never)}\n`,
  };

  for (const [key, text] of Object.entries(files)) {
    const path = join(dir, ...key.split('/'));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, 'utf8');
  }
  await rehash(dir);

  return { dir, signing, officerKid: built.officer.kid, anchorHash, appliedHash, records };
}

/** Take one file out of a copy of the bundle, and re-hash it so step 1 is not what notices. */
export async function without(dir: string, key: string): Promise<void> {
  await rm(join(dir, ...key.split('/')));
  await rehash(dir);
}

export async function rehash(dir: string): Promise<void> {
  const manifest: BundleManifest = {
    sessionId: SESSION_ID,
    participants: [ORGANIZATION],
    startedAt: '2027-01-01T08:00:00.000Z',
    endedAt: '2027-01-01T08:10:00.000Z',
    durable: true,
    files: await hashTree(dir),
  };
  await writeFile(join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

/** One signed trust record, through the schema so the fixture cannot drift from the document. */
async function record(key: NodeKey, body: Record<string, unknown>): Promise<SignedTrustRecord> {
  return signedTrustRecordSchema.parse({ record: body, signature: await sign(key, jcs(body as never)) });
}

async function sign(key: NodeKey, canonical: string): Promise<string> {
  return await new CompactSign(new TextEncoder().encode(canonical))
    .setProtectedHeader({ alg: 'ES256', kid: key.kid })
    .sign(key.privateKey);
}
