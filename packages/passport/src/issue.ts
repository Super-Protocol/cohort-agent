import { randomBytes } from 'node:crypto';

import type { NodeKey } from '@cohort-agent/peer-attestation';
import {
  type ExchangePurpose,
  MAX_PASSPORT_DEPTH,
  PASSPORT_JWT_TYP,
  PASSPORT_MAX_LIFETIME_SECONDS,
  type PassportClaims,
  type PassportScope,
  passportClaimsSchema,
} from '@cohort-agent/schemas';
import { SignJWT } from 'jose';

import { PassportIssueError } from './errors.js';
import { isEmptyScope, narrowingViolations, normaliseScope } from './scope.js';

export interface IssuedPassport {
  /** Compact JWS. The chain that travels is the parent's tokens plus this one. */
  token: string;
  claims: PassportClaims;
}

/** Who is signing, and the facts every link records about the signer's own boundary. */
export interface PassportIssuer {
  /** The issuer's own workload SVID — `iss`, and `cnf.jkt` is this key's thumbprint. */
  svid: string;
  /** The identity key generated inside the workload (ADR-001 item 3), non-extractable. */
  key: NodeKey;
  /** The meaning hash of the issuer's signed policy set, and the officer who signed it. */
  policy: { hash: string; signer: string };
}

export interface RootPassportParams {
  issuer: PassportIssuer;
  /** The peer's workload SVID, as its attested identity document publishes it. */
  audience: string;
  scope: PassportScope;
  purpose: ExchangePurpose;
  /** SHA-256 over the canonical AuthZEN request this passport is issued for. */
  exchangeHash: string;
  taskId?: string;
  now?: Date;
  lifetimeSeconds?: number;
}

export interface DelegatedPassportParams {
  issuer: PassportIssuer;
  /** The verified claims of the link this one narrows from. */
  parent: PassportClaims;
  audience: string;
  /** The child scope. Equal to the parent's is allowed; wider is not. */
  scope: PassportScope;
  exchangeHash: string;
  now?: Date;
  lifetimeSeconds?: number;
}

/**
 * The root of a chain: the task-bound token a node issues for its own originating request.
 *
 * Depth 0, no `act`, and `sub` is the issuer itself — it is this node's request. The scope is
 * the bound the organization's privacy officer signed into its pack, narrowed to what the
 * request actually asks for, and nothing downstream can get past it.
 */
export async function issueRootPassport(params: RootPassportParams): Promise<IssuedPassport> {
  const now = params.now ?? new Date();
  const scope = normaliseScope(params.scope);
  assertIssuable(scope);

  return await sign(params.issuer, {
    iss: params.issuer.svid,
    sub: params.issuer.svid,
    aud: params.audience,
    iat: seconds(now),
    exp: expiryOf(now, params.lifetimeSeconds, scope),
    jti: freshId(),
    cnf: { jkt: params.issuer.key.kid },
    task: { id: params.taskId ?? freshId(), purpose: params.purpose, depth: 0 },
    scope,
    policy: { ...params.issuer.policy },
    exchange: { hash: params.exchangeHash },
  });
}

/**
 * A child of a verified parent (ADR-005 item 3).
 *
 * The narrowing is checked here, by the issuer, before anything is signed: a node that would
 * hand a peer more than it holds has a bug, and the bug must not leave the process as a token.
 * Every receiver re-checks it anyway, because an issuer that skipped this check is exactly the
 * case the chain exists to catch.
 *
 * `sub` is carried over unchanged — the task stays the originating node's request however far
 * it travels — and `act.sub` names this issuer as the party acting on that subject's behalf,
 * which is RFC 8693's shape for delegation.
 */
