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

  /**
   * The row that lost its link and got it back (SUP-1400, then SUP-1419).
   *
   * `IETF RATS` pointed at `/console#peers` — the fragment the read-only
   * console's peer table answers to — and that was the label keeping its word for
   * as long as `/console` was that screen. A deployment with an identity provider
   * has the operator console's boundary editor there, with no peer table on it,
   * so the fragment would have named an element the screen does not have and the
   * reader would have arrived at the boundary looking for peers. A row with
   * nowhere to go draws no link (SUP-1344) — and this is the row arriving
   * somewhere, which is the peers screen itself.
   */
  it('lands the attestation label on the screen where an inspection is read', async () => {
    await signIn('/console/overview');
    const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: standardLabel('rats') }) });
    await row.waitFor({ timeout: 30_000 });

    /* And the row is still a row of facts: what it gained is the link, not the
       cloud and the evidence digest this node serves for that standard. The
       digest is grouped for reading, so the assertion is on the row's own words
       rather than on the number as one string. */
    const text = await row.innerText();
    expect(text).toContain('evidence');
    expect(text).toContain('cloud ');

    await row.getByRole('link', { name: operator.nav.peers }).click();
    await page.waitForURL((url) => url.pathname === '/console/peers', { timeout: 30_000 });
    await page.getByText(operator.peers.title, { exact: true }).waitFor({ timeout: 30_000 });
  });

  /**
   * The rows that still have nowhere to go.
   *
   * Four of the eight, and each draws a dash rather than a control that does
   * nothing. The assertion is on the set rather than on a count, so the next
   * screen to land moves one name from here to the test above.
   */
  it('draws no link on the rows whose screens this release does not serve', async () => {
    await signIn('/console/overview');
    for (const id of ['mcp', 'spiffe', 'guardrails', 'a2a'] as const) {
      const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: standardLabel(id) }) });
      if ((await row.count()) === 0) continue;
      const facts = standardFactsOf(await nodeFacts()).find((fact) => fact.id === id);
      if (facts?.href !== undefined) continue;
      await expect.poll(() => row.getByRole('link').count()).toBe(0);
    }
  });

  it('lands the boundary label on the boundary this node is running', async () => {
    await signIn('/console/overview');
    const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: standardLabel('cedar') }) });

    await row.getByRole('link', { name: operator.nav.boundary }).click();
    await page.waitForURL((url) => url.pathname === '/console', { timeout: 30_000 });

    await page.getByText(operator.boundary.title, { exact: true }).waitFor({ timeout: 30_000 });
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
