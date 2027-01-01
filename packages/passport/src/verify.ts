import { importPublicKey } from '@cohort-agent/peer-attestation';
import {
  MAX_PASSPORT_DEPTH,
  PASSPORT_JWT_TYP,
  PASSPORT_MAX_LIFETIME_SECONDS,
  type PassportClaims,
  passportClaimsSchema,
} from '@cohort-agent/schemas';
import { compactVerify, decodeJwt, decodeProtectedHeader, type JWK } from 'jose';

import { type PassportRefusal, refuse } from './errors.js';
import { narrowingViolations, scopeHash } from './scope.js';

/** The identity key of one issuer, and how the verifier came by it. */
export interface IssuerKey {
  /** The workload SVID the issuer's identity document publishes. */
  svid: string;
  jwk: JWK;
  /** RFC 7638 thumbprint, which the document labels the key with. */
  kid: string;
  /**
   * `caller` — the document the gate fetched while attesting this very caller.
   * `attested-peer` — a document this node fetched and attested itself, over a pinned channel,
   * to check a link whose issuer it never talked to (ADR-005 item 4).
   */
  source: 'caller' | 'attested-peer';
}

export type IssuerResolution = { ok: true; issuer: IssuerKey } | { ok: false; detail: string };

/**
 * How a verifier obtains the identity key of a link's issuer.
 *
 * A function rather than a store: for the caller the document is already in hand, and for a
 * root issuer the receiver never talked to — Pharma, seen from a lab — obtaining it means
 * running the same pinned-channel attestation the handshake runs, which is the node's business
 * and not this package's. The consequence is in the design: every lab's organization pack pins
 * Pharma's cloud root and approved digest, or the root link is unverifiable.
 *
 * The `kid` the link names is passed beside the SVID, and a resolver may use it to choose among
 * the keys one deployment publishes for that SVID (SUP-1430). A live node never needs it — the
 * document it attested is the process it is talking to — but a reader of a **recorded** session
 * does: the identity key is per process, a persistent session store outlives the process, and a
 * deployment whose instance segment is pinned by its chart publishes one SVID across every
 * lifetime of it. Whatever a resolver answers is still held to the checks below: the SVID it
 * publishes must be the one the link names, and the `kid` must be the one that signed it.
 */
export type ResolveIssuer = (svid: string, kid?: string) => Promise<IssuerResolution>;

export interface VerifiedLink {
  token: string;
  claims: PassportClaims;
  /** `sha256/<base64url>` over the canonical scope — what `passport.verify` records. */
  scopeHash: string;
  issuerSource: IssuerKey['source'];
}

export interface VerifiedChain {
  /** Root first, the presented link last. */
  links: readonly VerifiedLink[];
  root: VerifiedLink;
  leaf: VerifiedLink;
}

export type ChainVerdict = { ok: true; chain: VerifiedChain } | PassportRefusal;

export interface VerifyChainParams {
  /** The tokens as presented, root first. */
  chain: readonly string[];
  /** This node's own workload SVID: every leaf must be addressed to it and nothing else. */
  audience: string;
  /** The exchange request this chain was presented with (architecture 4.3). */
  exchangeHash: string;
  /** The key that signed the `HandshakeProve` — the leaf's `cnf.jkt` must be it. */
  holderKid: string;
  resolveIssuer: ResolveIssuer;
  /** The deepest chain this organization's officer accepts (`passportScope.depth` in the pack). */
  maxDepth?: number;
  now?: Date;
  /** Tolerance for clock skew between two clouds. */
  clockToleranceSeconds?: number;
}

const DEFAULT_CLOCK_TOLERANCE_SECONDS = 60;

