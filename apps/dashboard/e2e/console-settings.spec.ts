import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CLINIC_DATASET, type FakeIdentityProvider, startIdentityProvider } from '@cohort-agent/node/testing';
import { FakePeer } from '@cohort-agent/peer-attestation/testing';
import type { ConsoleDataSources, ConsoleSettings, Ledger } from '@cohort-agent/schemas';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { operator } from '../src/copy/operator';
import { fill } from '../src/lib/product/compose';
import { type Stand, startStand } from './stand';
import { expectWhole, FRAMES } from './whole';

/**
 * The three settings screens, driven in a real browser against a real node
 * (ADR-010 §5.2–5.5, SUP-1405).
 *
 * The production dashboard server, the Clinic's own node with a records server
 * and a state volume beside it, a Confidential Router whose root the pack pins,
 * and a provider that runs the authorization code flow. A browser does what each
 * of the three roles does: signs in, changes what their role may change, says
 * why, applies — and the node signs, records and switches.
 *
 * What makes it worth the minutes it costs is the claim the screens cannot make
 * on their own: **the settings on screen are the settings the node is running
 * under**. Every assertion below is paired — what the browser shows, and what
 * `GET /internal/console/settings` says a moment later — because a console that
 * drew a convincing *Applied and signed* over a node that had applied nothing
 * would be the one failure on this surface nobody could catch by looking.
 *
 * The refusals are here for the same reason. A 409 on the counter the whole
 * organization shares, a 422 the node names a field in, and a 403 for the role
 * that may not change a section are all the node's, and each screen has to turn
 * them into something a person can act on rather than into "something went
 * wrong".
 */
const results = resolve(dirname(fileURLToPath(import.meta.url)), '../test-results/console-settings');

