import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueRootPassport } from '@cohort-agent/passport';
import {
  buildIdentityDocument,
  generateNodeKeys,
  hexDigest,
  type IdentityDocument,
  identityHashOf,
  jcs,
  type NodeKeys,
  type RetiredPublicKey,
  signHandshakeProof,
  svidOf,
} from '@cohort-agent/peer-attestation';
import {
  type BundleManifest,
  hashTree,
  MANIFEST_FILE,
  RESOURCE_ATTRIBUTES,
  type ReceiptPayload,
  jcs as receiptJcs,
  signDetached,
  toOtlpRequest,
} from '@cohort-agent/receipts';

import { BUNDLE } from '../../verify/bundle.js';

/**
 * A session bundle out of a **persistent** receipt store that has outlived the Pod that opened it
 * (SUP-1430, found on SUP-1417).
 *
 * The one thing no fixture of this repository had: a store holding the receipts of two process
 * lifetimes of one deployment. Since ADR-010 §3 a node's session store lives on a claim, so that
 * is what the recording stand actually is — `s-cohort` has outlived seven Pods — and every span an
 * earlier Pod signed is signed with a receipt key that died with it.
 *
 * Nothing here is mocked below the signature: both lifetimes are real ES256 key pairs, every span
 * is signed with the key of the lifetime that wrote it, the identity documents are built and
 * signed by the same builder the node uses, the handshake proof is a real `HandshakeProve` and the
 * passport is issued by the real issuer. What is left out is everything the steps under test do
 * not read — the platform's Deployment Evidence, the pinned roots and the Cedar — because a step
 * that has no evidence to re-check says so, and this fixture is about steps 3, 4 and 6.
 *
 * The Clinic is the deployment with a history; `lab-a` is the peer that observed it, once in each
 * lifetime, and whose own receipts carry those observations.
 */

export const SESSION_ID = 's-cohort';
export const CLINIC_HOST = 'clinic.example';
export const LAB_HOST = 'lab-a.example';
const CLINIC_DIGEST = 'a'.repeat(64);
const LAB_DIGEST = 'b'.repeat(64);
const CLINIC_SPIFFE = `spiffe://${CLINIC_HOST}/cohort-agent/node/${CLINIC_DIGEST.slice(0, 12)}`;
const LAB_SPIFFE = `spiffe://${LAB_HOST}/cohort-agent/node/${LAB_DIGEST.slice(0, 12)}`;
/**
 * One instance across both lifetimes, because that is what a deployed node has.
 *
 * `COHORT_INSTANCE` is a Helm value (`listing/chart/values.yaml`), so every Pod of one deployment
 * publishes the same instance segment however often it restarts — which is why a retired key
 * carries the `kid` as well as the instance, and why `verify` resolves a signer by `kid`.
 */
const INSTANCE = 'i-01';
const EXCHANGE_HASH = `sha256/${'c'.repeat(43)}`;

export interface Lifetime {
  keys: NodeKeys;
  document: IdentityDocument;
  identityHash: string;
}

export interface TwoLifetimes {
  dir: string;
  /** The Clinic's first Pod: its keys, its document and the hash its peer recorded. */
  first: Lifetime;
  /** The Pod serving now, whose document publishes the first Pod's public halves. */
  second: Lifetime;
  files: Record<string, string>;
}

export interface LifetimeOptions {
  /**
   * Publish the first lifetime's keys as retired. The defect SUP-1417 found, reproduced by
   * turning this off: the store keeps both lifetimes' spans and the document publishes one key.
   */
  publishHistory?: boolean;
  /** Archive the first lifetime's document as an observation, as a peer of this build does. */
  archiveFirstLifetime?: boolean;
  /**
   * Write the first lifetime's `HandshakeProve`. Turned off for the shape the recording stand's
   * `s-cohort` actually has: a passport bound to that lifetime's identity key, minted for a leg the
   * callee turned away before the prove round, so no proof of that key exists anywhere (SUP-1450).
   */
  handshakeProof?: boolean;
}

