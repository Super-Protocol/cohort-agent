import { CompactSign, compactVerify, type JWK } from 'jose';
import { sha256OfJson } from './hash.js';
import { type JsonValue, jcs, jcsBytes } from './jcs.js';
import { importPublicKey, type NodeKeys } from './keys.js';
import type { IdentityDocument, IdentityDocumentBody, IdentityKeyEntry, RetiredKeyEntry } from './types.js';

export const IDENTITY_PATH = '/.well-known/cohort-agent/identity.json';

export interface BuildIdentityDocumentParams {
  hostname: string;
  /** Lower-case hex of this node's own evidence digest. */
  evidenceDigest: string;
  /** The stable id; the instance is a separate field, as the document publishes it. */
  spiffeId: string;
  instance: string;
  keys: NodeKeys;
  /**
   * The organization signing key and the keys it succeeded (ADR-010 §2.1).
   *
   * Public halves only, and absent on a node whose pack names no identity
   * provider — such a node has no signing key, because it applies nothing.
   */
  signing?: { kid: string; publicJwk: JWK } | undefined;
  retiredSigning?: ReadonlyArray<{ kid: string; publicJwk: JWK }>;
  /**
   * The per-process keys of this deployment's earlier lifetimes (SUP-1430).
   *
   * Public halves only, each with the `instance` that published it and the
   * `retiredAt` of the start that found it gone. Empty or absent on a deployment
   * with no sealed claim, which has no history to keep.
   */
  retiredIdentity?: ReadonlyArray<RetiredPublicKey>;
  retiredReceipt?: ReadonlyArray<RetiredPublicKey>;
  issuedAt?: Date;
}

/** One retired per-process key as the node holds it, before it is published. */
export interface RetiredPublicKey {
  kid: string;
  publicJwk: JWK;
  instance: string;
  retiredAt: string;
}

export async function buildIdentityDocument(params: BuildIdentityDocumentParams): Promise<IdentityDocument> {
  const body: IdentityDocumentBody = {
    version: '1',
    hostname: params.hostname,
    evidenceDigest: params.evidenceDigest,
    spiffeId: params.spiffeId,
    instance: params.instance,
    issuedAt: (params.issuedAt ?? new Date()).toISOString(),
    keys: {
      identity: { kid: params.keys.identity.kid, jwk: params.keys.identity.publicJwk },
      receipt: { kid: params.keys.receipt.kid, jwk: params.keys.receipt.publicJwk },
      ...retiredKeys('retiredIdentity', params.retiredIdentity),
      ...retiredKeys('retiredReceipt', params.retiredReceipt),
      ...(params.signing === undefined ? {} : { signing: { kid: params.signing.kid, jwk: params.signing.publicJwk } }),
      ...(params.retiredSigning === undefined || params.retiredSigning.length === 0
        ? {}
        : { retiredSigning: params.retiredSigning.map((key) => ({ kid: key.kid, jwk: key.publicJwk })) }),
    },
  };

  const signature = await new CompactSign(jcsBytes(body as unknown as JsonValue))
    .setProtectedHeader({ alg: 'ES256', kid: params.keys.receipt.kid })
    .sign(params.keys.receipt.privateKey);

  return { ...body, signature };
}

/**
 * One retired-key list, or nothing where there is none to publish.
 *
 * An absent list and an empty one are the same claim — "no earlier lifetime of
 * this deployment published a key" — and a document that spelled it as `[]`
 * would differ byte for byte from one that left the field out, which is a
 * difference two peers' archives of the same deployment would disagree over for
 * no reason at all.
 */
function retiredKeys(
  field: 'retiredIdentity' | 'retiredReceipt',
  keys: ReadonlyArray<RetiredPublicKey> | undefined,
): Partial<Record<'retiredIdentity' | 'retiredReceipt', RetiredKeyEntry[]>> {
  if (keys === undefined || keys.length === 0) return {};
  return {
    [field]: keys.map((key) => ({
      kid: key.kid,
      jwk: key.publicJwk,
      instance: key.instance,
      retiredAt: key.retiredAt,
    })),
  };
}

export type IdentityCheckResult =
  | { ok: true; document: IdentityDocument; identityHash: string }
  | { ok: false; reason: 'malformed' | 'signature'; detail: string };