describe('the settings screens on the node', () => {
  let idp: FakeIdentityProvider;
  let router: FakePeer;
  let stand: Stand;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;

  const CLIENT_SECRET = 'the-dashboards-own-secret';
  const PROVIDER = 'Clinic identity';

  beforeAll(async () => {
    /* Nothing calls the router: the endpoint section is about which endpoint this
       organization approves, and that is decided before a byte leaves. What it is
       here for is a real root to pin, so that moving the endpoint to a cloud with
       no pinned root is a refusal the node actually produces. */
    router = await FakePeer.create({ hostname: 'router.test' });
    idp = await startIdentityProvider({ displayName: PROVIDER, clientSecret: CLIENT_SECRET });
    stand = await startStand({
      organizations: ['clinic'],
      viewer: 'clinic',
      subscribeTo: [],
      cohort: {
        // The dataset is what gives this Pod a records server, which is what the
        // data sources screen asks over MCP.
        datasets: { clinic: CLINIC_DATASET },
        identityProviders: { clinic: idp.pack },
        oidcClientSecrets: { clinic: CLIENT_SECRET },
        modelEndpoints: {
          clinic: {
            trust: {
              hostname: 'router.test',
              cloud: 'router-cloud',
              cloudBuild: 'router',
              rootPem: router.rootPem,
              evidenceDigest: router.evidenceDigestHex,
            },
            model: {
              basePath: '/v1',
              name: 'qwen/qwen3-coder-next',
              sampling: { temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 2048 },
            },
            apiKey: 'test-key',
          },
        },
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
    await router?.close();
  }, 180_000);

  const signInAs = async (
    role: 'officer' | 'operator' | 'viewer',
    landing: string,
    /** How long ago this person authenticated — the claim §6's ten minutes is about. */
    authenticatedMinutesAgo?: number,
  ): Promise<void> => {
    await page.goto(`${stand.url}/auth/logout`, { waitUntil: 'domcontentloaded' });
    await context.clearCookies();
    idp.signInAs({
      roles: [role],
      name: `${role} of the Clinic`,
      preferredUsername: role,
      ...(authenticatedMinutesAgo === undefined ? {} : { authenticatedMinutesAgo }),
    });
    await page.goto(`${stand.url}${landing}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: fill(operator.signIn.action, { provider: PROVIDER }) }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
  };

  /** What the node is running under, straight from the node. */
  const onTheNode = async (): Promise<ConsoleSettings> => {
    const token = await idp.token({ roles: ['viewer'] });
    const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/settings`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });
    return (await response.json()) as ConsoleSettings;
  };

  const ledgerOnTheNode = async (): Promise<Ledger> => {
    const token = await idp.token({ roles: ['viewer'] });
    const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/ledger`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });
    return (await response.json()) as Ledger;
  };

  /**
   * A change applied straight to the node, as another person's browser would.
   *
   * What makes a screen stale: the counter is one counter for the whole
   * organization, so this is somebody else moving it while a draft is open.
   */
  const appliedElsewhere = async (): Promise<Response> => {
    const page_ = await onTheNode();
    return await fetch(`${stand.viewer.nodeOrigin}/internal/console/settings/apply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await idp.token({ roles: ['operator'], preferredUsername: 'another.operator' })}`,
      },
      body: JSON.stringify({
        section: 'model.sampling',
        value: { ...page_.settings.sampling, seed: 99 },
        baseGeneration: page_.generation,
        reason: 'applied from another screen',
      }),
    });
  };

  /**
   * Type the reason this section's apply needs, inside that section.
   *
   * By id attribute and not by `#id`: the section ids carry a dot
   * (`model.sampling`), which a CSS selector reads as a class — and `CSS.escape`
   * does not exist in Node.
   */
  const reasonFor = async (section: string, text: string): Promise<void> => {
    await page.locator(`[id="reason-${section}"]`).fill(text);
  };

  describe('an operator applies the sampling numbers', () => {
    it('opens on the settings the node is running under', async () => {
      await signInAs('operator', '/console/agent');

      expect(new URL(page.url()).pathname).toBe('/console/agent');
      await page.getByRole('heading', { name: operator.sessions.agentTitle, level: 1 }).waitFor({ timeout: 30_000 });
      await expect(page.getByLabel(operator.sessions.temperature).inputValue()).resolves.toBe('0');
      await expect(page.getByLabel(operator.sessions.seed).inputValue()).resolves.toBe('1248');
      const node = await onTheNode();
      expect(node.generation).toBe(0);
      expect(node.settings.sampling?.seed).toBe(1248);
    });

    /**
     * The endpoint is read and not editable here, and the sentence names the role
     * the **node** said the section needs — `editableBy`, served with the
     * document, rather than a table this screen keeps.
     */
    it('reads the endpoint and is told whose the control is', async () => {
      await expect(page.getByLabel(operator.sessions.hostname).inputValue()).resolves.toBe('router.test');
      await expect(page.getByRole('button', { name: operator.sessions.saveEndpoint }).count()).resolves.toBe(0);
      await page.getByText(fill(operator.settings.role, { required: 'an officer’s', role: 'operator' })).waitFor({
        timeout: 15_000,
      });
    });

    it('will not apply without the reason the node records', async () => {
      await page.getByLabel(operator.sessions.seed).fill('4242');
      await expect(page.getByRole('button', { name: operator.sessions.saveSampling }).isDisabled()).resolves.toBe(true);
      await page.getByText(operator.settings.reasonMissing, { exact: true }).waitFor({ timeout: 10_000 });
    });

    it('applies: the node signs the document, records it and switches', async () => {
      await reasonFor('model.sampling', 'the study asked for a new seed');
      await page.getByRole('button', { name: operator.sessions.saveSampling }).click();

      await page.getByText(operator.settings.doneTitle, { exact: true }).waitFor({ timeout: 60_000 });
      await page.getByText(fill(operator.settings.doneNote, { generation: 1 }), { exact: true }).waitFor();
      // The receipt the change was written as, and how long that id resolves for.
      await expect(page.getByText(/This change is receipt /).isVisible()).resolves.toBe(true);
      await page.getByText(operator.settings.receiptNote, { exact: true }).waitFor();
    });

    it('is the document the node is now running under, not a screen that says so', async () => {
      const node = await onTheNode();
      expect(node.generation).toBe(1);
      expect(node.settings.sampling?.seed).toBe(4242);
      // Nothing else of the document moved: an apply is one section.
      expect(node.settings.model?.hostname).toBe('router.test');
      expect(node.history[0]?.section).toBe('model.sampling');
      expect(node.history[0]?.appliedBy).toBe('operator of the Clinic');
    });

    /**
     * A value out of the range the signed schema fixes.
     *
     * Not checked in the browser: `modelSamplingSettingsSchema` bounds the
     * temperature at 2 and the refusal is the node's own, which is the message an
     * operator can act on rather than this screen's guess at one.
     */
    it('relays a value out of range as the node’s own refusal, and applies nothing', async () => {
      await page.getByLabel(operator.sessions.temperature).fill('9');
      await reasonFor('model.sampling', 'too hot');
      await page.getByRole('button', { name: operator.sessions.saveSampling }).click();

      await page.getByText(operator.settings.uncheckableTitle, { exact: true }).waitFor({ timeout: 60_000 });
      await expect(
        page
          .getByText(/temperature/)
          .first()
          .isVisible(),
      ).resolves.toBe(true);
      expect((await onTheNode()).generation).toBe(1);
    });

    /** And the draft is kept, because the next thing that happens is one edit. */
    it('keeps the draft the refusal was about', async () => {
      await expect(page.getByLabel(operator.sessions.temperature).inputValue()).resolves.toBe('9');
    });
  });

  describe('a screen drawn against a generation that has since moved', () => {
    it('is refused with the generation in force, and says the screen moved', async () => {
      await signInAs('operator', '/console/agent');
      await page.getByRole('heading', { name: operator.sessions.agentTitle, level: 1 }).waitFor({ timeout: 30_000 });
      await page.getByLabel(operator.sessions.topP).fill('0.5');
      await reasonFor('model.sampling', 'narrowing the sampling');

      // Somebody else applies while this draft is open.
      expect((await appliedElsewhere()).status).toBe(200);

      await page.getByRole('button', { name: operator.sessions.saveSampling }).click();
      await page.getByText(operator.settings.staleTitle, { exact: true }).waitFor({ timeout: 60_000 });
      await page.getByRole('button', { name: operator.settings.staleAction }).waitFor();
    });

    it('left the other change in force and wrote nothing of its own', async () => {
      const node = await onTheNode();
      expect(node.generation).toBe(2);
      expect(node.settings.sampling?.seed).toBe(99);
      expect(node.settings.sampling?.topP).toBe(1);
    });

    it('re-reads what is in force when the operator asks it to', async () => {
      await page.getByRole('button', { name: operator.settings.staleAction }).click();
      await expect.poll(() => page.getByLabel(operator.sessions.seed).inputValue(), { timeout: 30_000 }).toBe('99');
      await expect(page.getByLabel(operator.sessions.topP).inputValue()).resolves.toBe('1');
    });
  });

  describe('an officer applies the model endpoint', () => {
    it('is refused with the field where no cloud root is pinned, and applies nothing', async () => {
      await signInAs('officer', '/console/agent');
      await page.getByRole('heading', { name: operator.sessions.agentTitle, level: 1 }).waitFor({ timeout: 30_000 });

      await page.getByLabel(operator.sessions.cloud, { exact: true }).fill('us-central');
      await reasonFor('model.endpoint', 'moving the router');
      await page.getByRole('button', { name: operator.sessions.saveEndpoint }).click();

      await page.getByText(operator.settings.uncheckableTitle, { exact: true }).waitFor({ timeout: 60_000 });
      // The field, as the node named it (ADR-010 appendix).
      await page.getByText('model.cloud', { exact: true }).waitFor({ timeout: 15_000 });
      await expect(page.getByText(/pins no cloud root/).isVisible()).resolves.toBe(true);
      expect((await onTheNode()).settings.model?.cloud).toBe('router-cloud');
    });

    it('applies a change the pinned roots can check', async () => {
      const before = (await onTheNode()).generation;
      await page.getByLabel(operator.sessions.cloud, { exact: true }).fill('router-cloud');
      await page.getByLabel(operator.sessions.model, { exact: true }).fill('qwen/qwen3-coder-next-2');
      await reasonFor('model.endpoint', 'the router serves a newer model');
      await page.getByRole('button', { name: operator.sessions.saveEndpoint }).click();

      await page.getByText(operator.settings.doneTitle, { exact: true }).waitFor({ timeout: 60_000 });
      const node = await onTheNode();
      expect(node.generation).toBe(before + 1);
      expect(node.settings.model?.name).toBe('qwen/qwen3-coder-next-2');
    });
  });

  /**
   * An officer whose authentication is older than the ten minutes the node wants
   * (ADR-010 §6).
   *
   * Two halves, and the screen only owns the first. The step-up gate draws itself
   * instead of the Apply, so a person using the screen does not reach the
   * refusal — but `whoami` is re-read every thirty seconds, so the window is
   * narrowed and not closed, and the relay reaches it directly. What this pins is
   * the answer the screen's `stale-auth` state is drawn from: a 403 the node
   * **gave**, with `requiredRole` on it so the relay keeps it as a refusal rather
   * than as the door, and nothing applied.
   */
  describe('an officer whose authentication has gone stale', () => {
    it('is asked to prove who they are again instead of being offered the apply', async () => {
      await signInAs('officer', '/console/agent', 40);
      await page.getByRole('heading', { name: operator.sessions.agentTitle, level: 1 }).waitFor({ timeout: 30_000 });

      await page.getByText(operator.session.stepUpTitle, { exact: true }).first().waitFor({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: operator.sessions.saveEndpoint }).count()).resolves.toBe(0);
    });

    it('meets a 403 stale-auth at the relay, with nothing applied', async () => {
      const before = await onTheNode();
      const response = await page.request.post(`${stand.url}/api/console/settings/apply`, {
        data: {
          section: 'model.endpoint',
          value: { ...before.settings.model, name: 'qwen/qwen3-coder-next-3' },
          baseGeneration: before.generation,
          reason: 'applied past the step-up',
        },
      });

      expect(response.status()).toBe(403);
      /* `requiredRole` is what makes the relay keep this as a refusal rather than
         as the door, and `reason` is what the screen draws the state from: the
         node answered, so it is not *the node did not sign it* and there is
         nothing that could have landed. */
      await expect(response.json()).resolves.toMatchObject({
        status: 'forbidden',
        reason: 'stale-auth',
        requiredRole: 'officer',
      });
      const after = await onTheNode();
      expect(after.generation).toBe(before.generation);
      expect(after.settings.model?.name).toBe(before.settings.model?.name);
    });

    it('refuses the key rotation the same way, for the same reason', async () => {
      const before = await ledgerOnTheNode();
      const response = await page.request.post(`${stand.url}/api/console/keys/rotate`, {
        data: { reason: 'rotated past the step-up' },
      });

      expect(response.status()).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ status: 'forbidden', reason: 'stale-auth' });
      // The key did not move, which is the half the screen must not misreport.
      expect((await ledgerOnTheNode()).signingKid).toBe(before.signingKid);
    });
  });

  describe('the data sources screen', () => {
    it('lists what the records server serves, joined to what the signed set declares', async () => {
      await signInAs('operator', '/console/sources');
      await page.getByRole('heading', { name: operator.sources.title, level: 1 }).waitFor({ timeout: 30_000 });

      await page.getByText('clinic-records', { exact: true }).first().waitFor({ timeout: 15_000 });
      await page.getByText(operator.sources.bound, { exact: true }).waitFor();
      // The classes of the signed `Cohort::Dataset`, which is what Cedar decides on.
      await expect(page.getByText('biomarker.x.presence', { exact: true }).isVisible()).resolves.toBe(true);

      const token = await idp.token({ roles: ['operator'] });
      const served = (await (
        await fetch(`${stand.viewer.nodeOrigin}/internal/console/data-sources`, {
          headers: { accept: 'application/json', authorization: `Bearer ${token}` },
        })
      ).json()) as ConsoleDataSources;
      expect(served.bound).toBe('clinic-records');
      expect(served.datasets.find((dataset) => dataset.datasetId === 'clinic-records')?.declaredInBoundary).toBe(true);
    });

    /**
     * The 422 this screen exists to render as a state.
     *
     * The relay is where it is asserted from, because the screen will not offer a
     * control for an undeclared row — which is the point of `declaredInBoundary`
     * being a reason on the row rather than a hidden one. What a person gets if
     * they reach the write another way is the node's own sentence.
     */
    it('relays an undeclared dataset as the node’s own refusal, with the field', async () => {
      const node = await onTheNode();
      const response = await page.request.post(`${stand.url}/api/console/settings/apply`, {
        data: {
          section: 'data.source',
          value: { datasetId: 'lab-a-assays' },
          baseGeneration: node.generation,
          reason: 'bind the laboratory’s set',
        },
      });

      expect(response.status()).toBe(422);
      const refused = (await response.json()) as { status: string; field: string; reason: string };
      expect(refused).toMatchObject({ status: 'uncheckable', field: 'datasetId' });
      expect(refused.reason).toContain('declares no Cohort::Dataset');
      expect((await onTheNode()).settings.dataSource.datasetId).toBe('clinic-records');
    });

    it('binds the dataset the signed set does declare, and the node says so', async () => {
      const before = (await onTheNode()).generation;
      // Nothing is bound first, so that binding it back is a real change: an apply
      // that changed nothing would still be a generation, a signature and a receipt.
      await page.getByRole('button', { name: operator.sources.unbind }).click();
      await reasonFor('data.source', 'the study is between cohorts');
      await page.getByRole('button', { name: operator.sources.bind }).click();

      await page.getByText(operator.settings.doneTitle, { exact: true }).waitFor({ timeout: 60_000 });
      const node = await onTheNode();
      expect(node.generation).toBe(before + 1);
      expect(node.settings.dataSource.datasetId).toBeNull();
      expect(node.history[0]?.section).toBe('data.source');
    });

    it('shows a viewer what is bound and tells them whose the list is', async () => {
      await signInAs('viewer', '/console/sources');
      await page.getByRole('heading', { name: operator.sources.title, level: 1 }).waitFor({ timeout: 30_000 });

      // The list is an operator's read; what is bound is on the settings document.
      await page.getByText(fill(operator.sources.listRole, { role: 'viewer' }), { exact: true }).waitFor({
        timeout: 15_000,
      });
      await page.getByText(operator.sources.boundNone, { exact: true }).waitFor();
      await expect(page.getByRole('button', { name: operator.sources.choose }).count()).resolves.toBe(0);
    });
  });

  describe('an officer applies the organization, and rotates the key', () => {
    it('is the name, the officers, the approvals row and the export schedule', async () => {
      await signInAs('officer', '/console/settings');
      await page.getByRole('heading', { name: operator.organization.title, level: 1 }).waitFor({ timeout: 30_000 });

      await expect(page.getByLabel(operator.organization.name).inputValue()).resolves.toBe('Clinic');
      // Four-eyes is off, said rather than left off the screen (ADR-010 Q20).
      await page.getByText(operator.organization.approvalsOff, { exact: true }).waitFor({ timeout: 15_000 });
      await page.getByText(operator.organization.approvalsNote, { exact: true }).waitFor();
      /* The officers list, empty — which is what the signed settings of a pack
         written before anybody signed in actually carry, and what the screen has
         to say rather than filling in the people who happen to have applied
         something. `officers` is reported here and written nowhere on this
         surface (ADR-010 §5.4). */
      expect((await onTheNode()).settings.organizationSettings.officers).toEqual([]);
      await page.getByText(operator.organization.officersEmpty, { exact: true }).waitFor({ timeout: 15_000 });
    });

    it('applies the name and the export schedule as one section, because they are one', async () => {
      const before = (await onTheNode()).generation;
      await page.getByLabel(operator.organization.name).fill('Clinic of the North');
      await page.getByLabel(operator.organization.schedule).selectOption('daily');
      await reasonFor('organization', 'the trust was renamed and asked for a daily export');
      await page.getByRole('button', { name: operator.organization.saveName }).click();

      await page.getByText(operator.settings.doneTitle, { exact: true }).waitFor({ timeout: 60_000 });
      const node = await onTheNode();
      expect(node.generation).toBe(before + 1);
      expect(node.settings.organizationSettings.displayName).toBe('Clinic of the North');
      expect(node.settings.organizationSettings.export.schedule).toBe('daily');
      // The officers travelled back exactly as they were served: this console
      // reports that list and never writes it.
      expect(node.settings.organizationSettings.officers).toEqual([]);
    });

    it('rotates the signing key: both signatures, a generation of its own', async () => {
      const before = await ledgerOnTheNode();
      await page.getByRole('button', { name: operator.organization.rotate }).click();
      await page.getByText(operator.organization.rotateTitle, { exact: true }).waitFor({ timeout: 15_000 });
      await page.getByLabel(operator.settings.reason, { exact: true }).last().fill('the quarterly rotation');
      await page.getByRole('button', { name: operator.organization.rotateConfirm, exact: true }).click();

      await page.getByText(operator.organization.rotateDone, { exact: true }).waitFor({ timeout: 60_000 });
      const after = await ledgerOnTheNode();
      expect(after.signingKid).not.toBe(before.signingKid);
      expect(after.retiredSigningKids).toContain(before.signingKid);
      expect(after.generation).toBe(before.generation + 1);
      // The succession is in the chain, with the retiring key named on the record.
      const rotation = after.records.find((signed) => signed.record.name === 'key.rotated');
      expect(rotation?.record.previousKid).toBe(before.signingKid);
      expect(rotation?.signature).toBeTruthy();
      expect(rotation?.previousSignature).toBeTruthy();
    });

    it('refuses an operator the same section, with the role the node named', async () => {
      await signInAs('operator', '/console/settings');
      const node = await onTheNode();
      const response = await page.request.post(`${stand.url}/api/console/settings/apply`, {
        data: {
          section: 'organization',
          value: { ...node.settings.organizationSettings, displayName: 'Not mine to rename' },
          baseGeneration: node.generation,
          reason: 'not mine to make',
        },
      });

      // The node is the enforcement point and the relay carries its verdict with
      // the role in it: a 403 the dashboard answered on its own would be a second
      // enforcement point that can drift from the first.
      expect(response.status()).toBe(403);
      await expect(response.json()).resolves.toMatchObject({
        status: 'forbidden',
        reason: 'role',
        requiredRole: 'officer',
      });
      expect((await onTheNode()).settings.organizationSettings.displayName).toBe('Clinic of the North');
    });

    it('draws no control on this screen for a role that may change nothing on it', async () => {
      await page.getByRole('heading', { name: operator.organization.title, level: 1 }).waitFor({ timeout: 30_000 });
      await expect(page.getByRole('button', { name: operator.organization.saveName }).count()).resolves.toBe(0);
      await expect(page.getByRole('button', { name: operator.organization.rotate }).count()).resolves.toBe(0);
      await page.getByText(fill(operator.organization.rotateRole, { role: 'operator' }), { exact: true }).waitFor({
        timeout: 15_000,
      });
      // And the key is still read: every role reads every screen behind this door.
      await expect(page.getByText(operator.organization.key, { exact: true }).isVisible()).resolves.toBe(true);
    });
  });

  describe('behind the login, like every other screen of the console', () => {
    for (const path of ['/console/agent', '/console/sources', '/console/settings']) {
      it(`sends a signed-out browser from ${path} to the sign-in page`, async () => {
        await page.goto(`${stand.url}/auth/logout`, { waitUntil: 'domcontentloaded' });
        await context.clearCookies();
        await page.goto(`${stand.url}${path}`, { waitUntil: 'domcontentloaded' });

        await expect.poll(() => new URL(page.url()).pathname, { timeout: 30_000 }).toBe('/sign-in');
      });
    }
  });

  /**
   * Whole at both frames, like every other screen (SUP-1337, SUP-1354).
   *
   * Measured on a real node with a real document on it, in light and in dark, at
   * the frame the film is cut from and the one most people open it on. The three
   * screens are each a column of panels inside the console's nav, so the pane
   * allowed to be longer than the frame is `main` and nothing else.
   */
  for (const frame of FRAMES) {
    for (const theme of ['light', 'dark'] as const) {
      it(`shows the three settings screens whole at ${frame.width}, ${theme}`, async () => {
        const measured = await browser.newContext({
          viewport: { width: frame.width, height: frame.height },
          colorScheme: theme,
        });
        const sheet = await measured.newPage();
        try {
          idp.signInAs({ roles: ['officer'], name: 'officer of the Clinic', preferredUsername: 'officer' });
          await sheet.goto(`${stand.url}/console/agent`, { waitUntil: 'domcontentloaded' });
          await sheet.getByRole('link', { name: fill(operator.signIn.action, { provider: PROVIDER }) }).click();
          await sheet.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });

          await sheet
            .getByRole('heading', { name: operator.sessions.agentTitle, level: 1 })
            .waitFor({ timeout: 60_000 });
          await expectWhole(sheet, results, `agent-${frame.width}-${theme}`, ['main']);

          await sheet.goto(`${stand.url}/console/sources`, { waitUntil: 'domcontentloaded' });
          await sheet.getByRole('heading', { name: operator.sources.title, level: 1 }).waitFor({ timeout: 60_000 });
          await expectWhole(sheet, results, `sources-${frame.width}-${theme}`, ['main']);

          await sheet.goto(`${stand.url}/console/settings`, { waitUntil: 'domcontentloaded' });
          await sheet
            .getByRole('heading', { name: operator.organization.title, level: 1 })
            .waitFor({ timeout: 60_000 });
          await expectWhole(sheet, results, `organization-${frame.width}-${theme}`, ['main']);
        } finally {
          await measured.close();
        }
      }, 300_000);
    }
  }
});
