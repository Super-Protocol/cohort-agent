import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueDelegatedPassport, issueRootPassport } from '@cohort-agent/passport';
import {
  buildIdentityDocument,
  generateNodeKeys,
  hexDigest,
  identityHashOf,
  jcs,
  type NodeKeys,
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
  SPAN,
  signDetached,
  toOtlpRequest,
} from '@cohort-agent/receipts';

import { BUNDLE } from '../../verify/bundle.js';

/**
 * A session that stayed open after its exchange was over (SUP-1441, found on SUP-1421).
 *
 * It carries the shape SUP-1448 left open as well: a chain **nobody accepted** — one a peer
 * refused, or one a retry superseded before it was ever presented — which records no acceptance by
 * construction and was therefore still held to the end of the window.
 *
 * The shape of the defect: an operator starts a session on camera, the arc finishes in minutes,
 * and the Stop control is pressed when the chapter is — which writes a `session.stopped` span
 * tens of minutes after the last passport was presented. A passport link lives fifteen minutes,
 * so judging every chain at the end of the session window refused chains that were valid at the
 * exchange the bundle itself records them in.
 *
 * Deliberately small: one exchange, one root passport, the two receipts that name it, and one
 * late span. Everything the passport step reads is real — ES256 keys, a real identity document
 * per node, a real `HandshakeProve`, the real issuer, and every span signed by the receipt key
 * of the node that wrote it — and everything it does not read is left out, because a step with
 * no evidence to re-check says so.
 */

export const SESSION_ID = 's-late-stop';
export const CLINIC_HOST = 'clinic.example';
export const LAB_HOST = 'lab-a.example';
const CLINIC_DIGEST = 'a'.repeat(64);
const LAB_DIGEST = 'b'.repeat(64);
const CLINIC_SPIFFE = `spiffe://${CLINIC_HOST}/cohort-agent/node/${CLINIC_DIGEST.slice(0, 12)}`;
const LAB_SPIFFE = `spiffe://${LAB_HOST}/cohort-agent/node/${LAB_DIGEST.slice(0, 12)}`;
const INSTANCE = 'i-01';
const EXCHANGE_HASH = `sha256/${'c'.repeat(43)}`;
const DELEGATED_EXCHANGE_HASH = `sha256/${'f'.repeat(43)}`;

/** 2026-12-28T08:00:00.000Z — when the passport is issued and the arc begins. */
const STARTED_AT = 1798444800000;
const SECOND = 1000;

export interface LateStopOptions {
  /**
   * When the last span of the session is written, in seconds after the exchange. Twenty minutes
   * by default, which is what a session stopped by hand looks like; `0` leaves the bundle without
   * a late span at all, which is the only shape that ever verified.
   */
  stoppedAfterSeconds?: number;
  /** When the receiving node wrote its `passport.verify`, in seconds after the link was issued. */
  acceptedAfterSeconds?: number;
  /**
   * Write the `passport.issue` and `passport.verify` receipts that name the link. Turned off to
   * hold a bundle whose spans say nothing about when the chain was used.
   */
  passportReceipts?: boolean;
  /**
   * Write the receiving side's `passport.verify`. Turned off for a bundle that carries the
   * issuer's side of the exchange and not the acceptance — the shape a chain must not be judged
   * at its own issuance for.
   */
  acceptanceReceipt?: boolean;
  /**
   * Delegate the root once, so the chain has a parent as well as a leaf: the laboratory brings
   * the Clinic in on the same task, and the chain that is checked is two links long.
   */
  delegate?: boolean;
  /**
   * Write one more `passport.issue` naming the **root** this many seconds in, as a second
   * delegation of the same task would. The leaf's own receipts are what the chain is judged at,
   * so a later exchange of a link above it is not this chain's.
   */
  reissuedRootAfterSeconds?: number;
  /**
   * Write the peer's refusal of the chain this many seconds in: a `passport.verify` carrying
   * `narrowing.ok: false` and no `token.jti`, which is what `refusedAttributes` puts on one. The
   * chain was presented then and never after, so this is where its life ended (SUP-1448).
   */
  refusedAfterSeconds?: number;
  /**
   * Mint a second root passport for the **same exchange** this many seconds in, accepted by the
   * peer a second later: the retry that supersedes the first chain, which is why that first chain
   * carries no acceptance of its own. Pharma's three passports for one exchange hash on the
   * recording stand are this shape (SUP-1448).
   */
  supersededAfterSeconds?: number;
  /**
   * Write the root's `HandshakeProve`. Turned off for the one shape the holder binding cannot be
   * asked of: a leg the callee turned away before the prove round, where the requester minted and
   * archived the passport and no proof was ever signed by anybody (SUP-1450).
   */
  handshakeProof?: boolean;
}

