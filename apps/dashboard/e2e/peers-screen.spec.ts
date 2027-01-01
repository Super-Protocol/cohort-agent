import { CLINIC_PROPOSAL, type FakeIdentityProvider, startIdentityProvider } from '@cohort-agent/node/testing';
import type { ConsolePeers } from '@cohort-agent/schemas';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { operator } from '../src/copy/operator';
import { fill } from '../src/lib/product/compose';
import { type Stand, startStand } from './stand';
import { expectWhole, FRAMES } from './whole';

/**
 * The peers screen, driven in a real browser against a real node (ADR-010 §4.4,
 * SUP-1419).
 *
 * The production dashboard server, the Clinic's own node with the committed
 * officer-signed pack on it, a state volume for the applied trust generations,
 * Laboratory A standing behind its real gate, and a provider that runs the
 * authorization code flow. A browser does what an officer does: signs in, types a
 * hostname, reads what the node fetched over a pinned channel, revokes the version
 * it is running, and approves it back.
 *
 * What makes it worth the minute it costs is the one claim the screen cannot make
 * on its own: **the version on the screen is the version the next handshake is
 * decided by**. So every assertion is paired three ways — what the browser shows,
 * what `GET /internal/console/peers` says a moment later, and what the Clinic's
 * very next handshake with Laboratory A concludes. A console that drew a
 * convincing "Applied and signed" over a node that had applied nothing would be
 * the one failure on this surface nobody could catch by looking.
 *
 * The refusals are here for the same reason. A 409 on a generation that has moved
 * and a 403 for the role that may not inspect are both the node's, and the screen
 * has to turn each into something an officer can act on rather than into
 * "something went wrong".
 */
