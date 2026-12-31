import { type FakeIdentityProvider, startIdentityProvider } from '@cohort-agent/node/testing';
import type { ConsoleBoundary } from '@cohort-agent/schemas';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { operator } from '../src/copy/operator';
import { fill } from '../src/lib/product/compose';
import { type Stand, startStand } from './stand';

/**
 * The boundary editor, driven in a real browser against a real node
 * (ADR-010 §2, SUP-1400).
 *
 * The production dashboard server, the Clinic's own node with the committed
 * officer-signed set on it, a state volume for the applied generations, and a
 * provider that runs the authorization code flow. A browser does what an officer
 * does: signs in, changes the sentence, reads the Cedar the node compiled out of
 * it, says why, applies — and the node compiles, validates, signs, records and
 * switches.
 *
 * What makes it worth the minute it costs is the one claim the screen cannot
 * make on its own: **the sentence on screen is the boundary the node is
 * running**. Every assertion below is paired — what the browser shows, and what
 * `GET /internal/console/boundary` says a moment later — because a console that
 * drew a convincing "Applied and signed" over a node that had applied nothing
 * would be the one failure on this surface nobody could catch by looking.
 *
 * The three refusals are here for the same reason. A 409 on a stale base, a 422
 * the compiler names a field in, and a 403 for the role that may not apply are
 * all the node's, and the screen has to turn each into something an officer can
 * act on rather than into "something went wrong".
 */
