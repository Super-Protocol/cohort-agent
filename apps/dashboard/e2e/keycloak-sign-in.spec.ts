import type { PackIdentityProvider } from '@cohort-agent/schemas';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { operator } from '../src/copy/operator';
import { product } from '../src/copy/product';
import { fill } from '../src/lib/product/compose';
import { type Keycloak, keycloakRequested, startKeycloak } from './keycloak/keycloak';
import { freePort, type Stand, startStand } from './stand';

/**
 * A person signing in to the operator console, against the realm the Clinic
 * actually runs (SUP-1379 acceptance; SUP-1378's realm, committed under
 * `e2e/keycloak/`).
 *
 * Everything in this suite is real but the container's lifetime: Keycloak 26 with
 * the Clinic's own realm imported, the production dashboard server, a real node
 * whose signed pack names that realm as its issuer, and a browser that types a
 * password into Keycloak's own login page. Three users, one per role, and the
 * role the node reports back is the role the realm granted.
 *
 * ## Opt-in, and loudly
 *
 * It pulls a 450 MB image and takes about a minute to become ready, so it runs
 * under `COHORT_KEYCLOAK_E2E=1` and not on every pull request — what runs there
 * is `sign-in.spec.ts`, the same flow against this repository's own provider.
 * When the flag is absent this file **skips**; it never passes. A suite that
 * reported a Keycloak sign-in it did not perform would be the stub that looks
 * like a verdict.
 *
 * Run it with:
 *
 * ```
 * COHORT_KEYCLOAK_E2E=1 pnpm --filter @cohort-agent/dashboard exec \
 *   vitest run --project=e2e e2e/keycloak-sign-in.spec.ts
 * ```
 */