/**
 * Verify a presented passport chain (ADR-005 item 4).
 *
 * The order is the argument: every link's signature is checked against the identity key of the
 * issuer **the verifier resolved for itself**, never a key the token names; then each link's
 * own claims; then the adjacency rules that make the chain a chain — the parent authorised
 * this issuer, the task is the same task, the depth advanced by one, the scope narrowed; then
 * the leaf's binding to this node, this request and the key that proved possession.
 *
 * A chain that passes carries one fact worth the whole mechanism: nothing downstream of the
 * originating request can hold more than that request carried.
 */
export async function verifyPassportChain(params: VerifyChainParams): Promise<ChainVerdict> {
  const now = params.now ?? new Date();
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const tolerance = params.clockToleranceSeconds ?? DEFAULT_CLOCK_TOLERANCE_SECONDS;
  const maxDepth = Math.min(params.maxDepth ?? MAX_PASSPORT_DEPTH, MAX_PASSPORT_DEPTH);

  if (params.chain.length === 0) {
    return refuse(
      'pre-check',
      'passport.missing',
      'the caller presented no passport, so the scope its request claims is backed by nothing',
    );
  }
  if (params.chain.length > maxDepth + 1) {
    return refuse(
      'pre-check',
      'passport.chain-too-long',
      `the chain has ${params.chain.length} links where this organization accepts at most ${maxDepth + 1}`,
    );
  }

  const links: VerifiedLink[] = [];
  for (const [index, token] of params.chain.entries()) {
    const link = await verifyLink({ token, index, nowSeconds, tolerance, resolveIssuer: params.resolveIssuer });
    if ('ok' in link && link.ok === false) return link;
    links.push(link as VerifiedLink);
  }

  const root = links[0] as VerifiedLink;
  const leaf = links[links.length - 1] as VerifiedLink;

  if (root.claims.task.depth !== 0) {
    return refuse(
      'narrowing',
      'passport.chain-broken',
      `the first link is at depth ${root.claims.task.depth}; a chain that does not start at its root cannot be checked`,
      0,
    );
  }
  if (root.claims.task.parentJti !== undefined) {
    return refuse('narrowing', 'passport.chain-broken', 'the first link names a parent that was not presented', 0);
  }
  if (root.claims.act !== undefined) {
    return refuse(
      'narrowing',
      'passport.chain-broken',
      'the first link names an actor, so it is a delegation presented without its parent',
      0,
    );
  }
  if (root.claims.sub !== root.claims.iss) {
    return refuse(
      'narrowing',
      'passport.chain-broken',
      `the root was issued by ${root.claims.iss} for ${root.claims.sub}; a root is a node's own request`,
      0,
    );
  }

  for (let index = 1; index < links.length; index += 1) {
    const parent = links[index - 1] as VerifiedLink;
    const child = links[index] as VerifiedLink;
    const broken = chainBreak(parent.claims, child.claims);
    if (broken !== undefined) return refuse('narrowing', 'passport.chain-broken', broken, index);

    const violations = narrowingViolations(parent.claims.scope, child.claims.scope);
    if (violations.length > 0) {
      return refuse(
        'narrowing',
        'passport.scope-widened',
        violations.map((violation) => `${violation.rule}: ${violation.detail}`).join('; '),
        index,
      );
    }
  }

  if (leaf.claims.task.depth > maxDepth) {
    return refuse(
      'narrowing',
      'passport.depth-exceeded',
      `the passport is at depth ${leaf.claims.task.depth} where this organization accepts at most ${maxDepth}`,
      links.length - 1,
    );
  }

  const leafIndex = links.length - 1;
  if (leaf.claims.aud !== params.audience) {
    return refuse(
      'claims',
      'passport.audience-mismatch',
      `the passport is addressed to ${leaf.claims.aud}, and this node is ${params.audience}`,
      leafIndex,
    );
  }
  if (leaf.claims.cnf.jkt !== params.holderKid) {
    return refuse(
      'binding',
      'passport.holder-mismatch',
      `the passport is bound to key ${leaf.claims.cnf.jkt}, and the handshake was proven with ${params.holderKid}`,
      leafIndex,
    );
  }
  if (leaf.claims.exchange.hash !== params.exchangeHash) {
    return refuse(
      'binding',
      'passport.exchange-mismatch',
      `the passport is bound to exchange ${leaf.claims.exchange.hash} and this session is ${params.exchangeHash}`,
      leafIndex,
    );
  }

  return { ok: true, chain: { links, root, leaf } };
}