describe('the boundary editor on the node', () => {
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
      cohort: { identityProviders: { clinic: idp.pack }, oidcClientSecrets: { clinic: CLIENT_SECRET } },
      oidc: { clientSecret: CLIENT_SECRET },
    });
    browser = await chromium.launch();
    context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: 'light' });
    page = await context.newPage();
  }, 180_000);

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await stand?.close();
    await idp?.close();
  }, 120_000);

  const signInAs = async (role: 'officer' | 'operator' | 'viewer', landing: string): Promise<void> => {
    await page.goto(`${stand.url}/auth/logout`, { waitUntil: 'domcontentloaded' });
    await context.clearCookies();
    idp.signInAs({ roles: [role], name: `${role} of the Clinic`, preferredUsername: role });
    await page.goto(`${stand.url}${landing}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: fill(operator.signIn.action, { provider: PROVIDER }) }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
  };

  /** The boundary this node is running, straight from the node. */
  const onTheNode = async (): Promise<ConsoleBoundary> => {
    const token = await idp.token({ roles: ['officer'] });
    const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/boundary`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });
    return (await response.json()) as ConsoleBoundary;
  };

  /** The officer's own readings of each rule, as the set in force carries them. */
  const summariesOnTheNode = async (): Promise<Record<string, string>> =>
    Object.fromEntries((await onTheNode()).policy.rules.map((rule) => [rule.id, rule.text]));

  /**
   * A change applied straight to the node, as another officer's browser would.
   *
   * What makes a screen stale: it is the second officer, and this suite is the
   * first one's browser.
   */
  const appliedElsewhere = async (minimum: string): Promise<Response> => {
    const boundary = await onTheNode();
    return await fetch(`${stand.viewer.nodeOrigin}/internal/console/boundary/apply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await idp.token({ roles: ['officer'], preferredUsername: 'another.officer' })}`,
      },
      body: JSON.stringify({
        slots: boundary.slots.map((slot) => (slot.id === 'minimum' ? { ...slot, value: minimum } : slot)),
        summaries: Object.fromEntries(boundary.policy.rules.map((rule) => [rule.id, rule.text])),
        baseGeneration: boundary.generation ?? 0,
        reason: 'applied from another screen',
      }),
    });
  };

  /** Open the draft and move the floor to `minimum`, waiting for the node's answer. */
  const draftFloorAt = async (minimum: string): Promise<void> => {
    await page.getByRole('button', { name: operator.boundary.edit }).click();
    await page.getByText(operator.boundary.draftTitle, { exact: true }).waitFor({ timeout: 15_000 });
    await page.getByRole('button', { name: /^10 \(clinic-aggregates/ }).click();
    await page.getByLabel(operator.boundary.numberTitle).fill(minimum);
  };

  describe('what an officer arrives at', () => {
    it('is the sentence the node is running, inside the console', async () => {
      await signInAs('officer', '/console');

      expect(new URL(page.url()).pathname).toBe('/console');
      await page.getByText(operator.boundary.title, { exact: true }).waitFor({ timeout: 30_000 });
      // Generation 0 is the set in the signed pack: nobody applied it through a
      // console, so the screen says so rather than naming an actor it has not got.
      await page.getByText(operator.boundary.anchored, { exact: true }).waitFor({ timeout: 15_000 });
      await expect(page.getByText(fill(operator.boundary.generation, { generation: 0 })).count()).resolves.toBe(1);
      expect((await onTheNode()).generation).toBe(0);
    });

    it('draws the one control for the role that has it', async () => {
      await expect(page.getByRole('button', { name: operator.boundary.edit }).count()).resolves.toBe(1);
    });
  });

  describe('edit, preview, apply', () => {
    it('compiles the draft on the node and shows the hash it would have', async () => {
      await signInAs('officer', '/console');
      await page.getByRole('button', { name: operator.boundary.edit }).waitFor({ timeout: 30_000 });
      await draftFloorAt('25');

      /* The aside is the node's answer: the compiled Cedar with the lines that
         differ marked, and the hash this set *would* have. The browser compiled
         nothing and hashed nothing — it marked the difference between two texts
         the node produced. */
      await page.getByText(operator.boundary.review.hashNext, { exact: true }).waitFor({ timeout: 30_000 });
      await expect(page.getByText('context.minSampleSize >= 25 &&').first().isVisible()).resolves.toBe(true);
      // And nothing is in force differently while a draft is open.
      expect((await onTheNode()).generation).toBe(0);
    });

    it('offers the readings this change made stale, and rewrites none of them', async () => {
      /* `@summary` is inside the Cedar AST and travels under the same meaning
         hash as the rule it describes, so the node refuses to write one. The two
         clinic rules whose reading says "at least 10 people" are the two offered. */
      await page.getByText(operator.boundary.summaries.title, { exact: true }).waitFor({ timeout: 15_000 });
      for (const rule of ['clinic-aggregates', 'clinic-psi-run']) {
        await page.getByLabel(rule, { exact: true }).fill(`${rule}: the sample is at least 25 people.`);
      }
      await expect(page.getByLabel('clinic-no-raw-records', { exact: true }).count()).resolves.toBe(0);
    });

    it('will not apply without the reason the node records', async () => {
      await page.getByRole('button', { name: operator.boundary.draftReview }).click();
      await page.getByText(operator.boundary.review.title, { exact: true }).waitFor({ timeout: 15_000 });

      await expect(
        page.getByRole('button', { name: operator.boundary.review.apply, exact: true }).isDisabled(),
      ).resolves.toBe(true);
      await page.getByText(operator.boundary.review.reasonMissing, { exact: true }).waitFor({ timeout: 10_000 });
    });

    it('states what applying closes before anything is applied', async () => {
      // Nothing is agreed on this stand, and the count of none is a sentence
      // rather than two zeroes on a confirmation screen.
      await page.getByText(operator.boundary.review.closesNothing, { exact: true }).waitFor({ timeout: 15_000 });
    });

    it('applies: the node compiles, signs, records and switches', async () => {
      await page.getByLabel(operator.boundary.review.reason, { exact: true }).fill('the ethics board raised the floor');
      await page.getByRole('button', { name: operator.boundary.review.apply, exact: true }).click();

      await page.getByText(operator.boundary.done.title, { exact: true }).waitFor({ timeout: 60_000 });
      await page.getByText(fill(operator.boundary.done.note, { generation: 1 }), { exact: true }).waitFor();
      // The receipt the change was written as, and how long that id resolves for.
      await expect(page.getByText(/This change is receipt /).isVisible()).resolves.toBe(true);
      await page.getByText(operator.boundary.done.receiptNote, { exact: true }).waitFor();
    });

    it('is the boundary the node is now running, not a screen that says so', async () => {
      const boundary = await onTheNode();

      expect(boundary.generation).toBe(1);
      expect(boundary.slots.find((slot) => slot.id === 'minimum')?.value).toBe('25');
      expect(boundary.source.map((file) => file.text).join('\n')).toContain('context.minSampleSize >= 25');
      // The reading the officer wrote, under the same meaning hash as the rule.
      expect(boundary.policy.rules.find((rule) => rule.id === 'clinic-aggregates')?.text).toBe(
        'clinic-aggregates: the sample is at least 25 people.',
      );
      expect(boundary.appliedBy).toBe('officer of the Clinic');
    });

    it('is one row of the change history, with what moved in the sentence’s words', async () => {
      await page.goto(`${stand.url}/console/history`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: operator.history.title }).waitFor({ timeout: 30_000 });

      await page.getByText('smallest group 10 → 25', { exact: true }).waitFor({ timeout: 15_000 });
      await page.getByText('officer of the Clinic', { exact: true }).first().waitFor();
      await page.getByText(operator.history.current, { exact: true }).waitFor();
      /* The anchor is the row nobody applied through a console, and it is offered
         no rollback: generation 0 is where the chain starts. */
      await page.getByText(operator.history.anchored, { exact: true }).waitFor();
    });

    it('offers a rollback as applying an earlier sentence again', async () => {
      await page.getByRole('link', { name: operator.history.rollback }).first().click();
      await page.waitForURL(/\/console\?rollback=0/, { timeout: 30_000 });

      /* The editor, with generation 0's sentence in the draft: the officer
         reviews the diff and the hash and applies it like any other change. The
         floor the pack carried was 10, and the set in force has 25. */
      await page.getByText(operator.boundary.draftTitle, { exact: true }).waitFor({ timeout: 30_000 });
      await page.getByText('smallest group', { exact: true }).waitFor({ timeout: 15_000 });
      await expect(page.getByText(fill(operator.boundary.changingGeneration, { generation: 1 })).count()).resolves.toBe(
        1,
      );
      // Nothing is applied by opening it.
      expect((await onTheNode()).generation).toBe(1);
    });

    it('opens no draft for a rollback parameter with no value in it', async () => {
      /* `Number('')` is `0`, and `?rollback=` would otherwise have opened a draft
         of generation 0 for anybody whose role may apply one (CTO review of
         PR #104). A parameter with no value asks for nothing. */
      await page.goto(`${stand.url}/console?rollback=`, { waitUntil: 'domcontentloaded' });
      await page.getByText(operator.boundary.title, { exact: true }).waitFor({ timeout: 30_000 });

      await expect(page.getByText(operator.boundary.draftTitle, { exact: true }).count()).resolves.toBe(0);
      await page.getByRole('button', { name: operator.boundary.edit }).waitFor({ timeout: 15_000 });
    });
  });

  describe('a screen drawn against a boundary that has since moved', () => {
    it('is refused with the generation in force, and the screen says it moved', async () => {
      await signInAs('officer', '/console');
      await page.getByRole('button', { name: operator.boundary.edit }).waitFor({ timeout: 30_000 });
      /* The floor is 25 after the apply above, so this draft moves it to 40 and
         the second officer moves it to 30 underneath. */
      await page.getByRole('button', { name: operator.boundary.edit }).click();
      await page.getByText(operator.boundary.draftTitle, { exact: true }).waitFor({ timeout: 15_000 });
      await page.getByRole('button', { name: /^25 \(clinic-aggregates/ }).click();
      await page.getByLabel(operator.boundary.numberTitle).fill('40');
      await page.getByRole('button', { name: operator.boundary.draftReview }).click();
      await page.getByLabel(operator.boundary.review.reason, { exact: true }).fill('raising it further');

      // Somebody else applies while this draft is open.
      expect((await appliedElsewhere('30')).status).toBe(200);

      await page.getByRole('button', { name: operator.boundary.review.apply, exact: true }).click();
      await page.getByText(operator.boundary.refused.title, { exact: true }).waitFor({ timeout: 60_000 });
      await page.getByText(operator.boundary.refused.stale, { exact: true }).waitFor();
      await page.getByRole('button', { name: operator.boundary.refused.reload }).waitFor();
    });

    it('left the other officer’s change in force and wrote nothing of its own', async () => {
      const boundary = await onTheNode();
      expect(boundary.generation).toBe(2);
      expect(boundary.slots.find((slot) => slot.id === 'minimum')?.value).toBe('30');
    });

    it('re-reads the sentence that is running when the officer asks it to', async () => {
      await page.getByRole('button', { name: operator.boundary.refused.reload }).click();

      await page.getByText(fill(operator.boundary.appliedBy, { who: 'another.officer' }), { exact: false }).waitFor({
        timeout: 30_000,
      });
      await expect(page.getByText(fill(operator.boundary.generation, { generation: 2 })).count()).resolves.toBe(1);
    });
  });

  describe('a change the signed set makes uncheckable', () => {
    it('names the field, verbatim, and signs nothing', async () => {
      await signInAs('officer', '/console');
      await page.getByRole('button', { name: operator.boundary.edit }).waitFor({ timeout: 30_000 });
      await page.getByRole('button', { name: operator.boundary.edit }).click();
      await page.getByText(operator.boundary.draftTitle, { exact: true }).waitFor({ timeout: 15_000 });
      await page.getByRole('button', { name: /^30 \(clinic-aggregates/ }).click();
      /* Not validated in the browser: the compiler takes a whole number of at
         least one and the refusal is the node's own, which is the message an
         officer can act on rather than this screen's guess at one. */
      await page.getByLabel(operator.boundary.numberTitle).fill('0');

      await page.getByText(operator.boundary.invalid.title, { exact: true }).waitFor({ timeout: 30_000 });
      await page.getByText(operator.boundary.invalid.field, { exact: true }).waitFor();
      await page.getByText('slots', { exact: true }).waitFor();
      await expect(page.getByText(/is not a whole number of people/).isVisible()).resolves.toBe(true);
      expect((await onTheNode()).generation).toBe(2);
    });

    it('is the same answer for a reading nobody wrote, relayed with the node’s field', async () => {
      /* The one refusal the screen cannot reach — it always sends the readings
         off the set in force — so it is asserted where it arrives: the relay that
         forwards this person's token to the node (ADR-010 appendix, 422 with the
         field). */
      const boundary = await onTheNode();
      const response = await page.request.post(`${stand.url}/api/console/boundary/apply`, {
        data: {
          slots: boundary.slots.map((slot) => (slot.id === 'minimum' ? { ...slot, value: '35' } : slot)),
          summaries: {},
          baseGeneration: boundary.generation ?? 0,
          reason: 'no reading of my own',
        },
      });

      expect(response.status()).toBe(422);
      const refused = (await response.json()) as { status: string; field: string; reason: string };
      expect(refused).toMatchObject({ status: 'uncheckable', field: 'slots' });
      expect(refused.reason).toContain('no @summary');
      expect((await onTheNode()).generation).toBe(2);
    });

    it('refuses the same body from an operator, because applying is an officer’s', async () => {
      await signInAs('operator', '/console');
      const boundary = await onTheNode();
      const response = await page.request.post(`${stand.url}/api/console/boundary/apply`, {
        data: {
          slots: boundary.slots,
          summaries: await summariesOnTheNode(),
          baseGeneration: boundary.generation ?? 0,
          reason: 'not mine to make',
        },
      });

      // The node is the enforcement point and the relay carries its verdict with
      // the role in it: a 403 the dashboard answered on its own would be a second
      // enforcement point that can drift from the first.
      expect(response.status()).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ status: 'forbidden', requiredRole: 'officer' });
      expect((await onTheNode()).generation).toBe(2);
    });
  });

  describe('the two roles that read the same page', () => {
    for (const role of ['operator', 'viewer'] as const) {
      it(`shows ${role} the sentence and no control, with the reason`, async () => {
        await signInAs(role, '/console');
        await page.getByText(operator.boundary.title, { exact: true }).waitFor({ timeout: 30_000 });

        await expect(page.getByRole('button', { name: operator.boundary.edit }).count()).resolves.toBe(0);
        await page.getByText(fill(operator.boundary.editNote, { role }), { exact: true }).waitFor({ timeout: 15_000 });
        // The sentence itself is read by every role behind this door.
        await expect(page.getByText(/for groups of at least/).isVisible()).resolves.toBe(true);
      });
    }

    it('does not open the editor for a role that may not apply, however it is reached', async () => {
      /* A rollback opens a draft, and a draft is an officer's. The control that
         leads there is drawn for that role alone, and a URL is not a role: a
         viewer who typed this would otherwise be looking at a screen whose every
         control the node answers 403 to. */
      await page.goto(`${stand.url}/console?rollback=0`, { waitUntil: 'domcontentloaded' });
      await page.getByText(operator.boundary.title, { exact: true }).waitFor({ timeout: 30_000 });

      await expect(page.getByText(operator.boundary.draftTitle, { exact: true }).count()).resolves.toBe(0);
      await expect(
        page.getByRole('button', { name: operator.boundary.review.apply, exact: true }).count(),
      ).resolves.toBe(0);
    });

    it('shows the change history to a viewer with no rollback on any row', async () => {
      await page.goto(`${stand.url}/console/history`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: operator.history.title }).waitFor({ timeout: 30_000 });

      await page.getByText('smallest group 10 → 25', { exact: true }).waitFor({ timeout: 15_000 });
      await expect(page.getByRole('link', { name: operator.history.rollback }).count()).resolves.toBe(0);
    });
  });
});
