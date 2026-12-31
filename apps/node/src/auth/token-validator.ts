import { sha256OfText } from '@cohort-agent/peer-attestation';
import { CONSOLE_ROLES, type ConsoleRole, type PackIdentityProvider } from '@cohort-agent/schemas';
import {
  createRemoteJWKSet,
  customFetch,
  decodeProtectedHeader,
  type FetchImplementation,
  type JWTPayload,
  jwtVerify,
} from 'jose';

import type { ConsoleActor } from './console-actor.js';

/**
 * Why a refusal is an enum, again.
 *
 * The same reasoning as `A2A_REFUSALS`: the answer crosses a boundary — here the
 * one between the node and a browser — so it carries the reason the request was
 * refused and nothing a sentence could go in. Four of them are the sign-in
 * screen's own states (SUP-1389): an unreachable provider is the node's
 * connection, a rejected token is the deployment's issuer settings disagreeing
 * with the provider's, a token with none of the three roles needs an officer in
 * the identity provider, and a stale authentication needs the person to
 * re-authenticate. One "unauthorized" would have sent all four to the same
 * person, who would have been the wrong one three times.
 *
 * `no-role` and `stale-auth` are a 403: the token verified, and what is missing
 * is authority. Everything else is a 401.
 */
export const TOKEN_REFUSALS = [
  'no-token',
  'malformed',
  'signature',
  'issuer',
  'audience',
  'expired',
  'not-yet-valid',
  'issued-in-the-future',
  'provider-unreachable',
  'no-role',
] as const;
export type TokenRefusal = (typeof TOKEN_REFUSALS)[number];

export type TokenVerdict = { ok: true; actor: ConsoleActor } | { ok: false; refusal: TokenRefusal };

/**
 * The clock skew every time check allows, in seconds (ADR-010 §1.2).
 *
 * One value for `exp`, `nbf` and `iat`, because they are one question — is this
 * token current — asked at three edges, and two tolerances would be two answers.
 */
export const CLOCK_SKEW_SECONDS = 60;

/** How fresh an authentication an officer write needs (ADR-010 §1.2, §6). */
export const OFFICER_AUTH_MAX_AGE_MS = 10 * 60_000;

/** What `fetch` is allowed to take for discovery, before the provider counts as unreachable. */
const DISCOVERY_TIMEOUT_MS = 5_000;

/**
 * The node's one enforcement point for the operator console (ADR-010 §1.2).
 *
 * It verifies an access token against the issuer the **signed pack** names, and
 * resolves the role from the claim that pack points at. Both halves come from
 * `trust.identityProvider`, which sits under the officer's signature, so pointing
 * a deployment at another issuer or at another role claim is a change somebody
 * signed rather than a change somebody deployed.
 *
 * What it does not do is as deliberate as what it does. It is not an OIDC client:
 * it never exchanges a code, never holds the client secret and never sees a
 * refresh token — that is the dashboard's, in its own container of the same Pod.
 * It does not read a role from a request body, does not trust the `kid` to name a
 * key it has not fetched from the issuer's own JWKS, and does not accept an
 * issuer by prefix: `iss` is compared by equality, because a provider whose
 * issuer follows the request's `Host` header cannot be pinned at all (§6).
 *
 * ## The JWKS
 *
 * Discovery is read once from `<issuer>/.well-known/openid-configuration` and
 * the document is required to name the configured issuer as its own — a provider
 * that disagrees with the pack about who it is has nothing more to say. The key
 * set is then `jose`'s `createRemoteJWKSet`, which caches it and re-fetches it
 * when a token arrives with a `kid` the cache does not hold. That is the correct
 * behaviour on a realm restore: a rebuilt realm is a `kid` the node has never
 * seen, refused until the refresh finds it (ADR-010 §6, Q17).
 */
export class TokenValidator {
  #provider: PackIdentityProvider;
  readonly #fetch: typeof fetch;
  readonly #cooldownMs: number;
  #keys?: KeySet;
  #discovery?: Promise<URL>;