export interface VerifyIdentityParams {
  /** The document exactly as served. */
  raw: unknown;
}

/**
 * Checks that the document is well formed and self-consistent: signed by the receipt key it
 * lists, with key ids that really are the thumbprints of the keys they label.
 *
 * Who the document belongs to is not decided here — that is the hostname and digest comparison
 * the verifier makes against what it observed on the pinned channel.
 */
export async function verifyIdentityDocument(params: VerifyIdentityParams): Promise<IdentityCheckResult> {
  const parsed = parseIdentityDocument(params.raw);
  if (!parsed.ok) return parsed;

  const { document } = parsed;
  const { signature, ...body } = document;

  try {
    const receiptKey = await importPublicKey(document.keys.receipt.jwk, document.keys.receipt.kid);
    const verified = await compactVerify(signature, receiptKey, { algorithms: ['ES256'] });
    if (verified.protectedHeader.kid !== document.keys.receipt.kid) {
      return {
        ok: false,
        reason: 'signature',
        detail: `signature names key ${String(verified.protectedHeader.kid)} but the document lists ${document.keys.receipt.kid} as its receipt key`,
      };
    }
    const signed = new TextDecoder().decode(verified.payload);
    const expected = jcs(body as unknown as JsonValue);
    if (signed !== expected) {
      return {
        ok: false,
        reason: 'signature',
        detail: 'the signed payload is not the canonical form of the document it travels with',
      };
    }
    // The identity key must also be labelled with its own thumbprint, or a peer could name a
    // key id the holder of the document never proved possession of. The same for the
    // organization signing key and every key it retired: `verify` resolves the signer of an
    // applied policy set by `kid` across them (ADR-010 §2.5 step 5a), so a `kid` that is not the
    // thumbprint of the key beside it would let a document name a signer it does not hold.
    //
    // And the same again for the per-process keys of earlier lifetimes (SUP-1430), for the
    // sharpest form of the reason: those lists are what a reader resolves the signer of an older
    // span, proof or passport across, so a `kid` that is not the thumbprint of the key beside it
    // would let a document vouch for a signature made by a key it cannot hold.
    await importPublicKey(document.keys.identity.jwk, document.keys.identity.kid);
    for (const key of [
      ...(document.keys.signing === undefined ? [] : [document.keys.signing]),
      ...(document.keys.retiredSigning ?? []),
      ...(document.keys.retiredIdentity ?? []),
      ...(document.keys.retiredReceipt ?? []),
    ]) {
      await importPublicKey(key.jwk, key.kid);
    }
  } catch (error) {
    return { ok: false, reason: 'signature', detail: (error as Error).message };
  }

  return { ok: true, document, identityHash: await sha256OfJson(body as unknown as JsonValue) };
}

function parseIdentityDocument(
  raw: unknown,
): { ok: true; document: IdentityDocument } | { ok: false; reason: 'malformed'; detail: string } {
  if (raw === null || typeof raw !== 'object') {
    return { ok: false, reason: 'malformed', detail: 'identity document is not a JSON object' };
  }
  const value = raw as Record<string, unknown>;
  if (value.version !== '1') {
    return { ok: false, reason: 'malformed', detail: `unsupported identity document version ${String(value.version)}` };
  }
  for (const field of ['hostname', 'evidenceDigest', 'spiffeId', 'instance', 'issuedAt', 'signature'] as const) {
    if (typeof value[field] !== 'string' || (value[field] as string).length === 0) {
      return { ok: false, reason: 'malformed', detail: `identity document field "${field}" is missing` };
    }
  }
  const keys = value.keys;
  if (keys === null || typeof keys !== 'object') {
    return { ok: false, reason: 'malformed', detail: 'identity document has no keys' };
  }
  for (const use of ['identity', 'receipt'] as const) {
    const problem = malformedKey((keys as Record<string, unknown>)[use], use, true);
    if (problem !== undefined) return problem;
  }
  const signing = (keys as Record<string, unknown>).signing;
  const problem = malformedKey(signing, 'signing', false);
  if (problem !== undefined) return problem;
  const retired = (keys as Record<string, unknown>).retiredSigning;
  if (retired !== undefined) {
    if (!Array.isArray(retired)) {
      return { ok: false, reason: 'malformed', detail: 'retiredSigning is not an array of keys' };
    }
    for (const entry of retired) {
      const broken = malformedKey(entry, 'retired signing', true);
      if (broken !== undefined) return broken;
    }
  }
  for (const field of ['retiredIdentity', 'retiredReceipt'] as const) {
    const broken = malformedRetiredList((keys as Record<string, unknown>)[field], field);
    if (broken !== undefined) return broken;
  }
  return { ok: true, document: raw as IdentityDocument };
}