/** The bundle on disk, with a manifest that is honest about it. */
export async function writeTwoLifetimes(options: LifetimeOptions = {}): Promise<TwoLifetimes> {
  const publishHistory = options.publishHistory ?? true;
  const archiveFirstLifetime = options.archiveFirstLifetime ?? true;
  const handshakeProof = options.handshakeProof ?? true;

  const [firstKeys, secondKeys, labKeys] = await Promise.all([
    generateNodeKeys(),
    generateNodeKeys(),
    generateNodeKeys(),
  ]);

  const firstDocument = await buildIdentityDocument({
    hostname: CLINIC_HOST,
    evidenceDigest: CLINIC_DIGEST,
    spiffeId: CLINIC_SPIFFE,
    instance: INSTANCE,
    keys: firstKeys,
    issuedAt: new Date('2026-12-20T09:00:00.000Z'),
  });
  const retired = (keys: NodeKeys, use: 'identity' | 'receipt'): RetiredPublicKey => ({
    kid: keys[use].kid,
    publicJwk: keys[use].publicJwk,
    instance: INSTANCE,
    retiredAt: '2026-12-28T08:00:00.000Z',
  });
  const secondDocument = await buildIdentityDocument({
    hostname: CLINIC_HOST,
    evidenceDigest: CLINIC_DIGEST,
    spiffeId: CLINIC_SPIFFE,
    instance: INSTANCE,
    keys: secondKeys,
    issuedAt: new Date('2026-12-28T08:00:00.000Z'),
    ...(publishHistory
      ? { retiredIdentity: [retired(firstKeys, 'identity')], retiredReceipt: [retired(firstKeys, 'receipt')] }
      : {}),
  });
  const labDocument = await buildIdentityDocument({
    hostname: LAB_HOST,
    evidenceDigest: LAB_DIGEST,
    spiffeId: LAB_SPIFFE,
    instance: INSTANCE,
    keys: labKeys,
    issuedAt: new Date('2026-12-28T08:00:00.000Z'),
  });

  const first: Lifetime = {
    keys: firstKeys,
    document: firstDocument,
    identityHash: await identityHashOf(firstDocument),
  };
  const second: Lifetime = {
    keys: secondKeys,
    document: secondDocument,
    identityHash: await identityHashOf(secondDocument),
  };

  // The Clinic's own spans: one written by the Pod that is gone, one by the Pod serving now. Each
  // is signed by the receipt key of its own lifetime, which is the whole of the defect.
  const clinicSpans = [
    span({ host: CLINIC_HOST, spiffeId: CLINIC_SPIFFE, digest: CLINIC_DIGEST, name: 'policy.loaded', index: 1 }),
    span({ host: CLINIC_HOST, spiffeId: CLINIC_SPIFFE, digest: CLINIC_DIGEST, name: 'handshake.outcome', index: 2 }),
  ];
  const clinicSignatures = [
    await sign(clinicSpans[0] as ReceiptPayload, firstKeys.receipt),
    await sign(clinicSpans[1] as ReceiptPayload, secondKeys.receipt),
  ];

  // The peer's own receipts: it fetched the Clinic's document in each lifetime and recorded the
  // hash and the receipt key it saw, each in a span signed with its own key.
  const labSpans = [
    span({
      host: LAB_HOST,
      spiffeId: LAB_SPIFFE,
      digest: LAB_DIGEST,
      name: 'handshake.peer.identity',
      index: 3,
      attributes: {
        'cohort.peer.hostname': CLINIC_HOST,
        'cohort.peer.identity_hash': first.identityHash,
        'cohort.peer.receipt_key_kid': firstKeys.receipt.kid,
      },
    }),
    span({
      host: LAB_HOST,
      spiffeId: LAB_SPIFFE,
      digest: LAB_DIGEST,
      name: 'handshake.peer.identity',
      index: 4,
      attributes: {
        'cohort.peer.hostname': CLINIC_HOST,
        'cohort.peer.identity_hash': second.identityHash,
        'cohort.peer.receipt_key_kid': secondKeys.receipt.kid,
      },
    }),
    span({
      host: LAB_HOST,
      spiffeId: LAB_SPIFFE,
      digest: LAB_DIGEST,
      name: 'handshake.peer.tls',
      index: 5,
      attributes: {
        'cohort.peer.hostname': CLINIC_HOST,
        'cohort.peer.tls_fingerprint': `sha256/${'d'.repeat(43)}`,
      },
    }),
  ];
  const labSignatures = await Promise.all(labSpans.map((payload) => sign(payload, labKeys.receipt)));

  // A `HandshakeProve` the Clinic signed in the lifetime that has ended, and the passport it
  // issued for the same exchange with the same key. Both are in the store and neither names a key
  // the Clinic serves today.
  const proof = await signHandshakeProof(
    { nonce: 'n-1', calleeHost: LAB_HOST, callerHost: CLINIC_HOST, exchangeHash: EXCHANGE_HASH },
    firstKeys.identity,
  );
  const passport = await issueRootPassport({
    issuer: {
      svid: svidOf(firstDocument),
      key: firstKeys.identity,
      policy: { hash: `sha256/${'e'.repeat(43)}`, signer: 'officer-clinic' },
    },
    audience: svidOf(labDocument),
    scope: {
      attributeClasses: ['dx.c50'],
      outputKinds: ['range'],
      kMin: 10,
      kMax: 20,
      roundingWidthMin: 20,
      notAfter: '2026-12-28T09:00:00.000Z',
    },
    purpose: 'cohort-feasibility',
    exchangeHash: EXCHANGE_HASH,
    now: new Date('2026-12-28T07:59:00.000Z'),
  });

  // Where a peer files what it saw another host serving, one file per document observed
  // (SUP-1424): `identity/observed/<org>-<identityHash12>.json`.
  const archiveKey = BUNDLE.observedIdentity('clinic', hexDigest(first.identityHash).slice(0, 12));
  const files: Record<string, string> = {
    'spans/clinic.otlp.json': `${JSON.stringify(toOtlpRequest(clinicSpans), null, 2)}\n`,
    'signatures/clinic.jsonl': signatureFile(clinicSpans, clinicSignatures),
    'spans/lab-a.otlp.json': `${JSON.stringify(toOtlpRequest(labSpans), null, 2)}\n`,
    'signatures/lab-a.jsonl': signatureFile(labSpans, labSignatures),
    'identity/clinic.json': `${jcs(secondDocument as never)}\n`,
    'identity/lab-a.json': `${jcs(labDocument as never)}\n`,
    ...(archiveFirstLifetime ? { [archiveKey]: `${jcs(firstDocument as never)}\n` } : {}),
    ...(handshakeProof
      ? {
          [`handshake/clinic-${createHash('sha256')
            .update(proof, 'utf8')
            .digest('hex')
            .slice(0, 12)}.prove.jws`]: `${proof}\n`,
        }
      : {}),
    [`tokens/${passport.claims.jti}.jwt`]: `${passport.token}\n`,
  };

  const dir = await mkdtemp(join(tmpdir(), 'cohort-lifetimes-'));
  for (const [key, contents] of Object.entries(files)) {
    const path = join(dir, ...key.split('/'));
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, contents, 'utf8');
  }
  const manifest: BundleManifest = {
    sessionId: SESSION_ID,
    participants: ['clinic', 'lab-a'],
    startedAt: '2026-12-20T09:00:00.000Z',
    endedAt: '2026-12-28T08:30:00.000Z',
    files: await hashTree(dir),
  };
  await writeFile(join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return { dir, first, second, files };
}

