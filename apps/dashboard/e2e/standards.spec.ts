import { CLINIC_DATASET, type FakeIdentityProvider, startIdentityProvider } from '@cohort-agent/node/testing';
import type { NodeFacts } from '@cohort-agent/schemas';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { operator } from '../src/copy/operator';
import { fill } from '../src/lib/product/compose';
import { standardFactsOf } from '../src/lib/standards';
import { type Stand, startStand } from './stand';

/**
 * "Standards in this node", against the node (SUP-1387 acceptance).
 *
 * Denis asked that the standards this product is built on be visible in it, and
 * the CTO's answer was one table whose every row is a **live fact**. This suite is
 * what that sentence is worth: the production dashboard server, a real node with
 * its committed officer-signed pack and the real `records-mcp` beside it, a real
 * identity provider in front, and a browser that signs in and reads the table —
 * then the same facts read straight off the node's own loopback surface, and the
 * two compared cell by cell.
 *
 * It is the one test that could catch the failure the whole design is guarding
 * against: a table of standards the product merely *says* it is built on. A
 * hard-coded row would pass every unit test in this repository and fail here.
 */
describe('the standards a reader can see', () => {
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
      cohort: {
        // The dataset is what gives this Pod a records server, which is what the
        // `mcp` row is about: without it the row would correctly say there is none.
        datasets: { clinic: CLINIC_DATASET },
        identityProviders: { clinic: idp.pack },
        oidcClientSecrets: { clinic: CLIENT_SECRET },
      },
      oidc: { clientSecret: CLIENT_SECRET },
    });
    browser = await chromium.launch();
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();
  }, 180_000);

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await stand?.close();
    await idp?.close();
  }, 120_000);

  /** What the node itself serves, read with a token of its own provider. */
  const nodeFacts = async (): Promise<NodeFacts> => {
    const token = await idp.token({ roles: ['viewer'] });
    const response = await fetch(`${stand.cohort.peer('clinic').nodeOrigin}/internal/console/facts`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    return (await response.json()) as NodeFacts;
  };

  const signIn = async (landing: string): Promise<void> => {
    idp.signInAs({ roles: ['viewer'], name: 'A. Ferreira', preferredUsername: 'viewer' });
    await page.goto(`${stand.url}${landing}`, { waitUntil: 'domcontentloaded' });
    const door = page.getByRole('link', { name: fill(operator.signIn.action, { provider: 'Clinic identity' }) });
    if (await door.isVisible().catch(() => false)) {
      await door.click();
      await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
    }
  };

  it('shows every row the node serves, with the node’s own values in it', async () => {
    await signIn('/console/overview');
    expect(new URL(page.url()).pathname).toBe('/console/overview');

    const table = page.getByRole('table');
    await table.waitFor({ timeout: 30_000 });

    const expected = standardFactsOf(await nodeFacts());
    for (const fact of expected) {
      const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: standardLabel(fact.id) }) });
      await row.waitFor({ timeout: 15_000 });
      const text = (await row.innerText()).replace(/\s+/g, ' ');

      if (fact.facts === null) {
        // The row that makes the others worth reading: a standard this
        // deployment does not run says so and shows no version.
        expect(text, fact.id).toContain(operator.overview.unavailable);
        continue;
      }
      for (const value of fact.facts) {
        expect(text.replace(/[  ]/g, ' '), `${fact.id}: ${value}`).toContain(value.replace(/[  ]/g, ' '));
      }
    }
  });

  it('carries no fact the node did not serve', async () => {
    await signIn('/console/overview');
    const facts = await nodeFacts();

    // The guardrails row is the control: nothing on these clouds runs rails, so
    // no version of them may appear anywhere on this page.
    expect(facts.standards.guardrails).toBeNull();
    const body = (await page.locator('main').innerText()).toLowerCase();
    expect(body).not.toContain('nemo guardrails 0');
    expect(body).toContain(operator.overview.unavailable.toLowerCase());
  });

  it('links each row to the screen that standard acts on, and only where there is one', async () => {
    await signIn('/console/overview');

    const rows = standardFactsOf(await nodeFacts());
    for (const fact of rows.filter((row) => row.href !== undefined)) {
      const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: standardLabel(fact.id) }) });
      const link = row.getByRole('link');
      // Named after the screen, because the standard's name is already the row's
      // first column.
      await expect.poll(() => link.getAttribute('href')).toBe(fact.href);
      expect(await link.innerText()).toBe(operator.nav[fact.where ?? 'overview']);
    }
  });

  it('lands the Peers label on the peers, not on the top of the console', async () => {
    await signIn('/console/overview');
    const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: standardLabel('rats') }) });

    await row.getByRole('link', { name: operator.nav.peers }).click();
    await page.waitForURL((url) => url.pathname === '/console', { timeout: 30_000 });

    /* The peer table is below the fold of the console's own scroll pane, so the
       fragment is the label keeping its word: without `#peers` the reader arrives
       at the boundary and has to go looking for what the link named. */
    expect(new URL(page.url()).hash).toBe('#peers');
    const peers = page.locator('#peers');
    await peers.waitFor({ timeout: 30_000 });
    await expect.poll(() => peers.evaluate((node) => node.getBoundingClientRect().top < window.innerHeight)).toBe(true);
  });

  it('is behind the login, like every other screen of the console', async () => {
    await page.goto(`${stand.url}/auth/logout`, { waitUntil: 'domcontentloaded' });
    await context.clearCookies();
    await page.goto(`${stand.url}/console/overview`, { waitUntil: 'domcontentloaded' });

    await expect.poll(() => new URL(page.url()).pathname).toBe('/sign-in');
  });
});

/** The word the chip and the row share, by standard id (`operator.standards`). */
function standardLabel(id: keyof typeof operator.standards): string {
  return operator.standards[id].label;
}
