import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { type IdentityProvider, identityProviderSchema } from '@cohort-agent/schemas';
import { createRemoteJWKSet, type JWTPayload, jwtVerify } from 'jose';

import type { DashboardConfig } from './config';

/**
 * The dashboard's half of ADR-010 §1: it is the **confidential OIDC client**, and
 * the node is the enforcement point.
 *
 * The division is the whole design and it is worth stating where the code is. The
 * dashboard redirects a browser to the organization's issuer, exchanges the code
 * on the server with the client secret, and keeps the tokens in a server-side
 * session (`session.ts`) behind an `HttpOnly` cookie, so **no token ever reaches
 * browser JavaScript**. It then forwards the access token to the node over
 * loopback as `Authorization: Bearer`. It decides nothing: the node verifies that
 * token again on every request and answers 401 or 403 on its own authority
 * (§1.2). A screen here that drew a control the node refuses would be a dead
 * control with a role on it, which is why `whoami` is the only thing the
 * rendering is derived from.
 *
 * Which provider is **not** this container's choice either: it reads it from
 * `GET /internal/console/identity-provider`, which serves the signed
 * `trust.identityProvider` out of the pack. The only thing the dashboard reads
 * out of the pack itself is the client secret, which is a credential and is
 * therefore outside the officer's signature (§1.3, SUP-1296).
 */

/** What the issuer's discovery document has to carry for a sign-in to be possible. */
export interface Discovery {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  readonly endSessionEndpoint?: string;
}

export class OidcError extends Error {
  readonly reason: 'unreachable' | 'rejected';

  constructor(message: string, reason: 'unreachable' | 'rejected') {
    super(message);
    this.name = 'OidcError';
    this.reason = reason;
  }
}

/** How long a read of the provider or of its discovery document may take. */
const TIMEOUT_MS = 5_000;

/**
 * The provider this deployment authorizes through, or `null`.
 *
 * `null` means the node's pack names none, which is not a failure: it is every
 * deployment before stage 2, and the console it serves is the read-only one of
 * ADR-009 with its proposal writes. The dashboard draws no door in that case, so
 * the whole of this file is inert.
 *
 * Deliberately not cached across requests. The provider becomes an organization
 * setting an officer can change (ADR-010 §5.4), and a dashboard that cached it
 * for the life of the process would keep sending people to the old issuer after a
 * change the node has already recorded.
 */