describe.runIf(keycloakRequested())('signing in against the Clinic’s Keycloak realm', () => {
  let keycloak: Keycloak;
  let stand: Stand;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    /* The console's port first, because a realm registers the redirect URIs it
       will accept and this one is imported before the server starts. */
    const consolePort = await freePort();
    keycloak = await startKeycloak({
      port: await freePort(),
      consoleOrigin: `http://127.0.0.1:${consolePort}`,
    });

    /* The provider as the **signed pack** names it, which is the whole of
       ADR-010 §1.3: the issuer, the client and where the roles are live inside
       the officer's signature, and `roleClaim` is `/roles` because that is what
       this realm's own mapper emits (see `e2e/keycloak/README.md`). */
    const provider: PackIdentityProvider = {
      issuer: keycloak.issuer,
      clientId: keycloak.clientId,
      displayName: 'Clinic identity',
      roleClaim: '/roles',
      roles: { officer: 'officer', operator: 'operator', viewer: 'viewer' },
      audienceClaim: 'aud',
    };

    stand = await startStand({
      organizations: ['clinic'],
      viewer: 'clinic',
      subscribeTo: [],
      port: consolePort,
      cohort: {
        identityProviders: { clinic: provider },
        oidcClientSecrets: { clinic: keycloak.clientSecret },
      },
      oidc: { clientSecret: keycloak.clientSecret },
    });

    browser = await chromium.launch();
    context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();
  }, 600_000);

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await stand?.close();
    await keycloak?.close();
  }, 180_000);

  /** Sign in as one of the realm's users, through Keycloak's own login page. */
  const signIn = async (role: 'officer' | 'operator' | 'viewer', landing = '/'): Promise<void> => {
    await page.goto(`${stand.url}/auth/logout`, { waitUntil: 'domcontentloaded' });
    await context.clearCookies();

    await page.goto(`${stand.url}${landing}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: fill(operator.signIn.action, { provider: 'Clinic identity' }) }).click();

    /* Keycloak's own page, on the provider's own origin. By element id and not by
       label: the three ids are stable across Keycloak's themes and its locales,
       and what this suite is about is the protocol rather than the wording of
       somebody else's login form. */
    await page.waitForURL((url) => url.origin === new URL(keycloak.issuer).origin, { timeout: 60_000 });
    const account = keycloak.users[role];
    await page.locator('#username').fill(account.username);
    await page.locator('#password').fill(account.password);
    await page.locator('#kc-login').click();

    await page.waitForURL((url) => url.origin === new URL(stand.url).origin, { timeout: 60_000 });
  };

  for (const role of ['officer', 'operator', 'viewer'] as const) {
    it(`signs ${role} in and the node resolves that role from the realm's own claim`, async () => {
      await signIn(role, '/console');

      expect(new URL(page.url()).pathname).toBe('/console');

      const who = await (await page.request.get(`${stand.url}/api/whoami`)).json();
      expect(who.role).toBe(role);
      expect(who.provider).toBe('Clinic identity');
      expect(who.issuer).toBe(keycloak.issuer);
      expect(who.subjectHash).toMatch(/^sha256\/[A-Za-z0-9_-]{43}$/);
      /* `auth_time` is in the **access** token because `basic` is a default client
         scope on this client. Without it an officer could never satisfy the
         ten-minute step-up, and the console would refuse every apply. */
      expect(Date.parse(who.authTime)).not.toBeNaN();
      expect(Date.now() - Date.parse(who.authTime)).toBeLessThan(5 * 60_000);
      // Five minutes, as the realm sets `accessTokenLifespan`.
      expect(Date.parse(who.expiresAt) - Date.now()).toBeLessThanOrEqual(5 * 60_000 + 60_000);
    });
  }

  it('puts the screens behind the door and no token in the browser', async () => {
    await signIn('viewer');

    /* This console's own cookies, and not the provider's: Keycloak sets a signed
       `KEYCLOAK_IDENTITY` on **its** origin, which is its session and its
       business. What has to hold here is that nothing on the board's origin
       carries a token (ADR-010 §1.1). */
    const cookies = await context.cookies(stand.url);
    expect(cookies.find((cookie) => cookie.name === 'cohort_console_session')?.httpOnly).toBe(true);
    expect(cookies.map((cookie) => cookie.value).join(' ')).not.toContain('eyJ');
    expect(await page.content()).not.toContain(keycloak.clientSecret);

    // The Session Room is on screen, which means the node accepted the token this
    // server forwarded: every document behind it answers 401 without one.
    await expect(page.getByText(product.state.unreachable, { exact: true }).count()).resolves.toBe(0);
  });

  it('signs out at the realm as well, so the next sign-in is a sign-in', async () => {
    await signIn('officer');
    await page.goto(`${stand.url}/auth/logout`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/\/sign-in\?state=signedOut/, { timeout: 60_000 });

    // The realm ended its own session too: the way back is Keycloak's login page
    // and not a silent re-issue of the session that was just ended.
    await page.getByRole('link', { name: operator.signIn.signedOutAction }).click();
    await page.waitForURL((url) => url.origin === new URL(keycloak.issuer).origin, { timeout: 60_000 });
    await page.locator('#username').waitFor({ timeout: 30_000 });
  });

  it('refuses an authorization request without PKCE, which is the realm and not us', async () => {
    const url = new URL(`${keycloak.issuer}/protocol/openid-connect/auth`);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', keycloak.clientId);
    url.searchParams.set('redirect_uri', `${stand.url}/auth/callback`);
    url.searchParams.set('scope', 'openid');
    url.searchParams.set('state', 'no-pkce');

    const response = await page.request.get(url.toString(), { maxRedirects: 0 });
    /* Keycloak refuses it by redirecting back to the registered URI with
       `error=invalid_request`, which is what OAuth 2.1 asks of it — the client
       learns why, and the authorization server never shows a login page for a
       request it was going to refuse. The point of the case is that **the realm**
       enforces PKCE: the dashboard always sends a challenge, so without this the
       suite would prove nothing about a client somebody later registers wrongly. */
    expect(response.status()).toBe(302);
    const back = new URL(response.headers().location ?? '');
    expect(back.origin).toBe(new URL(stand.url).origin);
    expect(back.searchParams.get('error')).toBe('invalid_request');
  });
});
