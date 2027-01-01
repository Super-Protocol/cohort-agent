import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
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
 * The trust part of a session bundle whose store outlived a re-signing of the
 * pack (SUP-1458).
 *
 * The shape the rollout of listing `0.2.5` left on the recording stand, over the
 * one store every node re-opens at every start — its opening act. A round
 * re-signs each organization's pack twice and the second pass keeps the claim, so
 * the node archives the chain it was running and builds a new generation 0 from
 * the new pack (ADR-010 §3.4). The store is append-only, which is what makes the
 * two halves disagree:
 *
 *  - `trust/<org>.approved-digests.json` is the officer section of the lifetime
 *    the store was **opened** in — the first pack's — and the second lifetime's
 *    write of the same path is dropped, first write wins.
 *  - `trust/<org>.applied-trust-g0.json` and `…-g1.json` are the first lifetime's
 *    sections, for the same reason: the generation number is not an identity
 *    across a re-anchoring and the second lifetime's writes collide with them.
 *  - `trust/<org>.provenance.json` is replaceable, so it is the second lifetime's
 *    — and since SUP-1458 it carries both chains and the section of every
 *    generation of each.
 *
 * Only the files the trust loader reads are here — no spans, no evidence, no
 * Cedar — because this fixture is about `loadTrustSections`. The signatures are
 * real: one officer key over both packs, one organization signing key over every
 * applied section and every record.
 */

export const SESSION_ID = 's-cohort';
export const ORGANIZATION = 'lab-a';
export const CLINIC_HOST = 'clinic.example';
const LAB_HOST = 'lab-a.example';
const LAB_DIGEST = 'b'.repeat(64);
const CLOUD = 'recording-cloud-1';
const CLOUD_BUILD = 'api-6d36444';

/** The version the first pack approved. */
export const FIRST_DIGEST = 'c'.repeat(64);
/** The version an officer approved during the first lifetime, which no pack names. */
export const APPLIED_DIGEST = 'd'.repeat(64);
/** The version the re-signed pack approves. */
export const SECOND_DIGEST = 'e'.repeat(64);
/** The version an officer approved during the second lifetime. */
export const SECOND_APPLIED_DIGEST = 'f'.repeat(64);

/** When each generation came into force, and the window the session spans. */
export const AT = {
  firstAnchor: '2027-01-01T07:00:00.000Z',
  firstApplied: '2027-01-01T07:30:00.000Z',
  supersededAt: '2027-01-01T09:00:00.000Z',
  secondAnchor: '2027-01-01T09:00:00.000Z',
  secondApplied: '2027-01-01T09:30:00.000Z',
  startedAt: '2027-01-01T06:50:00.000Z',
  endedAt: '2027-01-01T10:00:00.000Z',
} as const;

export interface SupersededTrust {
  dir: string;
  officerKid: string;
  signing: NodeKey;
  /** The officer-signed section of the first pack: the anchor of the chain that was superseded. */
  firstAnchorHash: string;
  /** The section the officer applied during the first lifetime. */
  firstAppliedHash: string;
  /** The officer-signed section of the re-signed pack: the anchor of the chain in force. */
  secondAnchorHash: string;
  /** The section in force at the end of the session. */
  secondAppliedHash: string;
  /**
   * A third pack of the same organization, signed by the same officer, that no
   * chain in this bundle is anchored at.
   *
   * For the one case that asks what happens when the bundle's officer-signed
   * section anchors **nothing** the node published: the history is then a list a
   * node wrote about itself with neither end pinned, which is the thing a chain
   * must not be able to mean.
   */
  unrelatedPackJson: string;
  /** The officer key the alien-officer variant anchors its superseded chain at. */
  alienOfficerKid: string;
}

export interface SupersededTrustOptions {
  /**
   * Anchor the chain the pack superseded at an officer key of this node's own,
   * and leave the **second** pack in `approved-digests.json` (SUP-1458).
   *
   * The bundle's own section then anchors the chain in **force**, so nothing about
   * it is a re-anchoring a reader can see from that section alone — and the chain
   * beside it is anchored at a key the node published, checked against that same
   * key. Internally it all holds: the records are signed by the node's real
   * signing key and the alien chain's generation 0 is signed by the alien officer,
   * so `loadTrustSections` has nothing to refuse. The only thing that can refuse
   * it is the repository, which publishes one officer per organization.
   */
  alienSupersededOfficer?: boolean;
}

