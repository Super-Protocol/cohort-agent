import { mkdtempSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type FakeIdentityProvider, startIdentityProvider } from '@cohort-agent/node/testing';
import type { ConsoleExport, ConsoleSettings, Ledger } from '@cohort-agent/schemas';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { operator } from '../src/copy/operator';
import { fill, formatBytes } from '../src/lib/product/compose';
import { type Stand, startStand } from './stand';

/**
 * The archive, out of one deployment and into another, driven in a real browser
 * (ADR-010 §3.7, SUP-1429).
 *
 * Two whole stands of the same pack — the production dashboard server, the
 * Clinic's own node with a state volume, and a provider that runs the
 * authorization code flow — because that is the claim this screen makes and the
 * only way to check it: **an organization that has applied something can carry it
 * to another deployment from the product**. One stand applies a change and an
 * officer downloads the archive; the other is a deployment that has applied
 * nothing, where an officer chooses that file and presses Import, and the
 * generation, the name and the adopted keys come back.
 *
 * It is the only test in this repository that covers the whole path. The node's
 * own suite (`apps/node/src/__tests__/console-export-import.e2e.spec.ts`) proves
 * that the archive verifies and imports; the unit suite
 * (`src/server/console-archive.spec.ts`) proves that the relay keeps the node's
 * bytes and its refusals whole. What neither can show is that the two controls on
 * the Settings screen reach them — which is exactly what 0.2.1 did not draw.
 */