/**
 * The chain a later message declares, against the chain its receiver admitted at prove time
 * (SUP-1401).
 *
 * A `LabRequest` carries `passportChain` — by architecture 5.1 the credential the data leg is
 * driven under — and until this existed nothing on the receiving side read it: the caller, the
 * exchange and the gate session were all checked against the agreement, and the one field that
 * names a credential was taken on the message's word. A chain that is never compared is a
 * declared binding that cannot be wrong, which is a fail-open on the message's integrity even
 * where authorization is unaffected.
 *
 * No token is read, deliberately. The only chain an admitted exchange may be driven under is the
 * one that was already verified against the issuers, the audience and the holder's key when it
 * was presented (`verifyPassportChain`), so the question here is identity with that chain and not
 * validity of another: re-verifying would be a second chance for a chain nobody admitted to pass.
 *
 * `undefined` when the declared chain is the admitted one — the shape the node's call sites read
 * as "nothing to refuse". An admitted chain that is empty refuses everything, which is the
 * fail-closed direction: a receiver that holds no chain for an exchange has nothing a message
 * could match, and the same direction `request-basis` fails in on the sending side.
 */
export function declaredChainRefusal(
  declared: readonly string[],
  admitted: readonly string[],
): PassportRefusal | undefined {
  if (admitted.length === 0) {
    return refuse(
      'binding',
      'passport.chain-not-admitted',
      'this node holds no admitted chain for the exchange the message names',
    );
  }
  if (declared.length !== admitted.length) {
    return refuse(
      'binding',
      'passport.chain-not-admitted',
      `the message declares ${declared.length} link(s) where ${admitted.length} were admitted`,
    );
  }
  for (const [index, link] of declared.entries()) {
    if (link !== admitted[index]) {
      return refuse(
        'binding',
        'passport.chain-not-admitted',
        'the message declares a chain this node admitted for no exchange of this caller',
        index,
      );
    }
  }
  return undefined;
}