export async function readIdentityProvider(
  config: DashboardConfig,
  fetcher: typeof fetch = fetch,
): Promise<IdentityProvider | null> {
  try {
    const response = await fetcher(new URL('/internal/console/identity-provider', config.nodeUrl), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    // 404 is the node saying this deployment authorizes nothing through a
    // provider, which is an answer and not an outage.
    if (response.status === 404) return null;
    if (!response.ok) throw new OidcError(`the node answered ${response.status}`, 'unreachable');
    return identityProviderSchema.parse(await response.json());
  } catch (cause) {
    if (cause instanceof OidcError) throw cause;
    throw new OidcError(`the node did not serve its identity provider: ${(cause as Error).message}`, 'unreachable');
  }
}

/**
 * The issuer's own discovery document.
 *
 * Required to name the configured issuer as its own, exactly as the node requires
 * it (`apps/node/src/auth/token-validator.ts`): a provider that disagrees with
 * the signed pack about who it is has nothing more to say, and the two halves of
 * this Pod must not disagree about which provider they are talking to.
 */
export async function discover(provider: IdentityProvider, fetcher: typeof fetch = fetch): Promise<Discovery> {
  const url = new URL(`${provider.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
  let document: Record<string, unknown>;
  try {
    const response = await fetcher(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    document = (await response.json()) as Record<string, unknown>;
  } catch (cause) {
    throw new OidcError(`${provider.displayName} did not answer: ${(cause as Error).message}`, 'unreachable');
  }

  if (document.issuer !== provider.issuer) {
    throw new OidcError(`${url} names a different issuer than the signed pack does`, 'rejected');
  }
  for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
    if (typeof document[key] !== 'string') throw new OidcError(`${url} carries no ${key}`, 'rejected');
  }
  return {
    issuer: provider.issuer,
    authorizationEndpoint: document.authorization_endpoint as string,
    tokenEndpoint: document.token_endpoint as string,
    jwksUri: document.jwks_uri as string,
    ...(typeof document.end_session_endpoint === 'string' ? { endSessionEndpoint: document.end_session_endpoint } : {}),
  };
}

/** Where the provider sends a browser back to. Registered, never derived from a header. */
export function redirectUri(config: DashboardConfig): string {
  if (config.publicUrl === undefined) {
    throw new OidcError(
      'COHORT_CONSOLE_PUBLIC_URL is not set, so there is no redirect this provider would accept',
      'rejected',
    );
  }
  return `${config.publicUrl}/auth/callback`;
}

/** One authorization request: PKCE S256, `state`, `nonce`, and nothing optional. */
export interface AuthorizationRequest {
  readonly url: string;
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
}

/**
 * The URL a browser is sent to, with the PKCE challenge the code exchange proves.
 *
 * `prompt=login` is the step-up of ADR-010 §6: an officer write needs an
 * `auth_time` inside ten minutes, and a silent refresh does not move it, so the
 * officer is sent back through the provider's own login rather than being handed
 * a refreshed token that proves nothing happened.
 */
export function authorizationRequest(
  discovery: Discovery,
  provider: IdentityProvider,
  config: DashboardConfig,
  options: { prompt?: 'login' } = {},
): AuthorizationRequest {
  const state = randomToken();
  const nonce = randomToken();
  const codeVerifier = randomToken(64);
  const url = new URL(discovery.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', provider.clientId);
  url.searchParams.set('redirect_uri', redirectUri(config));
  /* `openid` and nothing else.
   *
   * Measured against the realm this product actually deploys beside each
   * organization (SUP-1384): `organization-identity` 0.1.2 removes `profile` and
   * `email` from the client's scopes, because both write their claims into every
   * token and ADR-010 §3.3 keeps the e-mail and the name out of the access token.
   * A scope a client may neither default to nor request is an `invalid_scope`
   * refusal of the **whole** authorization request, so `openid profile` did not
   * degrade to a sign-in without a name — it was a console nobody could sign in
   * to at all.
   *
   * Nothing is lost by dropping it: the one claim this console reads about the
   * person is `preferred_username`, which that realm maps at the client level into
   * every token precisely so it does not depend on `profile`, and `name`,
   * `given_name` and `family_name` are deliberately in no token. */
  url.searchParams.set('scope', 'openid');
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', challengeOf(codeVerifier));
  url.searchParams.set('code_challenge_method', 'S256');
  if (options.prompt === 'login') url.searchParams.set('prompt', 'login');
  return { url: url.toString(), state, nonce, codeVerifier };
}

export interface TokenSet {
  readonly accessToken: string;
  readonly idToken: string;
  readonly refreshToken?: string;
  /** `exp` of the access token, in milliseconds. */
  readonly expiresAt: number;
}

/** Exchange the authorization code. The secret is sent here and nowhere else. */
export async function exchangeCode(
  discovery: Discovery,
  provider: IdentityProvider,
  config: DashboardConfig,
  args: { code: string; codeVerifier: string; clientSecret?: string },
  fetcher: typeof fetch = fetch,
): Promise<TokenSet> {
  return await token(
    discovery,
    {
      grant_type: 'authorization_code',
      code: args.code,
      redirect_uri: redirectUri(config),
      code_verifier: args.codeVerifier,
      client_id: provider.clientId,
      ...(args.clientSecret === undefined ? {} : { client_secret: args.clientSecret }),
    },
    fetcher,
  );
}

/**
 * The silent refresh of ADR-010 §1.5.
 *
 * Keycloak's access tokens live five minutes; the console refreshes while the
 * refresh token is valid and returns to the sign-in page when it is not. The
 * refresh moves `exp` and leaves `auth_time` where it was, which is exactly the
 * property the officer step-up depends on.
 */
export async function refreshTokens(
  discovery: Discovery,
  provider: IdentityProvider,
  args: { refreshToken: string; clientSecret?: string },
  fetcher: typeof fetch = fetch,
): Promise<TokenSet> {
  return await token(
    discovery,
    {
      grant_type: 'refresh_token',
      refresh_token: args.refreshToken,
      client_id: provider.clientId,
      ...(args.clientSecret === undefined ? {} : { client_secret: args.clientSecret }),
    },
    fetcher,
  );
}

async function token(discovery: Discovery, body: Record<string, string>, fetcher: typeof fetch): Promise<TokenSet> {
  let payload: Record<string, unknown>;
  try {
    const response = await fetcher(new URL(discovery.tokenEndpoint), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    payload = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      // The provider's own `error` and nothing of the body: a token endpoint's
      // failure body is the one place a credential could be echoed back.
      throw new OidcError(
        `the token endpoint refused the exchange: ${String(payload.error ?? response.status)}`,
        'rejected',
      );
    }
  } catch (cause) {
    if (cause instanceof OidcError) throw cause;
    throw new OidcError(`the token endpoint did not answer: ${(cause as Error).message}`, 'unreachable');
  }

  const accessToken = payload.access_token;
  const idToken = payload.id_token;
  if (typeof accessToken !== 'string' || typeof idToken !== 'string') {
    throw new OidcError('the token endpoint answered without an access token and an id token', 'rejected');
  }
  return {
    accessToken,
    idToken,
    ...(typeof payload.refresh_token === 'string' ? { refreshToken: payload.refresh_token } : {}),
    expiresAt: expiryOf(accessToken, payload.expires_in),
  };
}

/**
 * Check the ID token, which is the client's own job and not the node's.
 *
 * The node verifies the **access** token on every request it serves; this is the
 * other half, which only the party that made the request can do: that the
 * identity assertion came back signed by the issuer, for this client, with the
 * `nonce` this browser's authorization request carried. Without the nonce check
 * a code replayed from another session would sign somebody in as somebody else.
 */
export async function verifyIdToken(
  discovery: Discovery,
  provider: IdentityProvider,
  args: { idToken: string; nonce: string },
): Promise<JWTPayload> {
  try {
    const { payload } = await jwtVerify(args.idToken, keysFor(discovery), {
      issuer: provider.issuer,
      audience: provider.clientId,
      clockTolerance: 60,
    });
    if (payload.nonce !== args.nonce) throw new Error('the id token carries another nonce');
    return payload;
  } catch (cause) {
    throw new OidcError(`the id token did not verify: ${(cause as Error).message}`, 'rejected');
  }
}

/** RP-initiated logout, where the provider offers one (ADR-010 §1.5). */
export function logoutUrl(
  discovery: Discovery,
  provider: IdentityProvider,
  args: { idToken?: string; returnTo: string },
): string | null {
  if (discovery.endSessionEndpoint === undefined) return null;
  const url = new URL(discovery.endSessionEndpoint);
  url.searchParams.set('client_id', provider.clientId);
  url.searchParams.set('post_logout_redirect_uri', args.returnTo);
  if (args.idToken !== undefined) url.searchParams.set('id_token_hint', args.idToken);
  return url.toString();
}

/**
 * The client secret, out of the pack this container has mounted.
 *
 * Read on each use rather than at start-up, and never logged: it is the one value
 * in this process that opens anything. `undefined` for a public client, which is
 * a shape ADR-010 §1.3 deliberately allows — the authorization code is bound to
 * the PKCE verifier either way.
 */
export async function clientSecret(config: DashboardConfig): Promise<string | undefined> {
  if (config.packFile === undefined) return undefined;
  try {
    const pack = JSON.parse(await readFile(config.packFile, 'utf8')) as {
      credentials?: { oidcClientSecret?: unknown };
    };
    const secret = pack.credentials?.oidcClientSecret;
    return typeof secret === 'string' && secret !== '' ? secret : undefined;
  } catch {
    // A pack this container cannot read is a deployment that cannot complete a
    // code exchange, and the sign-in page says the provider rejected it rather
    // than this file being named in a browser.
    return undefined;
  }
}

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** One key set per issuer, cached the way the node caches its own. */
function keysFor(discovery: Discovery): ReturnType<typeof createRemoteJWKSet> {
  const existing = keySets.get(discovery.jwksUri);
  if (existing !== undefined) return existing;
  const created = createRemoteJWKSet(new URL(discovery.jwksUri));
  keySets.set(discovery.jwksUri, created);
  return created;
}

/**
 * When the access token expires, from the token itself.
 *
 * `exp` first and `expires_in` only as a fallback: the node enforces `exp`, so
 * the dashboard has to refresh against the same value or it will keep forwarding
 * a token the node has already started refusing.
 */
function expiryOf(accessToken: string, expiresIn: unknown): number {
  const payload = accessToken.split('.')[1];
  if (payload !== undefined) {
    try {
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: unknown };
      if (typeof claims.exp === 'number') return claims.exp * 1_000;
    } catch {
      // Not a JWT access token. Some providers issue opaque ones; `expires_in` is
      // then all there is, and the node will refuse it if this guess is wrong.
    }
  }
  return Date.now() + (typeof expiresIn === 'number' ? expiresIn : 300) * 1_000;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

function challengeOf(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}
