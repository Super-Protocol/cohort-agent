import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CLINIC_DATASET,
  CLINIC_PROPOSAL,
  DeterministicModel,
  LAB_A_DATASET,
  PHARMA_BRIEF,
} from '@cohort-agent/node/testing';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { product } from '../src/copy/product';
import { type Stand, startStand } from './stand';

/**
 * The walkthrough Denis asked for on 2026-12-29: a minute and a half of the new
 * application against real nodes, for his reaction rather than for acceptance.
 *
 * It is the same stand as `product-scenes.spec.ts` — five real nodes, the
 * production dashboard server, a real Chromium — driven at a pace a person can
 * read instead of at the pace the assertions allow, and it visits every screen
 * of the surface in the order of the storyboard.
 *
 * **It is not part of CI.** `test-e2e` runs the scenes, which assert; this one
 * dwells, and ninety seconds of dwelling proves nothing a reader of the scenes
 * does not already have. Run it on demand:
 *
 * ```bash
 * COHORT_PREVIEW=1 pnpm exec vitest run --project=e2e e2e/preview-walkthrough.spec.ts
 * ```
 *
 * Nothing on screen is mocked. What the node has not got yet — the `verify`
 * verdict, which a run outside this deployment produces — is on screen as the
 * absence it is, labelled.
 */
const results = resolve(dirname(fileURLToPath(import.meta.url)), '../test-results');
const videoDirectory = join(results, 'preview-video');

/** Long enough to read the one-sentence header and the frame under it. */
const READ_MS = 7_000;

describe.skipIf(process.env.COHORT_PREVIEW === undefined)('a walkthrough of the application', () => {
  let stand: Stand;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    rmSync(videoDirectory, { recursive: true, force: true });
    mkdirSync(videoDirectory, { recursive: true });
    stand = await startStand({
      organizations: ['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'],
      viewer: 'clinic',
      subscribeTo: ['pharma'],
      order: ['pharma.conf-apps.superprotocol.dev', 'clinic.conf-apps.superprotocol.dev'],
      cohort: {
        datasets: { clinic: CLINIC_DATASET, 'lab-a': LAB_A_DATASET },
        studyBriefs: { pharma: PHARMA_BRIEF },
        models: { clinic: new DeterministicModel() },
        signedReceipts: true,
      },
    });

    browser = await chromium.launch();
    context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      recordVideo: { dir: videoDirectory, size: { width: 1920, height: 1080 } },
      colorScheme: 'light',
    });
    page = await context.newPage();
  }, 240_000);

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await stand?.close();

    const latest = readdirSync(videoDirectory)
      .filter((file) => file.endsWith('.webm'))
      .map((file) => ({ file, at: statSync(join(videoDirectory, file)).mtimeMs }))
      .sort((left, right) => right.at - left.at)
      .at(0);
    if (latest !== undefined) {
      renameSync(join(videoDirectory, latest.file), join(videoDirectory, 'cohort-agent-walkthrough.webm'));
      process.stdout.write(`\nwalkthrough: ${join(videoDirectory, 'cohort-agent-walkthrough.webm')}\n`);
    }
  }, 120_000);

  it('walks the Session Room, the receipts and the console', async () => {
    // 1 — two organizations, before either one has said anything.
    await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
    await page.getByText(product.act.opening.lead).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(READ_MS);

    // 2 — the sponsor and the clinic verify each other, and the channel opens.
    const decision = await stand.cohort.peer('pharma').handshake.initiate({
      peerOrganization: 'clinic',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    expect(decision.outcome).toBe('ADMITTED');
    await expect
      .poll(() => page.getByText(product.room.channelLive, { exact: true }).count(), { timeout: 60_000 })
      .toBeGreaterThan(0);
    await page.waitForTimeout(READ_MS);

    // 3 — the whole arc, driven by the sponsor's own node: the agent reads its
    // records, every laboratory gets the same question, the overlap is counted
    // and the range goes back.
    const [outcome] = await stand.cohort.peer('pharma').driver.openingAct();
    expect(outcome?.stage).toBe('criteria-sent');

    await expect
      .poll(() => page.getByText(product.outcome.blocked.label, { exact: true }).count(), { timeout: 120_000 })
      .toBeGreaterThan(0);
    await page.waitForTimeout(READ_MS);

    await page.getByText(product.act.answer.lead).waitFor({ timeout: 120_000 });
    await page.getByText(product.answer.title).first().waitFor();
    await page.waitForTimeout(READ_MS * 2);

    // 4 — every receipt of the session, and one of them opened.
    await page.goto(`${stand.url}/receipts`, { waitUntil: 'domcontentloaded' });
    await page.getByText(product.receipts.groups.handshake).first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(READ_MS);
    await page
      .getByRole('button', { name: /handshake\.outcome/ })
      .first()
      .click();
    await page.getByText('cohort.outcome', { exact: true }).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(READ_MS);

    // 5 — the boundary this organization signed, and who may ask it.
    await page.goto(`${stand.url}/console`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Our records may answer').waitFor({ timeout: 60_000 });
    await page.waitForTimeout(READ_MS);
    await page.getByText(product.console.peersTitle).scrollIntoViewIfNeeded();
    await page.waitForTimeout(READ_MS);

    // 6 — and the sessions it has taken part in.
    await page.goto(`${stand.url}/sessions`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: product.console.sessionsTitle, exact: true }).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(READ_MS);
  }, 600_000);
});