export interface LateStopSession {
  dir: string;
  /** The root of the chain, for a suite that names it. */
  jti: string;
  /** The leaf, where the root was delegated. */
  leafJti?: string;
  /** When that link lapsed, in seconds, as the claims carry it. */
  expiresAt: number;
  /** The end of the session window the signed spans fix, in milliseconds. */
  endedAt: number;
  /** The passport that superseded the chain, where one was minted. */
  supersededByJti?: string;
}

export async function writeLateStopSession(options: LateStopOptions = {}): Promise<LateStopSession> {
  const stoppedAfter = options.stoppedAfterSeconds ?? 20 * 60;
  const acceptedAfter = options.acceptedAfterSeconds ?? 60;
  const passportReceipts = options.passportReceipts ?? true;
  const acceptanceReceipt = passportReceipts && (options.acceptanceReceipt ?? true);
  const reissuedRootAfter = options.reissuedRootAfterSeconds ?? 0;
  const refusedAfter = options.refusedAfterSeconds ?? 0;
  const supersededAfter = options.supersededAfterSeconds ?? 0;
  const handshakeProof = options.handshakeProof ?? true;

  const [clinicKeys, labKeys] = await Promise.all([generateNodeKeys(), generateNodeKeys()]);

  const issuedAt = new Date(STARTED_AT);
  const clinicDocument = await buildIdentityDocument({
    hostname: CLINIC_HOST,
    evidenceDigest: CLINIC_DIGEST,
    spiffeId: CLINIC_SPIFFE,
    instance: INSTANCE,
    keys: clinicKeys,
    issuedAt,
  });
  const labDocument = await buildIdentityDocument({
    hostname: LAB_HOST,
    evidenceDigest: LAB_DIGEST,
    spiffeId: LAB_SPIFFE,
    instance: INSTANCE,
    keys: labKeys,
    issuedAt,
  });

  const proof = await signHandshakeProof(
    { nonce: 'n-1', calleeHost: LAB_HOST, callerHost: CLINIC_HOST, exchangeHash: EXCHANGE_HASH },
    clinicKeys.identity,
  );
  const passport = await issueRootPassport({
    issuer: {
      svid: svidOf(clinicDocument),
      key: clinicKeys.identity,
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
    now: issuedAt,
  });

  // The laboratory brings the Clinic in on the same task: a second link, issued by the node the
  // root was addressed to, bound to its own exchange and narrowing nothing away.
  const delegatedProof = await signHandshakeProof(
    { nonce: 'n-2', calleeHost: CLINIC_HOST, callerHost: LAB_HOST, exchangeHash: DELEGATED_EXCHANGE_HASH },
    labKeys.identity,
  );
  const delegated = options.delegate
    ? await issueDelegatedPassport({
        issuer: {
          svid: svidOf(labDocument),
          key: labKeys.identity,
          policy: { hash: `sha256/${'e'.repeat(43)}`, signer: 'officer-lab-a' },
        },
        parent: passport.claims,
        audience: svidOf(clinicDocument),
        scope: { ...passport.claims.scope },
        exchangeHash: DELEGATED_EXCHANGE_HASH,
        now: new Date(STARTED_AT + 5 * SECOND),
      })
    : undefined;

  // The retry: a second root passport for the same request, minted while the first is still
  // inside its fifteen minutes, which is what leaves the first one with no acceptance of its own.
  const superseding =
    supersededAfter > 0
      ? await issueRootPassport({
          issuer: {
            svid: svidOf(clinicDocument),
            key: clinicKeys.identity,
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
          now: new Date(STARTED_AT + supersededAfter * SECOND),
        })
      : undefined;

  const token = { 'token.jti': passport.claims.jti };
  const leafToken = { 'token.jti': delegated?.claims.jti ?? passport.claims.jti };
  // What `verifiedAttributes` puts on an acceptance, which is what the clock reads: the link, the
  // request it was served for, and the narrowing the receiver checked before it served anything.
  const accepted = { ...token, 'exchange.hash': EXCHANGE_HASH, 'narrowing.ok': true };
  // What `issueAttributes` puts on an issuance. The exchange and the issuer are what tell a retry
  // for the same request from an unrelated delegation, which is what supersedes a chain.
  const issued = { ...token, 'exchange.hash': EXCHANGE_HASH, 'token.issuer': svidOf(clinicDocument) };
  const leafIssued = {
    ...leafToken,
    'exchange.hash': delegated === undefined ? EXCHANGE_HASH : DELEGATED_EXCHANGE_HASH,
    'token.issuer': svidOf(delegated === undefined ? clinicDocument : labDocument),
  };
  const leafAccepted = {
    ...leafToken,
    'exchange.hash': delegated === undefined ? EXCHANGE_HASH : DELEGATED_EXCHANGE_HASH,
    'narrowing.ok': true,
  };
  const clinicSpans: ReceiptPayload[] = [
    span({ node: 'clinic', name: SPAN.policyLoaded, index: 1, at: STARTED_AT }),
    ...(passportReceipts
      ? [span({ node: 'clinic', name: SPAN.passportIssue, index: 2, at: STARTED_AT + SECOND, attributes: issued })]
      : []),
    ...(superseding === undefined
      ? []
      : [
          span({
            node: 'clinic',
            name: SPAN.passportIssue,
            index: 11,
            at: STARTED_AT + supersededAfter * SECOND,
            attributes: {
              'token.jti': superseding.claims.jti,
              'exchange.hash': EXCHANGE_HASH,
              'token.issuer': svidOf(clinicDocument),
            },
          }),
        ]),
    span({ node: 'clinic', name: SPAN.handshakeOutcome, index: 3, at: STARTED_AT + 2 * SECOND }),
    ...(acceptanceReceipt && delegated !== undefined
      ? [
          span({
            node: 'clinic',
            name: SPAN.passportVerify,
            index: 8,
            at: STARTED_AT + acceptedAfter * SECOND,
            attributes: leafAccepted,
          }),
        ]
      : []),
    // A later exchange that names a link above the leaf: the same root, delegated again.
    ...(reissuedRootAfter > 0
      ? [
          span({
            node: 'clinic',
            name: SPAN.passportIssue,
            index: 9,
            at: STARTED_AT + reissuedRootAfter * SECOND,
            attributes: issued,
          }),
        ]
      : []),
    // The span that moved the clock: written when the session was stopped, about nothing the
    // exchange did, and on the node that holds the store rather than the one that presented a
    // passport.
    ...(stoppedAfter > 0
      ? [span({ node: 'clinic', name: SPAN.sessionStopped, index: 4, at: STARTED_AT + stoppedAfter * SECOND })]
      : []),
  ];

  const labSpans: ReceiptPayload[] = [
    span({
      node: 'lab-a',
      name: SPAN.handshakePeerIdentity,
      index: 5,
      at: STARTED_AT,
      attributes: {
        'peer.hostname': CLINIC_HOST,
        'peer.identity_hash': await identityHashOf(clinicDocument),
        'peer.receipt_key_kid': clinicKeys.receipt.kid,
      },
    }),
    span({
      node: 'lab-a',
      name: SPAN.handshakePeerTls,
      index: 6,
      at: STARTED_AT,
      attributes: { 'peer.hostname': CLINIC_HOST, 'peer.tls_fingerprint': `sha256/${'d'.repeat(43)}` },
    }),
    ...(acceptanceReceipt
      ? [
          span({
            node: 'lab-a',
            name: SPAN.passportVerify,
            index: 7,
            at: STARTED_AT + acceptedAfter * SECOND,
            attributes: accepted,
          }),
        ]
      : []),
    ...(passportReceipts && delegated !== undefined
      ? [
          span({
            node: 'lab-a',
            name: SPAN.passportIssue,
            index: 10,
            at: STARTED_AT + 5 * SECOND,
            attributes: leafIssued,
          }),
        ]
      : []),
    // The refusal, as `refusedAttributes` writes it: the exchange, the stage and the reason, and
    // no `token.jti` at all.
    ...(refusedAfter > 0
      ? [
          span({
            node: 'lab-a',
            name: SPAN.passportVerify,
            index: 12,
            at: STARTED_AT + refusedAfter * SECOND,
            attributes: {
              'exchange.hash': EXCHANGE_HASH,
              'passport.stage': 'request',
              'passport.reason': 'passport.request-outside-scope',
              'narrowing.ok': false,
            },
          }),
        ]
      : []),
    ...(superseding === undefined
      ? []
      : [
          span({
            node: 'lab-a',
            name: SPAN.passportVerify,
            index: 13,
            at: STARTED_AT + (supersededAfter + 1) * SECOND,
            attributes: {
              'token.jti': superseding.claims.jti,
              'exchange.hash': EXCHANGE_HASH,
              'narrowing.ok': true,
            },
          }),
        ]),
  ];

  const archiveKey = BUNDLE.observedIdentity('clinic', hexDigest(await identityHashOf(clinicDocument)).slice(0, 12));
  const files: Record<string, string> = {
    'spans/clinic.otlp.json': `${JSON.stringify(toOtlpRequest(clinicSpans), null, 2)}\n`,
    'signatures/clinic.jsonl': signatureFile(clinicSpans, await signAll(clinicSpans, clinicKeys.receipt)),
    'spans/lab-a.otlp.json': `${JSON.stringify(toOtlpRequest(labSpans), null, 2)}\n`,
    'signatures/lab-a.jsonl': signatureFile(labSpans, await signAll(labSpans, labKeys.receipt)),
    'identity/clinic.json': `${jcs(clinicDocument as never)}\n`,
    'identity/lab-a.json': `${jcs(labDocument as never)}\n`,
    [archiveKey]: `${jcs(clinicDocument as never)}\n`,
    ...(handshakeProof
      ? {
          [`handshake/clinic-${createHash('sha256')
            .update(proof, 'utf8')
            .digest('hex')
            .slice(0, 12)}.prove.jws`]: `${proof}\n`,
        }
      : {}),
    [`tokens/${passport.claims.jti}.jwt`]: `${passport.token}\n`,
    ...(superseding === undefined ? {} : { [`tokens/${superseding.claims.jti}.jwt`]: `${superseding.token}\n` }),
    ...(delegated === undefined
      ? {}
      : {
          [`handshake/lab-a-${createHash('sha256')
            .update(delegatedProof, 'utf8')
            .digest('hex')
            .slice(0, 12)}.prove.jws`]: `${delegatedProof}\n`,
          [`tokens/${delegated.claims.jti}.jwt`]: `${delegated.token}\n`,
        }),
  };

  const dir = await mkdtemp(join(tmpdir(), 'cohort-late-stop-'));
  for (const [key, contents] of Object.entries(files)) {
    const path = join(dir, ...key.split('/'));
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, contents, 'utf8');
  }
  const endedAt =
    STARTED_AT +
    Math.max(stoppedAfter, acceptedAfter, reissuedRootAfter, refusedAfter, supersededAfter + 1, 5) * SECOND;
  const manifest: BundleManifest = {
    sessionId: SESSION_ID,
    participants: ['clinic', 'lab-a'],
    startedAt: new Date(STARTED_AT).toISOString(),
    endedAt: new Date(endedAt).toISOString(),
    files: await hashTree(dir),
  };
  await writeFile(join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return {
    dir,
    jti: passport.claims.jti,
    ...(delegated === undefined ? {} : { leafJti: delegated.claims.jti }),
    ...(superseding === undefined ? {} : { supersededByJti: superseding.claims.jti }),
    expiresAt: (delegated ?? passport).claims.exp,
    endedAt,
  };
}

/** The exchange the proof and the passport are bound to. */
export { EXCHANGE_HASH, STARTED_AT };

/** One `{resource, scope, span}` in the OTLP JSON shape the signature covers (ADR-006 decision 2). */
function span(args: {
  node: 'clinic' | 'lab-a';
  name: string;
  index: number;
  /** Milliseconds; the span is an instant, so it starts and ends at the same one. */
  at: number;
  attributes?: Record<string, string | boolean>;
}): ReceiptPayload {
  const nanos = `${BigInt(args.at) * 1_000_000n}`;
  const host = args.node === 'clinic' ? CLINIC_HOST : LAB_HOST;
  return {
    resource: {
      attributes: [
        keyValue(RESOURCE_ATTRIBUTES.sessionId, SESSION_ID),
        keyValue(RESOURCE_ATTRIBUTES.spiffeId, `${args.node === 'clinic' ? CLINIC_SPIFFE : LAB_SPIFFE}/${INSTANCE}`),
        keyValue(RESOURCE_ATTRIBUTES.evidenceDigest, args.node === 'clinic' ? CLINIC_DIGEST : LAB_DIGEST),
        keyValue(RESOURCE_ATTRIBUTES.cloudBuild, 'api-6d36444'),
        keyValue(RESOURCE_ATTRIBUTES.evidenceHost, host),
      ],
    },
    scope: { name: 'cohort-agent' },
    span: {
      spanId: args.index.toString(16).padStart(16, '0'),
      name: args.name,
      startTimeUnixNano: nanos,
      endTimeUnixNano: nanos,
      attributes: Object.entries(args.attributes ?? {}).map(([key, value]) => keyValue(`cohort.${key}`, value)),
    },
  };
}

function keyValue(key: string, value: string | boolean): unknown {
  return { key, value: typeof value === 'boolean' ? { boolValue: value } : { stringValue: value } };
}

async function signAll(payloads: readonly ReceiptPayload[], key: NodeKeys['receipt']): Promise<string[]> {
  return await Promise.all(
    payloads.map((payload) =>
      signDetached(new TextEncoder().encode(receiptJcs(payload as never)), key.privateKey, key.kid),
    ),
  );
}

function signatureFile(payloads: readonly ReceiptPayload[], signatures: readonly string[]): string {
  return `${payloads
    .map((payload, index) =>
      JSON.stringify({ spanId: (payload.span as { spanId: string }).spanId, jws: signatures[index] }),
    )
    .join('\n')}\n`;
}
