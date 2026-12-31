import { describe, expect, it } from 'vitest';

import type { DashboardConfig } from './config';
import { authorizationRequest, type Discovery, discover, OidcError, readIdentityProvider, redirectUri } from './oidc';

/**
 * The dashboard's half of the sign-in (ADR-010 §1.1).
 *
 * The flow itself is checked end to end, in a browser, against both a provider
 * this repository writes and the realm the Clinic runs (`e2e/sign-in.spec.ts`,
 * `e2e/keycloak-sign-in.spec.ts`). What is here is what those two cannot show:
 * the shape of the request the dashboard composes, and the three refusals it
 * draws a different screen for.
 */
const CONFIG: DashboardConfig = {
  nodeUrl: 'http://127.0.0.1:8081',
  gateUrl: 'http://127.0.0.1:8080',
  peerStatusUrls: [],
  order: [],
  publicUrl: 'https://clinic-board.conf-apps.example.test',
  pollIntervalMs: 1_000,
  requestTimeoutMs: 2_000,
};

const PROVIDER = {
  issuer: 'https://clinic-idp.conf-apps.example.test/realms/clinic',
  clientId: 'cohort-agent',
  displayName: 'Clinic identity',
  roleClaim: '/roles' as const,
  roles: { officer: 'officer', operator: 'operator', viewer: 'viewer' },
  audienceClaim: 'aud' as const,
};

const DISCOVERY: Discovery = {
  issuer: PROVIDER.issuer,
  authorizationEndpoint: `${PROVIDER.issuer}/protocol/openid-connect/auth`,
  tokenEndpoint: `${PROVIDER.issuer}/protocol/openid-connect/token`,
  jwksUri: `${PROVIDER.issuer}/protocol/openid-connect/certs`,
};

const answering = (status: number, body: unknown): typeof fetch =>
  (async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as never;

describe('which provider this deployment authorizes through', () => {
  it('is the node’s answer, parsed against the published schema', async () => {
    const provider = await readIdentityProvider(CONFIG, answering(200, PROVIDER));
    expect(provider?.issuer).toBe(PROVIDER.issuer);
  });

  it('is `null` on a node whose pack names none, which is not a failure', async () => {
    await expect(readIdentityProvider(CONFIG, answering(404, { status: 'no-identity-provider' }))).resolves.toBeNull();
  });

  it('is an unreachable provider, not an absent one, when the node does not answer', async () => {
    const failing: typeof fetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as never;
    await expect(readIdentityProvider(CONFIG, failing)).rejects.toBeInstanceOf(OidcError);
  });
});

describe('the discovery document', () => {
  it('is refused when it names an issuer the signed pack does not', async () => {
    const mismatched = answering(200, { ...DISCOVERY, issuer: 'https://evil.example/realms/clinic' });

    await expect(discover(PROVIDER, mismatched)).rejects.toMatchObject({ reason: 'rejected' });
  });

  it('is refused when it carries no token endpoint to exchange at', async () => {
    const partial = answering(200, { issuer: PROVIDER.issuer, authorization_endpoint: 'https://x/a' });

    await expect(discover(PROVIDER, partial)).rejects.toMatchObject({ reason: 'rejected' });
  });

  it('is an unreachable provider when the issuer does not answer', async () => {
    await expect(discover(PROVIDER, answering(503, {}))).rejects.toMatchObject({ reason: 'unreachable' });
  });

  it('carries the end-session endpoint where the provider publishes one', async () => {
    const withLogout = answering(200, {
      issuer: PROVIDER.issuer,
      authorization_endpoint: DISCOVERY.authorizationEndpoint,
      token_endpoint: DISCOVERY.tokenEndpoint,
      jwks_uri: DISCOVERY.jwksUri,
      end_session_endpoint: `${PROVIDER.issuer}/protocol/openid-connect/logout`,
    });

    await expect(discover(PROVIDER, withLogout)).resolves.toMatchObject({
      endSessionEndpoint: `${PROVIDER.issuer}/protocol/openid-connect/logout`,
    });
  });
});

describe('the authorization request', () => {
  it('carries PKCE S256, a state and a nonce, and asks for a code', () => {
    const request = authorizationRequest(DISCOVERY, PROVIDER, CONFIG);
    const url = new URL(request.url);

    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('cohort-agent');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('state')).toBe(request.state);
    expect(url.searchParams.get('nonce')).toBe(request.nonce);
    // The verifier stays on the server; the challenge is all the browser carries.
    expect(request.url).not.toContain(request.codeVerifier);
    expect(url.searchParams.get('prompt')).toBeNull();
  });

  /**
   * The regression SUP-1384 found on the stand: `openid profile` is an
   * `invalid_scope` refusal of the whole request against
   * `organization-identity` 0.1.2, which removes `profile` from the client's
   * scopes so that no name or e-mail reaches an access token (ADR-010 §3.3,
   * Q16). Measured on the live Clinic realm — `scope=openid` answers the login
   * page, `scope=openid profile` answers
   * `error=invalid_scope&error_description=Invalid scopes: openid profile`.
   */
  it('asks for `openid` and no other scope', () => {
    const url = new URL(authorizationRequest(DISCOVERY, PROVIDER, CONFIG).url);

    expect(url.searchParams.get('scope')).toBe('openid');
  });

  it('is a different request every time, or a replay would be a sign-in', () => {
    const first = authorizationRequest(DISCOVERY, PROVIDER, CONFIG);
    const second = authorizationRequest(DISCOVERY, PROVIDER, CONFIG);

    expect(first.state).not.toBe(second.state);
    expect(first.nonce).not.toBe(second.nonce);
    expect(first.codeVerifier).not.toBe(second.codeVerifier);
  });

  it('asks the provider to authenticate again for an officer’s step-up', () => {
    // ADR-010 §6: an officer write needs an `auth_time` inside ten minutes, and
    // only the provider's own login moves it. A silent refresh does not.
    const url = new URL(authorizationRequest(DISCOVERY, PROVIDER, CONFIG, { prompt: 'login' }).url);

    expect(url.searchParams.get('prompt')).toBe('login');
  });

  it('sends the provider the redirect URI the chart registered, never a header', () => {
    const url = new URL(authorizationRequest(DISCOVERY, PROVIDER, CONFIG).url);

    expect(url.searchParams.get('redirect_uri')).toBe('https://clinic-board.conf-apps.example.test/auth/callback');
  });

  it('refuses to compose one at all on a deployment with no origin of its own', () => {
    const { publicUrl: _publicUrl, ...withoutOrigin } = CONFIG;

    expect(() => redirectUri(withoutOrigin)).toThrow(OidcError);
  });
});