/** The key one lifetime's observed document is filed under, for a suite that names the file. */
export async function archiveKeyOf(document: IdentityDocument): Promise<string> {
  return BUNDLE.observedIdentity('clinic', hexDigest(await identityHashOf(document)).slice(0, 12));
}

/** The exchange hash the proof and the passport are bound to. */
export { EXCHANGE_HASH };

/** One `{resource, scope, span}` in the OTLP JSON shape the signature covers (ADR-006 decision 2). */
function span(args: {
  host: string;
  spiffeId: string;
  digest: string;
  name: string;
  index: number;
  attributes?: Record<string, string>;
}): ReceiptPayload {
  // 2026-12-28T08:00:00Z, a second per span. The window the signed spans fix is what the
  // passport clocks are judged against (`sessionWindow`), so a fixture whose spans and whose
  // tokens sat in different years would fail step 6 for the clock and prove nothing about keys.
  const nanos = `${1798444800000000000n + BigInt(args.index) * 1_000_000_000n}`;
  return {
    resource: {
      attributes: [
        keyValue(RESOURCE_ATTRIBUTES.sessionId, SESSION_ID),
        keyValue(RESOURCE_ATTRIBUTES.spiffeId, `${args.spiffeId}/${INSTANCE}`),
        keyValue(RESOURCE_ATTRIBUTES.evidenceDigest, args.digest),
        keyValue(RESOURCE_ATTRIBUTES.cloudBuild, 'api-6d36444'),
        keyValue(RESOURCE_ATTRIBUTES.evidenceHost, args.host),
      ],
    },
    scope: { name: 'cohort-agent' },
    span: {
      spanId: args.index.toString(16).padStart(16, '0'),
      name: args.name,
      startTimeUnixNano: nanos,
      endTimeUnixNano: nanos,
      attributes: Object.entries(args.attributes ?? {}).map(([key, value]) => keyValue(key, value)),
    },
  };
}

function keyValue(key: string, value: string): unknown {
  return { key, value: { stringValue: value } };
}

async function sign(payload: ReceiptPayload, key: NodeKeys['receipt']): Promise<string> {
  return await signDetached(new TextEncoder().encode(receiptJcs(payload as never)), key.privateKey, key.kid);
}

function signatureFile(payloads: readonly ReceiptPayload[], signatures: readonly string[]): string {
  return `${payloads
    .map((payload, index) =>
      JSON.stringify({ spanId: (payload.span as { spanId: string }).spanId, jws: signatures[index] }),
    )
    .join('\n')}\n`;
}