/**
 * Whether one `keys.*` entry is a `{kid, jwk}` pair, or a stated reason it is not.
 *
 * `required: false` lets an absent entry pass: a node whose pack names no
 * identity provider publishes no signing key, and an absent key is a different
 * claim from a key with no id (ADR-010 §2.1).
 */
function malformedKey(
  entry: unknown,
  use: string,
  required: boolean,
): { ok: false; reason: 'malformed'; detail: string } | undefined {
  if (entry === undefined) {
    return required ? { ok: false, reason: 'malformed', detail: `identity document has no ${use} key` } : undefined;
  }
  if (entry === null || typeof entry !== 'object') {
    return { ok: false, reason: 'malformed', detail: `identity document has no ${use} key` };
  }
  const { kid, jwk } = entry as Record<string, unknown>;
  if (typeof kid !== 'string' || kid.length === 0) {
    return { ok: false, reason: 'malformed', detail: `${use} key has no kid` };
  }
  if (jwk === null || typeof jwk !== 'object') {
    return { ok: false, reason: 'malformed', detail: `${use} key has no jwk` };
  }
  return undefined;
}

/**
 * One list of retired per-process keys, or a stated reason it is not one
 * (SUP-1430).
 *
 * `instance` and `retiredAt` are required of every entry and not decoration: a
 * reader resolves a signature across these keys, and an entry that named neither
 * the lifetime it belonged to nor when it was succeeded would be an unattributed
 * key in a list a deployment vouches for. An absent list is no history and passes.
 */
function malformedRetiredList(
  value: unknown,
  field: 'retiredIdentity' | 'retiredReceipt',
): { ok: false; reason: 'malformed'; detail: string } | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    return { ok: false, reason: 'malformed', detail: `${field} is not an array of keys` };
  }
  for (const entry of value) {
    const broken = malformedKey(entry, field, true);
    if (broken !== undefined) return broken;
    for (const attribute of ['instance', 'retiredAt'] as const) {
      const held = (entry as Record<string, unknown>)[attribute];
      if (typeof held !== 'string' || held.length === 0) {
        return {
          ok: false,
          reason: 'malformed',
          detail: `a ${field} key names no ${attribute}`,
        };
      }
    }
  }
  return undefined;
}

/**
 * Every key of one use a document publishes, the one in force first (SUP-1430).
 *
 * One helper rather than a spread at each call site, because "the keys this host
 * publishes for this use" is the phrase `verify` resolves a signer against in
 * four places, and three of them spelling it one way and the fourth another is
 * how a span of an earlier lifetime ends up unverifiable again.
 */
export function publishedKeys(document: IdentityDocumentBody, use: 'identity' | 'receipt'): IdentityKeyEntry[] {
  return [
    document.keys[use],
    ...(use === 'identity' ? (document.keys.retiredIdentity ?? []) : (document.keys.retiredReceipt ?? [])),
  ];
}

/**
 * The SVID of the workload that published a document: the stable id with the
 * instance appended (ADR-005 item 1).
 *
 * One function rather than one string concatenation per call site, because this
 * is the value a passport's `iss`, `sub` and `aud` are compared against and two
 * spellings of it would be two answers to "is this the peer I attested?".
 */
export function svidOf(document: Pick<IdentityDocumentBody, 'spiffeId' | 'instance'>): string {
  return `${document.spiffeId}/${document.instance}`;
}

/** The hash a receipt records for a document, over the canonical form of its body. */
export function identityHashOf(document: IdentityDocument): Promise<string> {
  const { signature: _signature, ...body } = document;
  return sha256OfJson(body as unknown as JsonValue);
}