  constructor(
    provider: PackIdentityProvider,
    options: { fetch?: typeof fetch; jwksCooldownMs?: number; jwksUri?: string } = {},
  ) {
    this.#provider = provider;
    this.#fetch = options.fetch ?? fetch;
    // `jose` waits this long before re-fetching a key set for an unknown `kid`.
    // Its own default is 30 seconds, which is right against a live realm and far
    // too long for a suite that rotates a key between two assertions.
    this.#cooldownMs = options.jwksCooldownMs ?? 30_000;
    if (options.jwksUri !== undefined) this.#discovery = Promise.resolve(new URL(options.jwksUri));
  }

  get provider(): PackIdentityProvider {
    return this.#provider;
  }

  /**
   * Point this validator at the provider an officer applied (ADR-010 §1.3, §5.4).
   *
   * The identity provider starts in the signed pack and may afterwards be changed
   * through the console under the officer role, recorded like every other change.
   * This is the other half of that: a node that applied a new issuer and kept
   * verifying against the old one would be a node whose officer moved the door
   * and whose lock did not follow — and the change would look applied, because
   * the ledger and the settings document would both say so.
   *
   * The discovery document and the key set are **dropped**, not merged: they are
   * the previous issuer's, and a cached JWKS that still verified a token after
   * the issuer moved would be the one thing this class exists to prevent. The
   * next request re-discovers, which is one extra round trip on the first call
   * after a change.
   *
   * A reconfiguration to the same issuer and client is a no-op, so an officer who
   * applied a display-name change does not cost the node its key set.
   */
  reconfigure(provider: PackIdentityProvider): void {
    const unchanged =
      this.#provider.issuer === provider.issuer &&
      this.#provider.clientId === provider.clientId &&
      this.#provider.audienceClaim === provider.audienceClaim &&
      this.#provider.roleClaim === provider.roleClaim &&
      JSON.stringify(this.#provider.roles) === JSON.stringify(provider.roles);
    this.#provider = provider;
    if (unchanged) return;
    this.#keys = undefined;
    this.#discovery = undefined;
  }

  /**
   * Verify one access token.
   *
   * The order is the order of what each check can conclude: a token that is not a
   * JWT at all cannot have an issuer, a signature that does not verify makes
   * every claim in it worthless, and a role is read only after the claims it sits
   * beside have been established.
   */
  async verify(token: string | undefined): Promise<TokenVerdict> {
    if (token === undefined || token.trim() === '') return { ok: false, refusal: 'no-token' };

    let jwks: KeySet;
    try {
      jwks = await this.#jwks();
    } catch {
      return { ok: false, refusal: 'provider-unreachable' };
    }

    let payload: JWTPayload;
    let kid: string | undefined;
    try {
      kid = decodeProtectedHeader(token).kid;
      const verified = await jwtVerify(token, jwks, {
        issuer: this.#provider.issuer,
        clockTolerance: CLOCK_SKEW_SECONDS,
        // The audience is checked below rather than here: a provider that cannot
        // put an audience on an access token at all is accepted on `azp`, and
        // only where the signed pack says so (ADR-010 §1.2).
      });
      payload = verified.payload;
    } catch (cause) {
      return { ok: false, refusal: refusalOf(cause) };
    }

    if (!this.#audienceHolds(payload)) return { ok: false, refusal: 'audience' };
    // `jose` checks `exp` and `nbf` and has no opinion about an `iat` in the
    // future. A token issued after now — beyond the skew — is a clock the node
    // cannot reason about, and `auth_time` would be in the future with it.
    if (typeof payload.iat === 'number' && payload.iat > nowSeconds() + CLOCK_SKEW_SECONDS) {
      return { ok: false, refusal: 'issued-in-the-future' };
    }

    const role = this.roleOf(payload);
    if (role === undefined) return { ok: false, refusal: 'no-role' };
    if (payload.exp === undefined || payload.sub === undefined) return { ok: false, refusal: 'malformed' };

    return {
      ok: true,
      actor: {
        subject: payload.sub,
        subjectHash: await sha256OfText(`${this.#provider.issuer}|${payload.sub}`),
        role,
        ...(displayNameOf(payload) === undefined ? {} : { displayName: displayNameOf(payload) }),
        ...(typeof payload.auth_time === 'number' ? { authTime: new Date(payload.auth_time * 1_000) } : {}),
        expiresAt: new Date(payload.exp * 1_000),
        issuer: this.#provider.issuer,
        tokenHash: await sha256OfText(token),
        ...(typeof payload.jti === 'string' ? { jti: payload.jti } : {}),
        ...(kid === undefined ? {} : { kid }),
        ...(typeof payload.acr === 'string' ? { acr: payload.acr } : {}),
        ...(stringsAt(payload, '/amr') === undefined ? {} : { amr: stringsAt(payload, '/amr') }),
      },
    };
  }

  /**
   * The role this token carries, or `undefined`.
   *
   * Three rules, all of them ADR-010 §1.2, and the first two exist because a real
   * realm's token is noisy: Keycloak always carries `default-roles-<realm>`,
   * `offline_access` and `uma_authorization`, so **a name outside the three the
   * pack configures is ignored** rather than refused. If several of the three are
   * present **the highest wins**, because the roles are a ladder and a person who
   * holds both `officer` and `viewer` holds the officer's authority. If none is
   * present the request has no role at all, which the caller answers 403 to.
   */
  roleOf(payload: JWTPayload): ConsoleRole | undefined {
    const names = stringsAt(payload, this.#provider.roleClaim);
    if (names === undefined) return undefined;
    const held = new Set(names);
    // `CONSOLE_ROLES` is the ladder, lowest first; the last match is the highest.
    return [...CONSOLE_ROLES].filter((role) => held.has(this.#provider.roles[role])).at(-1);
  }

  #audienceHolds(payload: JWTPayload): boolean {
    const expected = this.#provider.clientId;
    if (this.#provider.audienceClaim === 'azp') return payload.azp === expected;
    const audience = payload.aud;
    if (typeof audience === 'string') return audience === expected;
    return Array.isArray(audience) && audience.includes(expected);
  }

  /**
   * The issuer's key set, wrapped so that "the provider did not answer" stays
   * distinguishable from "this token does not verify".
   *
   * `jose` resolves the key inside `jwtVerify`, so without the wrapper every
   * failure of the fetch arrives at `refusalOf` looking like a bad token. The two
   * refusals the resolver is allowed to make about the **token** pass through
   * untouched — a `kid` the issuer does not publish, and a key set with two keys
   * matching one header — and everything else is the issuer being unreadable.
   */
  async #jwks(): Promise<KeySet> {
    if (this.#discovery === undefined) this.#discovery = this.#discover();
    const uri = await this.#discovery;
    if (this.#keys === undefined) {
      // The injected `fetch`, so a suite that drives the key set drives the path
      // the node actually takes to it.
      const fetcher: FetchImplementation = (url, options) => this.#fetch(url, options);
      const keys = createRemoteJWKSet(uri, { cooldownDuration: this.#cooldownMs, [customFetch]: fetcher });
      this.#keys = Object.assign(async (...args: Parameters<KeySet>) => {
        try {
          return await keys(...args);
        } catch (cause) {
          if (TOKEN_SIDE_JWKS_CODES.has((cause as { code?: string }).code ?? '')) throw cause;
          throw new JwksUnavailable(cause);
        }
      }, keys);
    }
    return this.#keys;
  }

  /**
   * `jwks_uri`, from the issuer's own discovery document.
   *
   * The document has to name the configured issuer as its `issuer`, or the node
   * is reading a provider that disagrees with the signed pack about who it is.
   * A failure here is cached as a failure for exactly one request: `#discovery`
   * is cleared, so an identity provider that was starting up is reached on the
   * next attempt rather than being unreachable for the life of the process.
   */
  async #discover(): Promise<URL> {
    const url = new URL(`${this.#provider.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
    try {
      const response = await this.#fetch(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      const document = (await response.json()) as { issuer?: unknown; jwks_uri?: unknown };
      if (document.issuer !== this.#provider.issuer) {
        throw new Error(`${url} names a different issuer than the signed pack does`);
      }
      if (typeof document.jwks_uri !== 'string') throw new Error(`${url} carries no jwks_uri`);
      return new URL(document.jwks_uri);
    } catch (cause) {
      this.#discovery = undefined;
      throw cause;
    }
  }
}

/**
 * The issuer did not answer when its key set was needed.
 *
 * Its own type because the key set is fetched **inside** `jwtVerify`, where a
 * failure is indistinguishable from a bad token unless it is marked: `jose` 6
 * lets a network failure in the resolver propagate as the raw `TypeError: fetch
 * failed` with no `code`, and a non-200 as a `JOSEError` with
 * `ERR_JOSE_GENERIC`. Both landed in `refusalOf`'s default branch and were
 * reported as `malformed` — a 401 telling a person their deployment's issuer
 * settings disagree with the provider, for an outage (CTO review of PR #97).
 *
 * The case is not the discovery path, which was already covered: it is the
 * re-fetch `jose` makes when a token arrives with an unknown `kid`, or when the
 * cached key set has aged past `cacheMaxAge`. On a realm that was restarted or
 * restored, that is exactly when it happens.
 */
/**
 * The resolver `jose` calls to turn a JWS header into a key.
 *
 * Named because this file wraps one: `jose` 6.1 types it inline on
 * `createRemoteJWKSet`'s return and exports no name for it.
 */
type KeySet = ReturnType<typeof createRemoteJWKSet>;

/**
 * The two things the key set may conclude about a **token** rather than about the
 * issuer: a `kid` it does not publish, and a key set in which two keys match one
 * header. Everything else out of the resolver is the issuer being unreadable.
 */
const TOKEN_SIDE_JWKS_CODES = new Set(['ERR_JWKS_NO_MATCHING_KEY', 'ERR_JWKS_MULTIPLE_MATCHING_KEYS']);

class JwksUnavailable extends Error {
  constructor(cause: unknown) {
    super(`the issuer's key set could not be read: ${(cause as Error)?.message ?? String(cause)}`);
    this.name = 'JwksUnavailable';
  }
}

/** ADR-010 §1.2: an officer's write needs an authentication inside ten minutes. */
export function authenticationIsFresh(actor: ConsoleActor, now: Date = new Date()): boolean {
  if (actor.authTime === undefined) return false;
  const age = now.getTime() - actor.authTime.getTime();
  return age >= -CLOCK_SKEW_SECONDS * 1_000 && age <= OFFICER_AUTH_MAX_AGE_MS;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1_000);
}

/**
 * Which of `jose`'s refusals this was.
 *
 * By error code rather than by message: the codes are the library's published
 * contract and a message is not, and the sign-in screen draws a different screen
 * for a provider whose keys do not verify this token than for one whose clock
 * has run out.
 */
function refusalOf(cause: unknown): TokenRefusal {
  if (cause instanceof JwksUnavailable) return 'provider-unreachable';
  const code = (cause as { code?: string }).code;
  switch (code) {
    case 'ERR_JWT_EXPIRED':
      return 'expired';
    case 'ERR_JWT_CLAIM_VALIDATION_FAILED':
      return (cause as { claim?: string }).claim === 'nbf' ? 'not-yet-valid' : 'issuer';
    case 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED':
    case 'ERR_JWKS_NO_MATCHING_KEY':
      return 'signature';
    case 'ERR_JWKS_TIMEOUT':
    case 'ERR_JWKS_MULTIPLE_MATCHING_KEYS':
      return 'provider-unreachable';
    default:
      return 'malformed';
  }
}

/** `name`, else `preferred_username`. Never `email`: a published receipt carries neither. */
function displayNameOf(payload: JWTPayload): string | undefined {
  for (const claim of ['name', 'preferred_username'] as const) {
    const value = payload[claim];
    if (typeof value === 'string' && value.trim() !== '') return value.slice(0, 200);
  }
  return undefined;
}

/**
 * The array of strings at an RFC 6901 pointer, or `undefined`.
 *
 * `undefined` for anything that is not an array of strings — a claim the provider
 * spells differently, a single string, an object — because "this token names no
 * role" and "this token's roles are shaped oddly" are the same fact as far as the
 * node is concerned: there is no role to act on, which is a 403 and not a crash.
 */
function stringsAt(payload: JWTPayload, pointer: string): readonly string[] | undefined {
  let value: unknown = payload;
  for (const raw of pointer.split('/').slice(1)) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  if (!Array.isArray(value)) return undefined;
  const names = value.filter((name): name is string => typeof name === 'string');
  return names.length === value.length ? names : undefined;
}