/** The bundle on disk, with a manifest that covers it. */
export async function writeSupersededTrust(options: SupersededTrustOptions = {}): Promise<SupersededTrust> {
  const dir = await mkdtemp(join(tmpdir(), 'cohort-verify-superseded-trust-'));
  const [keys, signing, officer, alien] = await Promise.all([
    generateNodeKeys(),
    generateNodeKey(),
    generateNodeKey(),
    generateNodeKey(),
  ]);
  /** Who signed the chain the pack superseded: this organization's officer, or nobody's. */
  const earlier = options.alienSupersededOfficer === true ? alien : officer;

  const first = await packOf(earlier, FIRST_DIGEST, 'v0.2.4');
  const second = await packOf(officer, SECOND_DIGEST, 'v0.2.5');
  const unrelated = await packOf(officer, '7'.repeat(64), 'v0.1.0');

  const identity = await buildIdentityDocument({
    hostname: LAB_HOST,
    evidenceDigest: LAB_DIGEST,
    spiffeId: `spiffe://${LAB_HOST}/cohort-agent/node/${LAB_DIGEST.slice(0, 12)}`,
    instance: 'i-01',
    keys,
    signing: { kid: signing.kid, publicJwk: signing.publicJwk },
    issuedAt: new Date(AT.firstAnchor),
  });

  const firstEpoch = await epochOf({
    signing,
    officer: earlier,
    pack: first.pack.trust,
    packSignature: first.pack.trustSignature,
    applied: widened(first.pack.trust, APPLIED_DIGEST, 'v0.2.5'),
    anchorAt: AT.firstAnchor,
    appliedAt: AT.firstApplied,
    anchorReason: 'state.absent',
  });
  const secondEpoch = await epochOf({
    signing,
    officer,
    pack: second.pack.trust,
    packSignature: second.pack.trustSignature,
    applied: widened(second.pack.trust, SECOND_APPLIED_DIGEST, 'v0.2.6'),
    anchorAt: AT.secondAnchor,
    appliedAt: AT.secondApplied,
    anchorReason: 'pack.superseded',
  });

  /* The **first** pack, and the first lifetime's sections under the colliding
     names: the store was opened in that lifetime and those paths are
     append-only, so the second lifetime's writes of them were dropped. That is
     the whole shape of the defect. The alien-officer variant is the other case —
     a store opened in the **second** lifetime, whose own section therefore
     anchors the chain in force, with a chain beside it that nobody else vouches
     for. */
  const opened =
    options.alienSupersededOfficer === true
      ? { pack: second.pack, epoch: secondEpoch }
      : { pack: first.pack, epoch: firstEpoch };
  const files: Record<string, string> = {
    [BUNDLE.identity(ORGANIZATION)]: `${jcs(identity as never)}\n`,
    [BUNDLE.approvedDigests(ORGANIZATION)]: `${jcs(opened.pack as never)}\n`,
    [BUNDLE.appliedTrust(ORGANIZATION, 0)]: appliedDocument(opened.epoch, 0),
    [BUNDLE.appliedTrust(ORGANIZATION, 1)]: appliedDocument(opened.epoch, 1),
    // The chain document is replaceable, so it is the second lifetime's — and it
    // carries both chains whole.
    [BUNDLE.trustProvenance(ORGANIZATION)]: `${jcs({
      version: '1',
      organization: ORGANIZATION,
      records: secondEpoch.records,
      officer: { kid: officer.kid, jwk: officer.publicJwk },
      sections: secondEpoch.sections,
      superseded: [
        {
          officer: { kid: earlier.kid, jwk: earlier.publicJwk },
          records: firstEpoch.records,
          sections: firstEpoch.sections,
          supersededAt: AT.supersededAt,
        },
      ],
    } as never)}\n`,
  };

  for (const [key, text] of Object.entries(files)) {
    const path = join(dir, ...key.split('/'));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, 'utf8');
  }
  await rehash(dir);

  return {
    dir,
    officerKid: officer.kid,
    alienOfficerKid: alien.kid,
    signing,
    firstAnchorHash: firstEpoch.sections[0]?.trustHash ?? '',
    firstAppliedHash: firstEpoch.sections[1]?.trustHash ?? '',
    secondAnchorHash: secondEpoch.sections[0]?.trustHash ?? '',
    secondAppliedHash: secondEpoch.sections[1]?.trustHash ?? '',
    unrelatedPackJson: `${jcs(unrelated.pack as never)}\n`,
  };
}

