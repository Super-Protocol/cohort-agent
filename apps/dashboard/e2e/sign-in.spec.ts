import { type FakeIdentityProvider, startIdentityProvider } from '@cohort-agent/node/testing';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { operator } from '../src/copy/operator';
import { product } from '../src/copy/product';
import { fill } from '../src/lib/product/compose';
import { PUBLIC_RECEIPTS_PATH } from '../src/lib/public-proofs';
import { type Stand, startStand } from './stand';

/**
 * The whole door, in a real browser (ADR-010 §1, SUP-1379 acceptance).
 *
 * The production dashboard server, a real node whose signed pack names an
 * identity provider, and a provider that runs the authorization code flow with
 * PKCE S256 required and a client secret on the exchange. A browser drives it:
 * it is turned away from a screen, sent to the provider, sent back with a code,
 * and lands on the screen it asked for with a session cookie it cannot read.
 *
 * Three roles, because the three answer differently and the difference is the
 * product: a `viewer` reads every screen and is refused every write, an
 * `operator` may start a session, an `officer` may everything. The node decides
 * all three — the dashboard forwards the token and renders what `whoami` says.
 *
 * What this does not cover is a person typing a password into Keycloak. That
 * needs the realms SUP-1378 deployed and runs as `keycloak-sign-in.spec.ts`,
 * which is opt-in because it pulls a container; this one runs on every CI run and
 * is the regression test.
 */