describe('the archive, from one deployment of the Clinic to another', () => {
  let idp: FakeIdentityProvider;
  let source: Stand;
  let target: Stand;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let downloads: string;
  let archiveFile: string;

  const CLIENT_SECRET = 'the-dashboards-own-secret';
  const PROVIDER = 'Clinic identity';
  const NAME = 'Clinic of the North';

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: PROVIDER, clientSecret: CLIENT_SECRET });
    source = await standOf();
    browser = await chromium.launch();
    context = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      colorScheme: 'light',
      acceptDownloads: true,
    });
    page = await context.newPage();
    downloads = mkdtempSync(join(tmpdir(), 'cohort-console-archive-'));
  }, 300_000);

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await target?.close();
    await source?.close();
    await idp?.close();
  }, 240_000);

  /**
   * A deployment of the Clinic: its own node, its own state volume, its own
   * signing key, and the committed officer-signed pack both of them anchor on.
   *
   * The pack is what makes the import possible at all — generation 0 of the
   * archive has to verify against the officer key of the pack the importing node
   * runs with — and it is what makes the test honest: the two stands share
   * nothing else. Different ports, different keys, different empty claims.
   */
  const standOf = async (): Promise<Stand> =>
    await startStand({
      organizations: ['clinic'],
      viewer: 'clinic',
      subscribeTo: [],
      cohort: {
        identityProviders: { clinic: idp.pack },
        oidcClientSecrets: { clinic: CLIENT_SECRET },
      },
      oidc: { clientSecret: CLIENT_SECRET },
    });

  const signInAs = async (
    stand: Stand,
    role: 'officer' | 'operator' | 'viewer',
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
    await page.goto(`${stand.url}/console/settings`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: fill(operator.signIn.action, { provider: PROVIDER }) }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
    await page.getByRole('heading', { name: operator.organization.title, level: 1 }).waitFor({ timeout: 60_000 });
  };

  /** What a node is running under, straight from the node. */
  const onTheNode = async (stand: Stand): Promise<ConsoleSettings> => {
    const token = await idp.token({ roles: ['viewer'] });
    const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/settings`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });
    return (await response.json()) as ConsoleSettings;
  };

  /** The chain, straight from the node. */
  const ledgerOnTheNode = async (stand: Stand): Promise<Ledger> => {
    const token = await idp.token({ roles: ['viewer'] });
    const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/ledger`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });
    return (await response.json()) as Ledger;
  };

  /** Save whatever the link downloads, and hand back the path it landed at. */
  const downloadOf = async (name: string, file: string): Promise<string> => {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 60_000 }),
      page.getByRole('link', { name, exact: true }).click(),
    ]);
    const path = join(downloads, file);
    await download.saveAs(path);
    return path;
  };

  it('applies a change on the source deployment, so there is a history to carry', async () => {
    await signInAs(source, 'officer');

    await page.getByLabel(operator.organization.name).fill(NAME);
    await page.locator('#reason-organization').fill('renamed before the version move');
    await page.getByRole('button', { name: operator.organization.saveName }).click();

    await page.getByText(operator.settings.doneTitle, { exact: true }).waitFor({ timeout: 60_000 });
    const applied = await onTheNode(source);
    expect(applied.settings.organizationSettings.displayName).toBe(NAME);
    expect(applied.generation).toBeGreaterThan(0);
  }, 180_000);

  /**
   * The published archive, downloaded by the officer from the Settings screen.
   *
   * Paired with a read of the node, because the file on disk is the whole point:
   * a console that drew a convincing download over bytes that were not the node's
   * archive would be the one failure on this surface nobody could catch by
   * looking.
   */
  it('hands the officer the archive the node produced, as a file', async () => {
    archiveFile = await downloadOf(operator.organization.exportArchiveAction, 'archive.json');

    const archive = JSON.parse(await readFile(archiveFile, 'utf8')) as ConsoleExport;
    const applied = await onTheNode(source);
    expect(archive.version).toBe('1');
    expect(archive.organization).toBe('clinic');
    expect(archive.source.generation).toBe(applied.generation);
    // The published half: no private store, and the archive says so itself.
    expect(archive.includesPrivate).toBe(false);
    expect(archive.private).toBeUndefined();
    // Both chains whole, generation 0 first.
    expect(archive.generations[0]?.generation).toBe(0);
    expect(archive.generations.at(-1)?.generation).toBe(applied.generation);
  }, 180_000);

  /**
   * The second download, which is the same archive plus a file of bearer
   * credentials — and is the one control on this card behind the step-up.
   */
  it('hands the officer the private store too, on the second control', async () => {
    const file = await downloadOf(operator.organization.exportPrivateAction, 'archive-private.json');

    const archive = JSON.parse(await readFile(file, 'utf8')) as ConsoleExport;
    expect(archive.includesPrivate).toBe(true);
    expect(archive.private).toBeDefined();
    // The tokens that authorized the rename, which the published half does not carry.
    expect(archive.private?.tokens.length).toBeGreaterThan(0);
  }, 180_000);

  /**
   * ADR-010 §3.7a: an export authorizes nothing, so the archive itself carries no
   * step-up; the private store does, and the screen says why **before** the
   * provider round-trip rather than after it.
   */
  it('gates the private store behind the ten minutes and leaves the archive alone', async () => {
    await signInAs(source, 'officer', 34);

    await page.getByText(operator.organization.exportPrivateStepUp, { exact: true }).waitFor({ timeout: 30_000 });
    await expect(
      page.getByRole('link', { name: operator.organization.exportPrivateAction, exact: true }).count(),
    ).resolves.toBe(0);
    // And the published archive is still a link, because the node would serve it.
    await expect(
      page.getByRole('link', { name: operator.organization.exportArchiveAction, exact: true }).count(),
    ).resolves.toBe(1);
    // The import is gated by the same ten minutes, and says so in its own words.
    await page.getByText(operator.organization.importStepUp, { exact: true }).waitFor({ timeout: 30_000 });
    await expect(page.locator('#archive-file').count()).resolves.toBe(0);
  }, 180_000);

  for (const role of ['operator', 'viewer'] as const) {
    it(`tells ${role === 'operator' ? 'an operator' : 'a viewer'} whose the archive is, in a sentence`, async () => {
      await signInAs(source, role);

      await expect(
        page.getByRole('link', { name: operator.organization.exportArchiveAction, exact: true }).count(),
      ).resolves.toBe(0);
      await expect(page.locator('#archive-file').count()).resolves.toBe(0);
      await page.getByText(fill(operator.organization.exportRole, { role }), { exact: true }).waitFor({
        timeout: 30_000,
      });
      await page.getByText(fill(operator.organization.importRole, { role }), { exact: true }).waitFor({
        timeout: 30_000,
      });
    }, 180_000);
  }

  /**
   * The acceptance, and what the whole issue is for.
   *
   * A second deployment of the same pack, which has applied nothing and is on
   * generation 0 — exactly where a node lands after a listing version move or a
   * boot of the confidential VM. An officer chooses the file the first deployment
   * produced and presses Import, and the screen reads back the generation, the
   * source and the receipt. The assertions are paired with the node's own answer,
   * because *Applied and signed* over a node that applied nothing is the failure
   * nobody could catch by looking.
   */
  it('brings the applied history back on a deployment that had none', async () => {
    target = await standOf();

    // A fresh claim: nothing has been applied here, which is the state a version
    // move leaves behind.
    expect((await onTheNode(target)).generation).toBe(0);
    expect((await onTheNode(target)).settings.organizationSettings.displayName).not.toBe(NAME);

    await signInAs(target, 'officer');
    await page.locator('#archive-file').setInputFiles(archiveFile);
    /* The name and the size, both from the file the other deployment produced: the
       size is what an officer whose archive is refused for being one has to quote
       to the operator who can raise the cap (SUP-1446). */
    const chosen = { name: 'archive.json', size: formatBytes((await stat(archiveFile)).size) };
    await page.getByText(fill(operator.organization.importChosen, chosen), { exact: true }).waitFor({
      timeout: 15_000,
    });
    await page.getByRole('button', { name: operator.organization.importAction }).click();

    await page.getByText(operator.organization.importDoneTitle, { exact: true }).waitFor({ timeout: 120_000 });

    const imported = await onTheNode(target);
    expect(imported.generation).toBeGreaterThan(0);
    // The name the other deployment's officer applied, in force here.
    expect(imported.settings.organizationSettings.displayName).toBe(NAME);
    // And the screen is reading the node's own generation back, not its own hope.
    await page
      .getByText(fill(operator.settings.generation, { generation: imported.generation }), { exact: true })
      .waitFor({ timeout: 30_000 });
    // The receipt the `set.imported` record is findable by.
    await page.getByText(/This change is receipt /).waitFor({ timeout: 15_000 });
    // The keys that archive was signed under, adopted as retired ones of this node.
    await page.getByText(operator.organization.retired, { exact: true }).waitFor({ timeout: 30_000 });

    /* And the `set.imported` record is on this organization's own chain, naming
       the deployment the state came back from. The screen's receipt id is a span
       in a ledger that is emptied at the next start; the record is the half that
       outlives it (ADR-010 §3.7). */
    const chain = await ledgerOnTheNode(target);
    const record = chain.records.find((signed) => signed.record.generation === imported.generation);
    expect(record?.record.importedFrom).toMatchObject({ organization: 'clinic' });
    expect(record?.record.importedFrom?.generation).toBeGreaterThan(0);
    // The archive's own signing key, adopted here as one this node has retired.
    expect(chain.retiredSigningKids.length).toBeGreaterThan(0);
  }, 420_000);

  /**
   * A file this console could not read, which is **not** the node's refusal.
   *
   * The uncheckable panel ends on *"this is the node's own answer"*, so a local
   * parse failure said through it would attribute a sentence to a node that was
   * never asked.
   */
  it('refuses a file that is not an archive in its own words, and sends nothing', async () => {
    const notAnArchive = join(downloads, 'not-an-archive.json');
    await writeFile(notAnArchive, 'PK\u0003\u0004 this is a zip, not a document', 'utf8');

    await page.locator('#archive-file').setInputFiles(notAnArchive);
    await page.getByRole('button', { name: operator.organization.importAction }).click();

    await page.getByText(operator.organization.importUnreadableTitle, { exact: true }).waitFor({ timeout: 30_000 });
    await expect(page.getByText(operator.settings.uncheckableTitle, { exact: true }).count()).resolves.toBe(0);
  }, 180_000);

  /**
   * The refusal that is not the node's at all (SUP-1446).
   *
   * Laboratory A's archive crossed the ingress's own `client_max_body_size` after
   * six applied generations, and nginx refused it in front of the node with an
   * HTML page this surface has no schema for. The screen's answer was nothing: no
   * receipt, no generation, no panel — on the one control whose whole purpose is
   * recovery.
   *
   * The 413 is fulfilled by the browser rather than produced by a real ingress,
   * because an ingress is not part of this stand and the bound itself is asserted
   * where it lives — `listing/tests/run.sh` holds the chart to a body ceiling that
   * is the node's own. What is under test here is the half that stays true
   * whatever the ceiling is: when the answer to an import is not the node's, this
   * screen says so, and it does not say that the archive may have landed.
   */
  it('says so when the answer to an import is not the node’s', async () => {
    const nginx413 =
      '<html>\r\n<head><title>413 Request Entity Too Large</title></head>\r\n<body>\r\n' +
      '<center><h1>413 Request Entity Too Large</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n';

    await page.route('**/api/console/import', async (route) => {
      await route.fulfill({ status: 413, contentType: 'text/html', body: nginx413 });
    });
    try {
      await page.locator('#archive-file').setInputFiles(archiveFile);
      await page.getByRole('button', { name: operator.organization.importAction }).click();

      await page.getByText(operator.settings.tooLargeTitle, { exact: true }).waitFor({ timeout: 60_000 });
      /* Not the panel that says the node may have signed it: nothing was parsed,
         nothing was applied, and the generation in force never moved. */
      await expect(page.getByText(operator.settings.failedTitle, { exact: true }).count()).resolves.toBe(0);
      await expect(
        page.getByRole('button', { name: operator.settings.staleAction, exact: true }).count(),
      ).resolves.toBe(0);
      // And the size of the file that was refused, which is the number to quote.
      await page
        .getByText(
          fill(operator.organization.importChosen, {
            name: 'archive.json',
            size: formatBytes((await stat(archiveFile)).size),
          }),
          { exact: true },
        )
        .waitFor({ timeout: 15_000 });
    } finally {
      await page.unroute('**/api/console/import');
    }
  }, 180_000);
});