export async function rehash(dir: string): Promise<void> {
  const manifest: BundleManifest = {
    sessionId: SESSION_ID,
    participants: [ORGANIZATION],
    startedAt: AT.startedAt,
    endedAt: AT.endedAt,
    durable: true,
    files: await hashTree(dir),
  };
  await writeFile(join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

export interface PublishedEpoch {
  records: SignedTrustRecord[];
  sections: { generation: number; trust: PackTrust; trustHash: string; signature: string; signerKid: string }[];
}

/** One pack, signed by the one officer of this organization. */
async function packOf(officer: NodeKey, digest: string, listingVersion: string) {
  return await buildPack({
    organization: ORGANIZATION,
    officer,
    // No pinned root: the loader checks a root's fingerprint and its pin-time
    // verdict, and neither is what this fixture is about.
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
    approvedDigests: [{ hostname: CLINIC_HOST, cloudBuild: CLOUD_BUILD, listingVersion, digest }],
  });
}

/** One more approved version of the Clinic: what a `peers/apply` with an `approve` writes. */
function widened(trust: PackTrust, digest: string, listingVersion: string): PackTrust {
  return {
    ...trust,
    approvedDigests: [
      ...trust.approvedDigests,
      { hostname: CLINIC_HOST, cloudBuild: CLOUD_BUILD, listingVersion, digest },
    ],
  };
}

/** One chain: generation 0 from a pack, then one apply. */
async function epochOf(args: {
  signing: NodeKey;
  officer: NodeKey;
  pack: PackTrust;
  packSignature: string;
  applied: PackTrust;
  anchorAt: string;
  appliedAt: string;
  anchorReason: 'state.absent' | 'pack.superseded';
}): Promise<PublishedEpoch> {
  const anchorHash = await sha256OfText(jcs(args.pack as never));
  const appliedHash = await sha256OfText(jcs(args.applied as never));

  const origin = await record(args.signing, {
    version: '1',
    organization: ORGANIZATION,
    name: args.anchorReason === 'state.absent' ? 'console.initialised' : 'state.restored',
    generation: 0,
    at: args.anchorAt,
    trustHash: anchorHash,
    // The officer's, because generation 0 **is** the officer's own section.
    signerKid: args.officer.kid,
    reason: args.anchorReason,
  });
  const approval = await record(args.signing, {
    version: '1',
    organization: ORGANIZATION,
    name: 'peers.applied',
    generation: 1,
    at: args.appliedAt,
    trustHash: appliedHash,
    previousHash: anchorHash,
    signerKid: args.signing.kid,
    actor: {
      subjectHash: `sha256/${'e'.repeat(43)}`,
      role: 'officer',
      tokenHash: `sha256/${'f'.repeat(43)}`,
      issuer: `https://identity.${ORGANIZATION}.example/realms/${ORGANIZATION}`,
    },
    receiptSpanId: 'a1b2c3d4e5f60718',
  });

  return {
    records: [origin, approval],
    sections: [
      {
        generation: 0,
        trust: args.pack,
        trustHash: anchorHash,
        // The officer's own, verbatim: the node re-signs nothing it did not change.
        signature: args.packSignature,
        signerKid: args.officer.kid,
      },
      {
        generation: 1,
        trust: args.applied,
        trustHash: appliedHash,
        signature: await sign(args.signing, jcs(args.applied as never)),
        signerKid: args.signing.kid,
      },
    ],
  };
}

/** `trust/<org>.applied-trust-gN.json`, as the node writes it into a session store. */
function appliedDocument(epoch: PublishedEpoch, generation: number): string {
  const section = epoch.sections[generation];
  if (section === undefined) throw new Error(`the fixture has no generation ${generation}`);
  return `${jcs({
    version: '1',
    organization: ORGANIZATION,
    generation,
    trust: section.trust,
    trustHash: section.trustHash,
    signature: section.signature,
    signerKid: section.signerKid,
    records: epoch.records.slice(0, generation + 1),
    closed: [],
  } as never)}\n`;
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
