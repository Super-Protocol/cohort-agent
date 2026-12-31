import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { PackIdentityProvider } from '@cohort-agent/schemas';
import { type CryptoKey, exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';

/**
 * An OpenID Provider, as much of one as a node's enforcement point can tell apart
 * from a real one.
 *
 * It serves the two documents the node actually reads — the discovery document at
 * `/.well-known/openid-configuration` and the key set at `jwks_uri` — and signs
 * tokens with the key that set publishes. Everything the node checks is therefore
 * checked against a live HTTP issuer over a real `jose` key set, including the
 * re-fetch when a `kid` it has never seen arrives: that is the one behaviour a
 * stubbed verifier cannot have, and it is the behaviour a realm restore produces
 * (ADR-010 §6, Q17).
 *
 * It also runs the authorization code flow the dashboard is a client of —
 * `/protocol/openid-connect/auth` and `/token`, with PKCE S256 required and the
 * client secret checked — so a suite can drive a whole sign-in in a browser
 * without a container. `signInAs` is the stand-in for the provider's own login
 * page: everything after the redirect is the real exchange.
 *
 * What it is **not** is Keycloak. It has no login form, no realm, no second
 * factor and no session of its own, so it can say nothing about whether a person
 * can type a password into the provider the organizations actually run. That is
 * what `apps/dashboard/e2e/keycloak-sign-in.spec.ts` is for, against the realm
 * SUP-1378 deployed; this is what proves, on every CI run, that the node's checks
 * are the checks ADR-010 §1.2 lists and that the dashboard's half of the flow is
 * the flow §1.1 describes.
 */
export interface FakeIdentityProvider {
  readonly issuer: string;
  /** The provider as a signed pack would name it: issuer, client, roles. */
  readonly pack: PackIdentityProvider;
  /** How many times the key set has been fetched — the cache, as an assertion. */
  readonly jwksFetches: number;
  /** An access token as this provider would issue one. */
  token(claims?: TokenClaims): Promise<string>;
  /** A token signed by a key this provider does not publish. */
  foreignToken(claims?: TokenClaims): Promise<string>;
  /**
   * Who the next authorization request signs in as, and with which roles.
   *
   * The stand-in for the login page: a real provider asks for a password here,
   * and this one is told the answer in advance. Everything the exchange proves —
   * the PKCE verifier, the client secret, the `nonce` in the id token — is proved
   * for real afterwards.
   */
  signInAs(claims: TokenClaims): void;
  /** Refuse the next authorization request, as a cancelled login does. */
  refuseNextSignIn(error?: string): void;
  /** Every authorization request this provider has received, as it arrived. */
  readonly authorizations: readonly URLSearchParams[];
  /**
   * Replace the signing key, publishing the new one, as a restored realm does.
   *
   * The `kid` changes with it, so a token minted afterwards arrives at a node
   * whose cached key set cannot verify it.
   */
  rotate(): Promise<void>;
  close(): Promise<void>;
}

export interface TokenClaims {
  /** The role names to put in the claim. Defaults to `['viewer']` plus Keycloak's noise. */
  roles?: readonly string[];
  subject?: string;
  audience?: string | readonly string[];
  azp?: string;
  issuer?: string;
  /** Seconds from now. Negative for a token that has already expired. */
  expiresIn?: number;
  notBefore?: number;
  issuedAt?: number;
  /** Minutes ago this person authenticated. `null` leaves `auth_time` off. */
  authenticatedMinutesAgo?: number | null;
  name?: string;
  preferredUsername?: string;
  jti?: string;
  acr?: string;
  amr?: readonly string[];
  /** Put the roles somewhere else, or nowhere, for the claim-shape cases. */
  roleClaim?: 'realm_access' | 'flat' | 'none' | 'not-an-array';
  /** The `nonce` to echo in the id token. The exchange sets it from the request. */
  nonce?: string;
}

/**
 * The realm noise every Keycloak token carries.
 *
 * In the fixture rather than in the suites because it is the reason the node
 * ignores a name outside the three it was configured with: a validator that
 * refused an unexpected role name would refuse every token a real realm issues.
 */
export const REALM_DEFAULT_ROLES = ['default-roles-cohort', 'offline_access', 'uma_authorization'] as const;

export async function startIdentityProvider(
  options: {
    clientId?: string;
    roleClaim?: '/realm_access/roles' | '/roles';
    displayName?: string;
    /** The confidential client's secret. Absent makes it a public client. */
    clientSecret?: string;
    /** How long an access token lives, in seconds. Five minutes on the real realms. */
    accessTokenTtlSeconds?: number;
  } = {},
): Promise<FakeIdentityProvider> {
  const clientId = options.clientId ?? 'cohort-agent';
  const roleClaim = options.roleClaim ?? '/realm_access/roles';
  const secret = options.clientSecret;
  const accessTokenTtl = options.accessTokenTtlSeconds ?? 300;
  /** Refresh tokens this provider has issued, and what each one re-issues. */
  const refreshTokens = new Map<string, TokenClaims>();

  let signing = await generateKeyPair('RS256', { extractable: true });
  let kid = 'k-1';
  let published: JWK = { ...(await exportJWK(signing.publicKey)), kid, alg: 'RS256', use: 'sig' };
  const foreign = await generateKeyPair('RS256', { extractable: true });

  let fetches = 0;
  let issuer = '';

  /** Codes issued and not yet redeemed, with what the exchange has to match. */
  const codes = new Map<string, { challenge: string; nonce: string; redirectUri: string; claims: TokenClaims }>();
  const authorizations: URLSearchParams[] = [];
  let nextSignIn: TokenClaims = { roles: ['viewer'] };
  let refuseNext: string | null = null;

  const server: Server = createServer((request, response) => {
    const [path, query] = (request.url ?? '').split('?');
    const parameters = new URLSearchParams(query ?? '');

    if (path === '/protocol/openid-connect/auth') {
      authorizations.push(parameters);
      const redirectUri = parameters.get('redirect_uri') ?? '';
      const state = parameters.get('state') ?? '';
      if (refuseNext !== null) {
        const error = refuseNext;
        refuseNext = null;
        response.writeHead(303, { location: `${redirectUri}?error=${error}&state=${state}` }).end();
        return;
      }
      // PKCE S256 required, as the clients SUP-1378 registered are: a provider
      // that accepted a request without a challenge would let this suite pass
      // while the deployment's own provider refused the same request.
      const challenge = parameters.get('code_challenge');
      if (challenge === null || parameters.get('code_challenge_method') !== 'S256') {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'invalid_request', error_description: 'PKCE S256 is required' }));
        return;
      }
      const code = randomBytes(16).toString('base64url');
      codes.set(code, {
        challenge,
        nonce: parameters.get('nonce') ?? '',
        redirectUri,
        claims: nextSignIn,
      });
      response.writeHead(303, { location: `${redirectUri}?code=${code}&state=${state}` }).end();
      return;
    }

    if (path === '/protocol/openid-connect/token') {
      readBody(request)
        .then(async (body) => {
          const form = new URLSearchParams(body);
          const refuse = (error: string): void => {
            response.writeHead(400, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error }));
          };
          if (form.get('client_id') !== clientId) return refuse('invalid_client');
          if (secret !== undefined && form.get('client_secret') !== secret) return refuse('invalid_client');

          if (form.get('grant_type') === 'refresh_token') {
            const claims = refreshTokens.get(form.get('refresh_token') ?? '');
            if (claims === undefined) return refuse('invalid_grant');
            return respondWithTokens(response, claims);
          }
          if (form.get('grant_type') !== 'authorization_code') return refuse('unsupported_grant_type');

          const issued = codes.get(form.get('code') ?? '');
          codes.delete(form.get('code') ?? '');
          if (issued === undefined) return refuse('invalid_grant');
          const verifier = form.get('code_verifier') ?? '';
          if (createHash('sha256').update(verifier).digest('base64url') !== issued.challenge) {
            return refuse('invalid_grant');
          }
          if (form.get('redirect_uri') !== issued.redirectUri) return refuse('invalid_grant');
          return respondWithTokens(response, { ...issued.claims, nonce: issued.nonce });
        })
        .catch(() => response.writeHead(500).end());
      return;
    }

    if (path === '/protocol/openid-connect/logout') {
      const returnTo = parameters.get('post_logout_redirect_uri');
      response.writeHead(303, { location: returnTo ?? '/' }).end();
      return;
    }

    if (path === '/.well-known/openid-configuration') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          issuer,
          jwks_uri: `${issuer}/protocol/openid-connect/certs`,
          authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
          token_endpoint: `${issuer}/protocol/openid-connect/token`,
          end_session_endpoint: `${issuer}/protocol/openid-connect/logout`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
        }),
      );
      return;
    }
    if (path === '/protocol/openid-connect/certs') {
      fetches += 1;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ keys: [published] }));
      return;
    }
    response.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const sign = async (key: CryptoKey, keyId: string, claims: TokenClaims): Promise<string> => {
    const now = Math.floor(Date.now() / 1_000);
    const roles = [...REALM_DEFAULT_ROLES, ...(claims.roles ?? ['viewer'])];
    const shape = claims.roleClaim ?? (roleClaim === '/roles' ? 'flat' : 'realm_access');
    const authenticated = claims.authenticatedMinutesAgo === undefined ? 0 : claims.authenticatedMinutesAgo;

    let jwt = new SignJWT({
      ...(shape === 'realm_access' ? { realm_access: { roles } } : {}),
      ...(shape === 'flat' ? { roles } : {}),
      ...(shape === 'not-an-array' ? { realm_access: { roles: 'viewer' } } : {}),
      ...(claims.azp === undefined ? {} : { azp: claims.azp }),
      ...(authenticated === null ? {} : { auth_time: now - authenticated * 60 }),
      ...(claims.name === undefined ? {} : { name: claims.name }),
      ...(claims.preferredUsername === undefined ? {} : { preferred_username: claims.preferredUsername }),
      ...(claims.acr === undefined ? {} : { acr: claims.acr }),
      ...(claims.amr === undefined ? {} : { amr: [...claims.amr] }),
      ...(claims.nonce === undefined ? {} : { nonce: claims.nonce }),
    })
      .setProtectedHeader({ alg: 'RS256', kid: keyId })
      .setIssuer(claims.issuer ?? issuer)
      .setAudience(claims.audience === undefined ? clientId : ([...[claims.audience]].flat() as string[]))
      .setSubject(claims.subject ?? 'f:realm:officer')
      .setJti(claims.jti ?? `jti-${Math.random().toString(36).slice(2)}`)
      .setIssuedAt(claims.issuedAt === undefined ? now : now + claims.issuedAt)
      .setExpirationTime(now + (claims.expiresIn ?? 300));
    if (claims.notBefore !== undefined) jwt = jwt.setNotBefore(now + claims.notBefore);
    return await jwt.sign(key);
  };

  /**
   * One token response: an access token, an id token and a refresh token.
   *
   * Both tokens carry the roles, because that is what the realms SUP-1378
   * deployed do, and the node only ever reads the access one.
   */
  const respondWithTokens = async (
    response: { writeHead: (status: number, headers: Record<string, string>) => unknown; end: (body: string) => void },
    claims: TokenClaims,
  ): Promise<void> => {
    const refreshToken = randomBytes(16).toString('base64url');
    refreshTokens.set(refreshToken, { ...claims, nonce: undefined });
    const withTtl = { ...claims, expiresIn: claims.expiresIn ?? accessTokenTtl };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        token_type: 'Bearer',
        access_token: await sign(signing.privateKey, kid, { ...withTtl, nonce: undefined }),
        id_token: await sign(signing.privateKey, kid, withTtl),
        refresh_token: refreshToken,
        expires_in: withTtl.expiresIn,
      }),
    );
  };

  return {
    get issuer() {
      return issuer;
    },
    get pack(): PackIdentityProvider {
      return {
        issuer,
        clientId,
        displayName: options.displayName ?? 'Organization identity',
        roleClaim,
        roles: { officer: 'officer', operator: 'operator', viewer: 'viewer' },
        audienceClaim: 'aud',
      };
    },
    get jwksFetches() {
      return fetches;
    },
    token: (claims = {}) => sign(signing.privateKey, kid, claims),
    foreignToken: (claims = {}) => sign(foreign.privateKey, kid, claims),
    signInAs(claims: TokenClaims): void {
      nextSignIn = claims;
    },
    refuseNextSignIn(error = 'access_denied'): void {
      refuseNext = error;
    },
    get authorizations() {
      return authorizations;
    },
    async rotate(): Promise<void> {
      signing = await generateKeyPair('RS256', { extractable: true });
      kid = `k-${Number(kid.slice(2)) + 1}`;
      published = { ...(await exportJWK(signing.publicKey)), kid, alg: 'RS256', use: 'sig' };
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The request body, as a form-encoded token call sends it. */
async function readBody(request: {
  on: (event: string, handler: (chunk?: Buffer) => void) => unknown;
}): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk?: Buffer) => {
      if (chunk !== undefined) chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', () => reject(new Error('the request body could not be read')));
  });
}