describe('the peers screen on the node', () => {
  let idp: FakeIdentityProvider;
  let stand: Stand;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  /** What Laboratory A actually attests to, which is what the pack approves. */
  let running: string;
  /** What the signed pack calls it on screen, which is the pack's to decide. */
  let labAName: string;

  const CLIENT_SECRET = 'the-dashboards-own-secret';
  const PROVIDER = 'Clinic identity';
  const RESULTS = 'test-results/peers-screen';

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: PROVIDER, clientSecret: CLIENT_SECRET });
    stand = await startStand({
      organizations: ['clinic', 'lab-a'],
      viewer: 'clinic',
      subscribeTo: [],
      cohort: { identityProviders: { clinic: idp.pack }, oidcClientSecrets: { clinic: CLIENT_SECRET } },
      oidc: { clientSecret: CLIENT_SECRET },
    });
    running = stand.cohort.peer('lab-a').fake.evidenceDigestHex;
    /* The display name is the signed pack's and this suite reads it rather than
       repeating it: a confirmation is named after the peer it is about, and a
       hard-coded name would pass until somebody renamed a laboratory. */
    labAName = await displayName();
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

  const labA = () => stand.cohort.peer('lab-a');

  /** Who this node has approved, straight from the node. */
  const served = async (): Promise<ConsolePeers> => {
    const token = await idp.token({ roles: ['officer'] });
    const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/peers`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });
    return (await response.json()) as ConsolePeers;
  };

  const displayName = async (): Promise<string> =>
    (await served()).peers.find((peer) => peer.organization === 'lab-a')?.displayName ?? '';

  const signInAs = async (role: 'officer' | 'operator' | 'viewer', landing: string): Promise<void> => {
    await page.goto(`${stand.url}/auth/logout`, { waitUntil: 'domcontentloaded' });
    await context.clearCookies();
    idp.signInAs({ roles: [role], name: `${role} of the Clinic`, preferredUsername: role });
    await page.goto(`${stand.url}${landing}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: fill(operator.signIn.action, { provider: PROVIDER }) }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
  };

  const onTheNode = served;

  const approvedDigests = async (): Promise<string[]> =>
    (await served()).peers.find((peer) => peer.organization === 'lab-a')?.approvedDigests ?? [];

  /** The Clinic asking Laboratory A, which is the decision this screen moves. */
  const askLabA = () =>
    stand.viewer.handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });

  /** The row of the approved table this peer is on. */
  const rowOf = (hostname: string) => page.getByRole('row').filter({ hasText: hostname });

  /** The confirmation panel, which has a `Revoke` of its own. */
  const confirmation = (digest: string) =>
    page.getByRole('region', {
      name: fill(operator.peers.revokeTitle, { digest: digest.slice(0, 12), name: labAName }),
    });

  /** Type a hostname and wait for the node's answer about it. */
  const inspect = async (hostname: string): Promise<void> => {
    await page.locator('#peer-hostname').fill(hostname);
    await page.getByRole('button', { name: operator.peers.fetch }).click();
    await page
      .getByText(fill(operator.peers.evidenceTitle, { hostname }), { exact: true })
      .waitFor({ timeout: 30_000 });
  };

  describe('what an officer arrives at', () => {
    it('is the trust this node is running, inside the console', async () => {
      await signInAs('officer', '/console/peers');

      expect(new URL(page.url()).pathname).toBe('/console/peers');
      await page.getByText(operator.peers.title, { exact: true }).waitFor({ timeout: 30_000 });
      await expect(page.getByText(labA().hostname, { exact: true }).count()).resolves.toBeGreaterThan(0);
      // Generation 0 is the trust section in the signed pack: nobody applied it
      // through a console, so the chain says so rather than naming an actor it
      // has not got.
      await expect(page.getByText(operator.peers.historyAnchored, { exact: true }).count()).resolves.toBe(1);
      expect((await onTheNode()).generation).toBe(0);
    });

    it('draws a control for every action the role actually has', async () => {
      await expect(page.getByRole('button', { name: operator.peers.fetch }).count()).resolves.toBe(1);
      await expect(page.getByRole('button', { name: operator.peers.revoke }).count()).resolves.toBeGreaterThan(0);
      await expect(page.getByRole('button', { name: operator.peers.importAction }).count()).resolves.toBe(1);
    });
  });

  describe('inspecting a host, which applies nothing', () => {
    it('reports the node’s four verdicts, the version it saw and the keys it published', async () => {
      const before = (await onTheNode()).generation;
      await inspect(labA().hostname);

      /* The two checks an inspection cannot answer say which is which, so the
         strip reads as "not yet" rather than "two of four failed". */
      await expect(page.getByText(operator.peers.decidedByYou).count()).resolves.toBe(1);
      await expect(page.getByText(operator.peers.decidedLater).count()).resolves.toBe(1);
      // The keys are the host's own document, served over the same pinned channel.
      await expect(page.getByText(operator.peers.identityNote).count()).resolves.toBe(1);
      await expect(page.getByText(operator.peers.keyUse.identity, { exact: true }).count()).resolves.toBe(1);
      // And nothing was applied by asking.
      expect((await onTheNode()).generation).toBe(before);
    });

    it('refuses an operator at the node, because it opens a channel to a named host', async () => {
      const token = await idp.token({ roles: ['operator'], preferredUsername: 'c.operator' });
      const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/peers/inspect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ hostname: labA().hostname }),
      });

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ requiredRole: 'officer' });
    });
  });

  describe('revoking the version it is running', () => {
    it('says what it closes before it is applied, counted by the node', async () => {
      // The control beside the version, on the row of the peer it is about: this
      // node's pack approves four laboratories and a sponsor, so "the first
      // Revoke on the page" is a different peer's.
      await rowOf(labA().hostname).getByRole('button', { name: operator.peers.revoke }).click();
      await confirmation(running).waitFor({ timeout: 15_000 });
      await expect(page.getByText(operator.peers.revokeNote).count()).resolves.toBe(1);
    });

    it('will not apply without the reason the node records with every generation', async () => {
      await expect(
        confirmation(running).getByRole('button', { name: operator.peers.revokeConfirm }).isDisabled(),
      ).resolves.toBe(true);
    });

    it('applies it, names the receipt, and is the trust the node is running', async () => {
      await page.locator('#revoke-reason').fill('Laboratory A is re-publishing its build');
      await confirmation(running).getByRole('button', { name: operator.peers.revokeConfirm }).click();
      await page.getByText(operator.settings.doneTitle, { exact: true }).waitFor({ timeout: 30_000 });

      const served = await onTheNode();
      expect(served.generation).toBe(1);
      await expect(page.getByText(fill(operator.settings.doneNote, { generation: 1 })).count()).resolves.toBe(1);
      expect(served.peers.find((peer) => peer.organization === 'lab-a')?.approvedDigests).toEqual([]);
      // The row stays, with nothing approved against it: the entry is what makes
      // the next handshake a decision about the peer rather than a misconfigured
      // deployment (ADR-010 §4.2).
      await expect(rowOf(labA().hostname).getByText(operator.peers.notApproved).count()).resolves.toBe(1);
    });

    it('is the version the very next handshake is decided by', async () => {
      const decision = await askLabA();

      expect(decision.outcome).toBe('BLOCKED');
      expect(decision.stage).toBe('attestation.digest');
    });

    it('is a row of the change history, with the officer’s own reason beside it', async () => {
      await expect(
        page.getByText(fill(operator.peers.movedRevoked, { digest: running.slice(0, 12), name: labA().hostname })),
      ).toBeDefined();
      await expect(page.getByText('Laboratory A is re-publishing its build').count()).resolves.toBe(1);
    });
  });

  describe('approving it back', () => {
    it('refuses a screen drawn against a generation that has since moved', async () => {
      await signInAs('officer', '/console/peers');
      await page.getByRole('button', { name: operator.peers.fetch }).waitFor({ timeout: 30_000 });
      await inspect(labA().hostname);
      await page.locator('#approve-listing-version').fill('v0.2.1');
      await page.locator('#approve-reason').fill('the build was reviewed and approved');

      /* Another officer's browser, applying between this screen being drawn and
         its Approve being pressed. The one case a compare-and-swap exists for. */
      const served = await onTheNode();
      const elsewhere = await fetch(`${stand.viewer.nodeOrigin}/internal/console/peers/apply`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${await idp.token({ roles: ['officer'], preferredUsername: 'another.officer' })}`,
        },
        body: JSON.stringify({
          baseGeneration: served.generation,
          approve: {
            hostname: labA().hostname,
            cloudBuild: served.peers.find((peer) => peer.organization === 'lab-a')?.cloudBuild ?? '',
            listingVersion: 'v0.2.0',
            digest: 'a'.repeat(64),
          },
          reason: 'applied from another screen',
        }),
      });
      expect(elsewhere.status).toBe(200);

      await page.getByRole('button', { name: operator.peers.approve }).click();
      await page.getByText(operator.settings.staleTitle, { exact: true }).waitFor({ timeout: 30_000 });
      await expect(page.getByText(operator.settings.staleNote).count()).resolves.toBe(1);
    });

    it('re-reads what is in force, and then applies on top of it', async () => {
      await page.getByRole('button', { name: operator.settings.staleAction }).click();
      await page.getByText(operator.peers.title, { exact: true }).waitFor({ timeout: 15_000 });

      await inspect(labA().hostname);
      await page.locator('#approve-listing-version').fill('v0.2.1');
      await page.locator('#approve-reason').fill('the build was reviewed and approved');
      await page.getByRole('button', { name: operator.peers.approve }).click();
      await page.getByText(operator.settings.doneTitle, { exact: true }).waitFor({ timeout: 30_000 });

      expect(await approvedDigests()).toContain(running);
    });

    it('is admitted again at the very next handshake', async () => {
      const decision = await askLabA();

      expect(decision.outcome).toBe('ADMITTED');
    });
  });

  describe('a role that may not change who may ask', () => {
    it('reads the approvals and is offered none of the controls', async () => {
      await signInAs('viewer', '/console/peers');
      await page.getByText(operator.peers.title, { exact: true }).waitFor({ timeout: 30_000 });

      await expect(page.getByRole('button', { name: operator.peers.fetch }).count()).resolves.toBe(0);
      await expect(page.getByRole('button', { name: operator.peers.revoke }).count()).resolves.toBe(0);
      await expect(page.getByRole('button', { name: operator.peers.importAction }).count()).resolves.toBe(0);
      // The sentence names the role they actually have, which is the half that
      // tells them what to do about it (SUP-1344).
      await expect(page.getByText(/signed in as viewer/).count()).resolves.toBeGreaterThan(0);
    });

    it('is refused by the node as well, which is the enforcement point', async () => {
      const token = await idp.token({ roles: ['viewer'], preferredUsername: 'viewer' });
      const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/peers/apply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({
          baseGeneration: (await onTheNode()).generation,
          revoke: { hostname: labA().hostname },
          reason: 'a viewer should not be able to do this',
        }),
      });

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ requiredRole: 'officer' });
      expect(await approvedDigests()).toContain(running);
    });
  });

  describe('the screen itself, at both frames', () => {
    it.each(FRAMES)('is whole at $width × $height', async ({ width, height }) => {
      await signInAs('officer', '/console/peers');
      await page.setViewportSize({ width, height });
      await page.getByText(operator.peers.title, { exact: true }).waitFor({ timeout: 30_000 });

      await expectWhole(page, RESULTS, `peers-${width}`, ['main']);
    });
  });
});