describe('signing in to the operator console', () => {
  let idp: FakeIdentityProvider;
  let stand: Stand;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;

  const CLIENT_SECRET = 'the-dashboards-own-secret';

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Clinic identity', clientSecret: CLIENT_SECRET });
    stand = await startStand({
      organizations: ['clinic'],
      viewer: 'clinic',
      subscribeTo: [],
      cohort: { identityProviders: { clinic: idp.pack }, oidcClientSecrets: { clinic: CLIENT_SECRET } },
      oidc: { clientSecret: CLIENT_SECRET },
    });
    browser = await chromium.launch();
    context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();
  }, 180_000);

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await stand?.close();
    await idp?.close();
  }, 120_000);

  const signOut = async (): Promise<void> => {
    await page.goto(`${stand.url}/auth/logout`, { waitUntil: 'domcontentloaded' });
    await context.clearCookies();
  };

  const signInAs = async (role: 'officer' | 'operator' | 'viewer', landing = '/'): Promise<void> => {
    idp.signInAs({ roles: [role], name: `${role} of the Clinic`, preferredUsername: role });
    await page.goto(`${stand.url}${landing}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: fill(operator.signIn.action, { provider: 'Clinic identity' }) }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
  };

  it('turns an unsigned-in browser away from every screen and names the provider', async () => {
    await signOut();
    await page.goto(`${stand.url}/console`, { waitUntil: 'domcontentloaded' });

    // The door, not the screen — and the `next` it will come back to.
    await expect.poll(() => new URL(page.url()).pathname).toBe('/sign-in');
    expect(new URL(page.url()).searchParams.get('next')).toBe('/console');
    await page.getByText(fill(operator.signIn.title, { organization: 'Clinic' }), { exact: true }).waitFor();
    await page
      .getByRole('link', { name: fill(operator.signIn.action, { provider: 'Clinic identity' }) })
      .waitFor({ timeout: 15_000 });
  });

  /**
   * The one promise this screen makes to somebody who has not signed in, and the
   * bug it shipped with (SUP-1418).
   *
   * The button under *What stays public* pointed at `/receipts` — a page of this
   * console, which the gate redirects a signed-out browser off, to the very screen
   * the button is on. The proofs are public; they are the **node's**, on the
   * node's own hostname, and that is where this now goes.
   *
   * Both halves are asserted here rather than in the story, because both are facts
   * about the running deployment: the hostname comes out of the gate's public
   * status page, and the redirect that made the old link a lie is this server's.
   */
  it('offers the proofs on the node hostname, which is where they are served', async () => {
    await signOut();
    await page.goto(`${stand.url}/sign-in`, { waitUntil: 'domcontentloaded' });

    const link = page.getByRole('link', { name: operator.signIn.publicAction });
    const href = await link.getAttribute('href', { timeout: 15_000 });
    expect(href).toBe(`https://${stand.viewer.hostname}${PUBLIC_RECEIPTS_PATH}`);

    // Not a path on the board: whatever this console serves, it serves behind the
    // door. The hostname is named on screen too, so the reader knows where the
    // button is taking them before they press it.
    expect(new URL(href ?? '').host).not.toBe(new URL(stand.url).host);
    await page
      .getByText(fill(operator.signIn.publicActionNote, { hostname: stand.viewer.hostname }), { exact: true })
      .waitFor({ timeout: 15_000 });
  });

  /**
   * Why the link above cannot be a path on this origin, stated as the redirect it
   * would meet.
   *
   * `docs/operate-your-organization.md` describes this as designed — everything on
   * the board is behind the sign-in — so the gate is right and the old button was
   * wrong. A regression that pointed it back at a console path would be caught by
   * this landing on `/sign-in` again.
   */
  it('turns a signed-out browser away from the console path that button used to carry', async () => {
    await signOut();
    await page.goto(`${stand.url}/receipts`, { waitUntil: 'domcontentloaded' });

    await expect.poll(() => new URL(page.url()).pathname).toBe('/sign-in');
    expect(new URL(page.url()).searchParams.get('next')).toBe('/receipts');
  });

  it('answers an API route with a status rather than a page', async () => {
    await signOut();
    const response = await page.request.get(`${stand.url}/api/whoami`);

    expect(response.status()).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ status: 'unauthorized' });
  });

  it('leaves the health probe in front of the door, or the Pod never becomes ready', async () => {
    await signOut();
    const response = await page.request.get(`${stand.url}/api/healthz`);

    expect(response.status()).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ status: 'ok' });
  });

  it('completes the code flow with PKCE and lands on the screen that was asked for', async () => {
    await signOut();
    await signInAs('officer', '/console');

    expect(new URL(page.url()).pathname).toBe('/console');
    // Every authorization request this provider received carried a PKCE
    // challenge, a `state` and a `nonce`. The provider refuses one that does not.
    const authorization = idp.authorizations.at(-1);
    expect(authorization?.get('code_challenge_method')).toBe('S256');
    expect(authorization?.get('response_type')).toBe('code');
    expect(authorization?.get('client_id')).toBe('cohort-agent');
    expect(authorization?.get('state')).toBeTruthy();
    expect(authorization?.get('nonce')).toBeTruthy();
  });

  it('keeps every token out of the browser', async () => {
    await signOut();
    await signInAs('officer');

    const cookies = await context.cookies();
    const session = cookies.find((cookie) => cookie.name === 'cohort_console_session');
    expect(session?.httpOnly).toBe(true);
    expect(session?.sameSite).toBe('Lax');
    // One opaque identifier, and nothing a reader could take a claim out of.
    expect(session?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cookies.map((cookie) => cookie.value).join(' ')).not.toContain('eyJ');

    // And nothing in the document either: the tokens live in the server process.
    const markup = await page.content();
    expect(markup).not.toContain('eyJ');
    expect(markup).not.toContain(CLIENT_SECRET);
  });

  describe('the three roles', () => {
    for (const role of ['viewer', 'operator', 'officer'] as const) {
      it(`signs in as ${role} and the node reports that role back`, async () => {
        await signOut();
        await signInAs(role);

        const who = await (await page.request.get(`${stand.url}/api/whoami`)).json();
        expect(who.role).toBe(role);
        expect(who.displayName).toBe(`${role} of the Clinic`);
        expect(who.provider).toBe('Clinic identity');
        // The hash a receipt of this person's change would carry, and no name in it.
        expect(who.subjectHash).toMatch(/^sha256\/[A-Za-z0-9_-]{43}$/);
        expect(JSON.stringify(who)).not.toContain('@');
      });
    }

    /**
     * The claim that is this container's and not the node's: the access token
     * reaches the node.
     *
     * Every document behind these screens is now a request the node answers 401
     * to without an `Authorization` header, so a board on screen is proof that
     * the server-side session forwarded the token (ADR-010 §1.1). Before this
     * issue the same screen rendered with no token at all, which is why the
     * assertion is that it still renders rather than that it renders differently.
     *
     * Which writes each role may make is the node's answer and is asserted against
     * the node itself, over HTTP, one refusal at a time
     * (`apps/node/src/__tests__/console-identity.e2e.spec.ts`). The console draws
     * no write control for any of them yet — the pages that do are SUP-1380 to
     * SUP-1382 — and a dashboard route that forwarded a write nothing on screen
     * can reach would be a surface with no caller.
     */
    it('forwards the token, so the screens behind the door have something on them', async () => {
      await signOut();
      await signInAs('viewer', '/console');

      // The boundary this organization signed, read from the node with the
      // person's own token. Without the header the node answers 401, the document
      // reads as absent and this never appears.
      await page.getByText(product.console.title, { exact: true }).waitFor({ timeout: 30_000 });
      await expect(page.getByText(product.state.unreachable, { exact: true }).count()).resolves.toBe(0);
    });
  });

  /**
   * The most common thing SUP-1384 will meet, and the one the first version of
   * this got wrong (CTO review of PR #97).
   *
   * A Keycloak account that holds only `default-roles-<realm>` signs in
   * perfectly: the provider issues a token, the dashboard keeps a session, and the
   * node verifies that token and answers 403 `no-role`. Every read behind the
   * screens then failed, and the reader was told **the node was unreachable** —
   * about a node that was answering, and about a problem only an officer in the
   * identity provider can fix. The `noRole` screen existed and nothing reached it.
   */
  describe('an account the provider signed in and the node has no role for', () => {
    it('is sent to the screen that names the provider, not to "node unreachable"', async () => {
      await signOut();
      idp.signInAs({ roles: [], name: 'N. Orole' });
      await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('link', { name: fill(operator.signIn.action, { provider: 'Clinic identity' }) }).click();

      // The sign-in itself succeeds — this browser holds a session — and the
      // screen behind it has nothing on it, so the stream reports the node's own
      // reason and the browser goes back to the door.
      await page.waitForURL(/\/sign-in\?state=noRole/, { timeout: 30_000 });
      await page
        .getByText(fill(operator.signIn.errors.noRole.title, { provider: 'Clinic identity' }), { exact: true })
        .waitFor({ timeout: 15_000 });
    });

    it('is never told the node is unreachable', async () => {
      await signOut();
      idp.signInAs({ roles: [] });
      await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('link', { name: fill(operator.signIn.action, { provider: 'Clinic identity' }) }).click();
      await page.waitForURL(/\/sign-in/, { timeout: 30_000 });

      await expect(page.getByText(product.state.unreachable, { exact: true }).count()).resolves.toBe(0);
    });

    it('is told the same thing by the node itself, which is the enforcement point', async () => {
      await signOut();
      idp.signInAs({ roles: [] });
      await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('link', { name: fill(operator.signIn.action, { provider: 'Clinic identity' }) }).click();
      await page.waitForURL(/\/sign-in/, { timeout: 30_000 });

      const who = await page.request.get(`${stand.url}/api/whoami`);
      expect(who.status()).toBe(403);
      await expect(who.json()).resolves.toMatchObject({ reason: 'no-role' });
    });
  });

  /**
   * Login CSRF, which `state` alone does not stop (RFC 6749 §10.12; CTO review of
   * PR #97).
   *
   * The attacker's browser starts the sign-in and finishes it at the provider;
   * the victim's browser is handed the resulting callback URL. Without the
   * binding cookie the victim is signed in as the attacker.
   */
  it('refuses a finished callback URL opened by a browser that did not start it', async () => {
    await signOut();
    const attacker = await browser.newContext();
    const attackerPage = await attacker.newPage();
    try {
      idp.signInAs({ roles: ['officer'], preferredUsername: 'attacker' });
      // The attacker's own sign-in, completed: this is the URL they would send.
      let callback = '';
      attackerPage.on('request', (request) => {
        const url = request.url();
        if (url.startsWith(`${stand.url}/auth/callback`)) callback = url;
      });
      await attackerPage.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
      await attackerPage
        .getByRole('link', { name: fill(operator.signIn.action, { provider: 'Clinic identity' }) })
        .click();
      await attackerPage.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
      expect(callback).toContain('/auth/callback?');

      // The victim's browser opens it. It has the `state` and the code; what it
      // does not have is the cookie the authorization request was issued with.
      await page.goto(callback, { waitUntil: 'domcontentloaded' });

      await page.waitForURL(/\/sign-in\?state=rejected/, { timeout: 30_000 });
      const session = (await context.cookies(stand.url)).find((c) => c.name === 'cohort_console_session');
      expect(session?.value ?? '').toBe('');
      // And nobody is signed in on this browser, as the node sees it.
      expect((await page.request.get(`${stand.url}/api/whoami`)).status()).toBe(401);
    } finally {
      await attacker.close();
    }
  });

  describe('the four screens in front of the door', () => {
    it('says the provider did not answer, rather than blaming the token', async () => {
      await signOut();
      await page.goto(`${stand.url}/sign-in?state=unreachable`, { waitUntil: 'domcontentloaded' });
      await page
        .getByText(fill(operator.signIn.errors.unreachable.title, { provider: 'Clinic identity' }), { exact: true })
        .waitFor();
    });

    it('says a cancelled sign-in is a signed-out browser and offers the way back', async () => {
      await signOut();
      idp.refuseNextSignIn();
      await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('link', { name: fill(operator.signIn.action, { provider: 'Clinic identity' }) }).click();

      await page.waitForURL(/\/sign-in\?state=signedOut/, { timeout: 30_000 });
      await page.getByText(operator.signIn.signedOutTitle, { exact: true }).waitFor();
    });
  });

  it('signs out here and at the provider, and the screens are shut again', async () => {
    await signOut();
    await signInAs('officer');

    await page.goto(`${stand.url}/auth/logout`, { waitUntil: 'domcontentloaded' });
    // The provider's own logout sent the browser back to the signed-out screen.
    await page.waitForURL(/\/sign-in\?state=signedOut/, { timeout: 30_000 });
    await page.getByText(operator.signIn.signedOutTitle, { exact: true }).waitFor();

    // The cookie is cleared, so the next screen is the door again — and this time
    // without any `next`, because the browser asked for the root.
    await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => new URL(page.url()).pathname).toBe('/sign-in');
  });

  it('tells an open screen its session ended, rather than calling the node unreachable', async () => {
    await signOut();
    await signInAs('viewer');
    await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
    // The Session Room is on screen: the node wrote `policy.loaded` at start-up.
    await page.getByText(product.state.unreachable, { exact: true }).waitFor({ state: 'detached', timeout: 30_000 });

    /* The session goes away under the open screen: somebody signed out in another
       tab. The browser's own cookie is beside the point — what ended is the
       server-side session, which is where the tokens were, and the open stream
       finds that on its next tick rather than at its next connect. */
    const signedOut = await page.request.get(`${stand.url}/auth/logout`);
    expect(signedOut.ok()).toBe(true);

    await page.waitForURL(/\/sign-in\?state=signedOut/, { timeout: 30_000 });
  });
});
