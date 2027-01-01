import type { ConsoleRole } from '@cohort-agent/schemas';

/**
 * Who a `/internal/console/*` or `/internal/session/*` request arrived as, after
 * the node verified the token it carried (ADR-010 §1.2).
 *
 * Everything on it is read off the verified token. Nothing is read off the
 * request body, and nothing is derived from the dashboard: the dashboard is the
 * OIDC client, the node is the enforcement point, and a role a body names is
 * ignored (§1.4).
 *
 * The hashes and the `jti` are here because they are what a change receipt
 * records — `actor.subject_hash`, `actor.token_hash`, `actor.token_jti`,
 * `actor.auth_time`, `actor.acr`, `actor.amr`, `idp.issuer`, `idp.kid`
 * (§2.3) — and the guard is the one place that has the token to take them from.
 * The applied changes those receipts belong to are SUP-1380's; this version
 * authenticates, authorizes and serves them at `whoami`.
 */
export interface ConsoleActor {
  /** `sub`, kept in the process and never served or published. */
  readonly subject: string;
  /** `sha256(iss + "|" + sub)`, in this repository's `sha256/<base64url>` framing. */
  readonly subjectHash: string;
  readonly role: ConsoleRole;
  /** `name`, else `preferred_username`, else absent. */
  readonly displayName?: string;
  /** `auth_time` — when this person last actually authenticated. */
  readonly authTime?: Date;
  /** `exp` of the access token this request carried. */
  readonly expiresAt: Date;
  readonly issuer: string;
  /** `sha256(access token)`, for the receipt of a change this token authorized. */
  readonly tokenHash: string;
  readonly jti?: string;
  /** The JWKS key the signature verified against. */
  readonly kid?: string;
  readonly acr?: string;
  readonly amr?: readonly string[];
  /**
   * What the provider's own deployment attested to when this node last read the
   * key set that verified this token (ADR-010 §6, SUP-1422).
   *
   * The **observed** digest and never the declared one. It is on the actor rather
   * than read from the settings at each receipt site for exactly that reason: the
   * settings hold what the officer approved, and what a receipt has to carry is
   * what the node saw. Absent where the signed document pins no evidence for the
   * provider — the absence `verify` prints as "identity provider: not attested".
   */
  readonly idpEvidenceDigest?: string;
}

/** The key the guard puts the actor under on the request object. */
export const CONSOLE_ACTOR = 'cohortConsoleActor';

/** The actor a handler was reached with, or `undefined` on a node with no provider. */
export function actorOf(request: unknown): ConsoleActor | undefined {
  if (request === null || typeof request !== 'object') return undefined;
  return (request as Record<string, unknown>)[CONSOLE_ACTOR] as ConsoleActor | undefined;
}

/**
 * The actor, as a published receipt carries them (ADR-010 §2.3).
 *
 * One declaration for every receipt of an authorized change — `boundary.applied`,
 * `settings.applied`, `key.rotated`, `session.started`, `session.stopped` — because
 * the list is what the record promises a reader: a role, an opaque subject hash, a
 * hash of the token, the issuer that authenticated it and the key that verified it,
 * and **no** name, e-mail or free text. A second copy of this per call site is how
 * one of them ends up publishing a `preferred_username`.
 *
 * `idp.evidence_digest` is present where §6 pins the identity provider's own
 * deployment and the node verified it before reading that provider's keys; absent
 * where the provider is a service nobody attests, which the absence says rather
 * than a placeholder. It comes off the actor, which is to say off the
 * observation — a receipt that read it from the settings instead would state the
 * digest an officer approved as though the node had seen it (SUP-1422).
 */
export function actorAttributes(actor: ConsoleActor): Record<string, string | number | boolean | string[]> {
  return {
    'actor.role': actor.role,
    'actor.subject_hash': actor.subjectHash,
    'actor.token_hash': actor.tokenHash,
    ...(actor.jti === undefined ? {} : { 'actor.token_jti': actor.jti }),
    ...(actor.authTime === undefined ? {} : { 'actor.auth_time': actor.authTime.toISOString() }),
    'idp.issuer': actor.issuer,
    ...(actor.kid === undefined ? {} : { 'idp.kid': actor.kid }),
    ...(actor.acr === undefined ? {} : { 'actor.acr': actor.acr }),
    ...(actor.amr === undefined ? {} : { 'actor.amr': [...actor.amr] }),
    ...(actor.idpEvidenceDigest === undefined ? {} : { 'idp.evidence_digest': actor.idpEvidenceDigest }),
  };
}