export async function issueDelegatedPassport(params: DelegatedPassportParams): Promise<IssuedPassport> {
  const now = params.now ?? new Date();
  const scope = normaliseScope(params.scope);
  assertIssuable(scope);

  const violations = narrowingViolations(params.parent.scope, scope);
  if (violations.length > 0) {
    throw new PassportIssueError(
      `delegating ${params.parent.jti} would widen its scope, which the narrowing rule forbids`,
      violations.map((violation) => `${violation.rule}: ${violation.detail}`),
    );
  }

  const depth = params.parent.task.depth + 1;
  if (depth > MAX_PASSPORT_DEPTH) {
    throw new PassportIssueError(
      `delegating ${params.parent.jti} would reach depth ${depth}, past the bound of ${MAX_PASSPORT_DEPTH}`,
    );
  }

  return await sign(params.issuer, {
    iss: params.issuer.svid,
    sub: params.parent.sub,
    aud: params.audience,
    iat: seconds(now),
    // Never later than the parent: a delegation cannot outlive what it came from.
    exp: Math.min(expiryOf(now, params.lifetimeSeconds, scope), params.parent.exp),
    jti: freshId(),
    cnf: { jkt: params.issuer.key.kid },
    task: {
      id: params.parent.task.id,
      purpose: params.parent.task.purpose,
      depth,
      parentJti: params.parent.jti,
    },
    scope,
    policy: { ...params.issuer.policy },
    exchange: { hash: params.exchangeHash },
    act: { sub: params.issuer.svid },
  });
}

/**
 * The scope a delegation starts from: the parent's, with the request's own narrowing applied.
 *
 * A delegating node asks a peer about fewer attribute classes than it was granted and for one
 * output kind, so the child's scope is the intersection rather than a copy — "the same scope,
 * minus what this leg does not need" is itself a narrowing, and it is the one the storyboard
 * shows (SUP-1245's `parentScope`).
 */
export function narrowedFor(
  parent: PassportScope,
  request: { attributeClasses: readonly string[]; outputKind: string; roundingWidth: number },
): PassportScope {
  // Intersections, with no fallback: a leg that asks about a class this node was not granted
  // leaves an empty set, the published schema refuses it and the issuer throws. "I could not
  // delegate that" is the right answer, and a quiet widening to the parent's set is not.
  return normaliseScope({
    ...parent,
    attributeClasses: parent.attributeClasses.filter((member) => request.attributeClasses.includes(member)),
    outputKinds: parent.outputKinds.filter((member) => member === request.outputKind),
    roundingWidthMin: Math.max(parent.roundingWidthMin, request.roundingWidth),
  });
}

/** 16 hex characters: a `jti` or a task id, as the schema and the dashboard write them. */
export function freshId(): string {
  return randomBytes(8).toString('hex');
}

async function sign(issuer: PassportIssuer, claims: PassportClaims): Promise<IssuedPassport> {
  const parsed = passportClaimsSchema.safeParse(claims);
  if (!parsed.success) {
    throw new PassportIssueError(
      'the claims this node assembled do not match the published passport schema',
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    );
  }

  const token = await new SignJWT(parsed.data as unknown as Record<string, unknown>)
    .setProtectedHeader({ alg: 'ES256', kid: issuer.key.kid, typ: PASSPORT_JWT_TYP })
    .sign(issuer.key.privateKey);

  return { token, claims: parsed.data };
}

function assertIssuable(scope: PassportScope): void {
  if (isEmptyScope(scope)) {
    throw new PassportIssueError(`a scope with kMin ${scope.kMin} above kMax ${scope.kMax} permits nothing`);
  }
}

/**
 * `exp` is the earlier of the lifetime ceiling and the scope's own `notAfter`, so the two can
 * never disagree about when the passport stops being one.
 */
function expiryOf(now: Date, lifetimeSeconds: number | undefined, scope: PassportScope): number {
  const lifetime = Math.min(lifetimeSeconds ?? PASSPORT_MAX_LIFETIME_SECONDS, PASSPORT_MAX_LIFETIME_SECONDS);
  const expiry = Math.min(seconds(now) + lifetime, Math.floor(Date.parse(scope.notAfter) / 1000));
  if (expiry <= seconds(now)) {
    throw new PassportIssueError(
      `a scope that is notAfter ${scope.notAfter} has already expired at ${now.toISOString()}`,
    );
  }
  return expiry;
}

function seconds(at: Date): number {
  return Math.floor(at.getTime() / 1000);
}
