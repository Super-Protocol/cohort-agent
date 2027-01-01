import { CLINIC_DATASET, type FakeIdentityProvider, startIdentityProvider } from '@cohort-agent/node/testing';
import type { ConsoleSessionTemplate, SessionStart } from '@cohort-agent/schemas';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { operator } from '../src/copy/operator';
import { fill } from '../src/lib/product/compose';
import { type Stand, startStand } from './stand';

/**
 * The hint the dead-end form ended on, which is the one sentence this screen
 * must never draw (SUP-1454).
 *
 * Read once, and read strictly: `missing` is a `Record<string, string>`, so a
 * `?? ''` at the assertion would search the page for the empty string the day
 * the key is renamed — and an assertion over a locator that matches everything
 * is not the assertion it reads as.
 */
const CRITERIA_HINT = operator.sessions.missing.criteria;
if (CRITERIA_HINT === undefined) throw new Error('operator.sessions.missing.criteria is what this screen must not say');

/**
 * The sessions screen of an organization that states no study brief (SUP-1454).
 *
 * The Clinic's own console, which is the half of this cohort nobody had driven
 * from a browser: its node publishes a criterion vocabulary and its pack carries
 * no brief, because a clinic answers questions rather than asking them. The
 * screen did not say so. It offered *Start a session*, opened the question form
 * on a catalogue with no question in it, drew an empty *What to ask about* — and
 * refused to enable *Start the session* with a sentence telling the operator to
 * choose a criterion the fieldset never offered. A dead-end control on the
 * console the walkthrough films.
 *
 * Its own stand rather than a case in `console-sessions.spec.ts`: that suite's
 * node is the sponsor, and what is being tested here is a deployment, not a
 * state of that deployment. The briefed shape is the whole of that file.
 *
 * Both halves are asserted, as everything on this surface is: what the browser
 * shows, and what `GET /internal/console/sessions/template` serves it out of —
 * because a console that drew *no study brief* over a node that carries one, or
 * a form over a node that carries none, is the same failure in either direction.
 */
describe('the sessions screen of a node with no study brief', () => {
  let idp: FakeIdentityProvider;
  let stand: Stand;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;

  const CLIENT_SECRET = 'the-dashboards-own-secret';
  const PROVIDER = 'Clinic identity';

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: PROVIDER, clientSecret: CLIENT_SECRET });
    stand = await startStand({
      organizations: ['clinic'],
      viewer: 'clinic',
      subscribeTo: [],
      cohort: {
        // The dataset is what this organization has instead of a question: notes
        // to answer from, and no brief of its own to ask one with.
        datasets: { clinic: CLINIC_DATASET },
        identityProviders: { clinic: idp.pack },
        oidcClientSecrets: { clinic: CLIENT_SECRET },
      },
      oidc: { clientSecret: CLIENT_SECRET },
    });
    browser = await chromium.launch();
    context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: 'light' });
    page = await context.newPage();
  }, 300_000);

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await stand?.close();
    await idp?.close();
  }, 180_000);

  const signInAs = async (role: 'operator' | 'viewer'): Promise<void> => {
    await page.goto('about:blank');
    await page.goto(`${stand.url}/auth/logout`, { waitUntil: 'domcontentloaded' });
    await context.clearCookies();
    idp.signInAs({ roles: [role], name: `${role} of the Clinic`, preferredUsername: role });
    await page.goto(`${stand.url}/console/sessions`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: fill(operator.signIn.action, { provider: PROVIDER }) }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
  };

  /** What a start may be built out of, straight from the node. */
  const templateOnTheNode = async (): Promise<ConsoleSessionTemplate> => {
    const token = await idp.token({ roles: ['viewer'] });
    const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/sessions/template`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    return (await response.json()) as ConsoleSessionTemplate;
  };

  it('is a node with a vocabulary and no question of its own', async () => {
    const template = await templateOnTheNode();

    // No brief, which is the fact the screen is about.
    expect(template.parameters).toBeUndefined();
    expect(template.minSampleSize).toBeUndefined();
    /* And a published vocabulary under it: the criterion ids this node would
       compare against are there, which is exactly why the form looked buildable
       — the domains close a question this organization does not ask. */
    expect(template.criteria.length).toBeGreaterThan(0);
    expect(template.attributeClasses.length).toBeGreaterThan(0);
  });

  it('offers an operator no start, and says which deployment this is', async () => {
    await signInAs('operator');

    expect(new URL(page.url()).pathname).toBe('/console/sessions');
    await page.getByRole('heading', { name: operator.sessions.title, level: 1 }).waitFor({ timeout: 30_000 });

    // The sentence stands where the control was, and it is one a reader can act
    // on: this organization states no brief, so it answers rather than asks.
    await page.getByText(operator.sessions.noBriefNote, { exact: true }).waitFor({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: operator.sessions.start }).count()).resolves.toBe(0);
    // And no form behind it: not an empty one, and not a *Start the session*
    // nothing can enable.
    await expect(page.getByRole('heading', { name: operator.sessions.parameters }).count()).resolves.toBe(0);
    await expect(page.getByRole('button', { name: operator.sessions.launch }).count()).resolves.toBe(0);
    await expect(page.getByText(CRITERIA_HINT, { exact: true }).count()).resolves.toBe(0);
    // Nor anything to run again: this deployment has no question to ask twice.
    await expect(page.getByText(operator.sessions.rerunNote).count()).resolves.toBe(0);
  });

  /**
   * The node answers a start on such a deployment with the reason, not an error.
   *
   * The screen not drawing the control is the convenience; this is the fact
   * behind it, and it is the node's — so an operator who reached the start some
   * other way is told the same thing the screen says.
   */
  it('answers a start it is asked directly with no-study-brief, and mints nothing', async () => {
    const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/sessions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await idp.token({ roles: ['operator'] })}`,
      },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(202);
    const start = (await response.json()) as SessionStart;
    expect(start).toMatchObject({ accepted: false, reason: 'no-study-brief' });
  });

  /**
   * A viewer on the same node reads the deployment's own reason and not the
   * role's.
   *
   * One absent control, so one sentence — the same rule the running card follows
   * for a session that cannot be stopped: a laboratory's viewer is not short of a
   * permission to start the question this organization does not ask.
   */
  it('tells a viewer the same thing, once', async () => {
    await signInAs('viewer');
    await page.getByRole('heading', { name: operator.sessions.title, level: 1 }).waitFor({ timeout: 30_000 });

    await page.getByText(operator.sessions.noBriefNote, { exact: true }).waitFor({ timeout: 15_000 });
    await expect(
      page.getByText(fill(operator.sessions.startNote, { role: 'viewer' }), { exact: true }).count(),
    ).resolves.toBe(0);
  });
});