async function verifyLink(args: {
  token: string;
  index: number;
  nowSeconds: number;
  tolerance: number;
  resolveIssuer: ResolveIssuer;
}): Promise<VerifiedLink | PassportRefusal> {
  const { token, index, nowSeconds, tolerance } = args;

  let header: { alg?: string; kid?: string; typ?: string };
  let payload: unknown;
  try {
    header = decodeProtectedHeader(token);
    payload = decodeJwt(token);
  } catch (error) {
    return refuse('decode', 'passport.malformed', (error as Error).message, index);
  }

  if (header.alg !== 'ES256') {
    return refuse(
      'decode',
      'passport.unsupported-algorithm',
      `the link is signed with ${String(header.alg)}; this application signs passports with ES256 and reads nothing else`,
      index,
    );
  }
  if (header.typ !== PASSPORT_JWT_TYP) {
    return refuse(
      'decode',
      'passport.malformed',
      `the link declares typ ${String(header.typ)}, not ${PASSPORT_JWT_TYP}`,
      index,
    );
  }

  const parsed = passportClaimsSchema.safeParse(payload);
  if (!parsed.success) {
    return refuse(
      'decode',
      'passport.malformed',
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`).join('; '),
      index,
    );
  }
  const claims = parsed.data;

  // The key comes from the issuer the verifier resolved, never from the token.
  const resolution = await args.resolveIssuer(claims.iss, header.kid);
  if (!resolution.ok) {
    return refuse('issuer', 'passport.issuer-unresolved', resolution.detail, index);
  }
  if (resolution.issuer.svid !== claims.iss) {
    return refuse(
      'issuer',
      'passport.issuer-mismatch',
      `${claims.iss} resolved to a deployment that publishes ${resolution.issuer.svid}`,
      index,
    );
  }
  if (header.kid !== resolution.issuer.kid) {
    return refuse(
      'signature',
      'passport.key-mismatch',
      `the link is signed by ${String(header.kid)} where ${claims.iss} publishes identity key ${resolution.issuer.kid}`,
      index,
    );
  }

  try {
    const key = await importPublicKey(resolution.issuer.jwk, resolution.issuer.kid);
    await compactVerify(token, key, { algorithms: ['ES256'] });
  } catch (error) {
    return refuse('signature', 'passport.signature', (error as Error).message, index);
  }

  if (claims.iat > nowSeconds + tolerance) {
    return refuse('claims', 'passport.not-yet-valid', `the link was issued at ${claims.iat}, in the future`, index);
  }
  if (claims.exp <= nowSeconds - tolerance) {
    return refuse('claims', 'passport.expired', `the link expired at ${claims.exp}`, index);
  }
  if (claims.exp - claims.iat > PASSPORT_MAX_LIFETIME_SECONDS) {
    return refuse(
      'claims',
      'passport.lifetime-too-long',
      `the link lives for ${claims.exp - claims.iat}s where ${PASSPORT_MAX_LIFETIME_SECONDS}s is the bound`,
      index,
    );
  }
  if (Math.floor(Date.parse(claims.scope.notAfter) / 1000) < claims.exp) {
    return refuse(
      'claims',
      'passport.expired',
      `the scope is notAfter ${claims.scope.notAfter}, before the ${claims.exp} the link claims`,
      index,
    );
  }
  if (claims.scope.kMin > claims.scope.kMax) {
    return refuse(
      'claims',
      'passport.scope-empty',
      `the scope has kMin ${claims.scope.kMin} above kMax ${claims.scope.kMax} and permits nothing`,
      index,
    );
  }
  if (claims.cnf.jkt !== resolution.issuer.kid) {
    return refuse(
      'binding',
      'passport.holder-mismatch',
      `${claims.iss} issued the link to a holder of key ${claims.cnf.jkt} but publishes ${resolution.issuer.kid}`,
      index,
    );
  }

  return {
    token,
    claims,
    scopeHash: await scopeHash(claims.scope),
    issuerSource: resolution.issuer.source,
  };
}

/** The adjacency rules that make two links one chain. Prose on failure, `undefined` on success. */
function chainBreak(parent: PassportClaims, child: PassportClaims): string | undefined {
  if (child.task.parentJti !== parent.jti) {
    return `the link names parent ${String(child.task.parentJti)} where the link before it is ${parent.jti}`;
  }
  if (child.iss !== parent.aud) {
    // The one rule that makes the chain unforgeable in the middle: the parent said who may
    // delegate it, and only that workload's own key can sign the next link.
    return `${parent.jti} authorised ${parent.aud} and the next link was issued by ${child.iss}`;
  }
  if (child.task.depth !== parent.task.depth + 1) {
    return `depth went from ${parent.task.depth} to ${child.task.depth}, and a delegation advances it by one`;
  }
  if (child.task.id !== parent.task.id) {
    return `the link is for task ${child.task.id} and its parent is for ${parent.task.id}`;
  }
  if (child.sub !== parent.sub) {
    return `the link is about ${child.sub} and its parent is about ${parent.sub}`;
  }
  if (child.task.purpose !== parent.task.purpose) {
    return `the link was issued for ${child.task.purpose} and its parent for ${parent.task.purpose}`;
  }
  if (child.act?.sub !== child.iss) {
    return `the link names ${String(child.act?.sub)} as the acting party where it was issued by ${child.iss}`;
  }
  if (child.exp > parent.exp) {
    return `the link expires at ${child.exp}, after the ${parent.exp} of its parent`;
  }
  return undefined;
}
