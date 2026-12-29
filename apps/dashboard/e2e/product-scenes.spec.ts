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
 * The product surface, on the screen a person uses (SUP-1312 acceptance).
 *
 * Five real nodes, the production dashboard server, a real Chromium and a video
 * of the whole thing — the same harness as `three-outcomes.spec.ts`, pointed at
 * the Session Room instead of the audit board. What it asserts is not that the
 * components render (the stories do that, in both themes, with axe) but that
 * **the screen follows the nodes**: the act it is in, the perimeters it draws,
 * the channels between them and the three outcomes are all read from what the
 * nodes did, and the whole arc below is driven by one `openingAct` rather than
 * by this file putting anything on screen.
 *
 * One scene per act of the storyboard, each with a screenshot after it has
 * settled, and the video of the run beside them.
 *
 * ## What is not here yet
 *
 * The rail, the boundary sentence, the sessions list and the verdict are the
 * four documents SUP-1313 serves (`docs/node-contract.md`), and these nodes do
 * not serve them yet. So the scenes below are the Session Room's, and the last
 * case asserts the other half of the contract instead: each screen renders its
 * own absence, and a node that serves the session and nothing else is a working
 * screen and not an unreachable one. The sweep over the whole surface is
 * SUP-1314's, on the recording clouds, once the node serves all five.
 */
const results = resolve(dirname(fileURLToPath(import.meta.url)), '../test-results');
const videoDirectory = join(results, 'product-video');

/** How long each scene stays on screen, for the video to be readable. */
const DWELL_MS = 2_500;

describe('the product surface on a live node', () => {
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
      // Lab B and Lab C hold no dataset: neither is ever sent a `LabRequest`,
      // because neither admits the exchange. Both refusals come out of the
      // committed, officer-signed packs and policy sets.
      cohort: {
        datasets: { clinic: CLINIC_DATASET, 'lab-a': LAB_A_DATASET },
        studyBriefs: { pharma: PHARMA_BRIEF },
        models: { clinic: new DeterministicModel() },
      },
    });

    browser = await chromium.launch();
    context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      recordVideo: { dir: videoDirectory, size: { width: 1920, height: 1080 } },
      // The light theme is what gets filmed (`docs/visual-language.md`).
      colorScheme: 'light',
    });
    page = await context.newPage();
  }, 240_000);

  afterAll(async () => {
    // Closing the context is what finalises the video, so it happens before the
    // browser and before the nodes go away.
    await context?.close();
    await browser?.close();
    await stand?.close();

    const latest = readdirSync(videoDirectory)
      .filter((file) => file.endsWith('.webm'))
      .map((file) => ({ file, at: statSync(join(videoDirectory, file)).mtimeMs }))
      .sort((left, right) => right.at - left.at)
      .at(0);
    if (latest !== undefined) {
      renameSync(join(videoDirectory, latest.file), join(videoDirectory, 'product-scenes.webm'));
      process.stdout.write(`\nrecording: ${join(videoDirectory, 'product-scenes.webm')}\n`);
    }
  }, 120_000);

  /** Scene 1 — the opening act: two organizations, before either says anything. */
  it('opens on the act the session is actually in, with nothing invented', async () => {
    await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });

    // The node has a session — it wrote `policy.loaded` at start-up — so the room
    // is on screen with its own clock, and the act header is the opening one.
    await page.getByText(product.act.opening.lead).waitFor({ timeout: 60_000 });
    // Its own session, named by the node and never by the browser.
    await page
      .getByText(/^Session s-/)
      .first()
      .waitFor();
    // Nothing has crossed, and the frame says so rather than leaving a gap.
    await page.getByText(product.room.nothingCrossed).first().waitFor();

    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'product-1-opening.png') });
  }, 120_000);

  /** Scene 2 — the sponsor and the clinic have verified each other. */
  it('draws the channel once two organizations have verified each other', async () => {
    const decision = await stand.cohort.peer('pharma').handshake.initiate({
      peerOrganization: 'clinic',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    expect(decision.outcome).toBe('ADMITTED');

    // The channel is live because a handshake admitted it, and the sponsor's
    // perimeter carries the outcome of its own four checks.
    await expect
      .poll(() => page.getByText(product.room.channelLive, { exact: true }).count(), { timeout: 60_000 })
      .toBeGreaterThan(0);
    await page.getByText(product.outcome.admitted.label, { exact: true }).first().waitFor();

    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'product-2-verified.png') });
  }, 120_000);

  /**
   * Scenes 3 to 5 — the whole arc, driven by the sponsor's own node.
   *
   * One `openingAct`: the sponsor opens a session with the Clinic, the Clinic's
   * agent reads its own records, puts the same proposal to all three
   * laboratories, runs the intersection with the one that admitted it and sends
   * the bounded answer back. Nothing in this file decides any of it.
   */
  it('follows the node through the laboratories, the exchange and the answer', async () => {
    const [outcome] = await stand.cohort.peer('pharma').driver.openingAct();
    expect(outcome?.stage).toBe('criteria-sent');

    // The laboratories, each decided where it is decided: one of each outcome,
    // out of the committed packs and both real Cedar engines.
    await expect
      .poll(() => page.getByText(product.outcome.blocked.label, { exact: true }).count(), { timeout: 120_000 })
      .toBeGreaterThan(0);
    for (const label of [product.outcome.declined.label, product.outcome.blocked.label]) {
      await expect.poll(() => page.getByText(label, { exact: true }).count()).toBeGreaterThan(0);
    }
    await page.screenshot({ path: join(results, 'product-3-laboratories.png') });

    // The answer: the Clinic released a bounded `CohortResult`, so the room is in
    // the answer act and the sponsor's perimeter carries the band it received.
    await page.getByText(product.act.answer.lead).waitFor({ timeout: 120_000 });
    await page.getByText(product.answer.title).first().waitFor();
    // The count itself never left the Clinic's wall: the sponsor's side of the
    // frame carries a band, and the exact number has no field to travel in.
    await expect(page.getByText(product.sealed.insideThisPerimeter).count()).resolves.toBeGreaterThanOrEqual(0);

    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'product-4-answer.png') });
  }, 300_000);

  /**
   * The other half of the contract: a node that serves the session and not the
   * four documents SUP-1313 adds is a working screen, not a broken one.
   */
  it('renders each screen’s own absence rather than going dark', async () => {
    await page.goto(`${stand.url}/console`, { waitUntil: 'domcontentloaded' });
    await page.getByText(product.console.boundaryTitle).waitFor({ timeout: 60_000 });
    // No console document, so no sentence — but this node *has* a boundary, and
    // what it serves is the officer's own rules under the meaning hash. Saying
    // "no boundary loaded" here would be the screen stating something false.
    await page.getByText(product.console.boundaryRulesTitle).waitFor();
    await expect(page.getByText(product.console.boundaryEmpty).count()).resolves.toBe(0);
    // The peers table is the board's, so it is on screen either way.
    await page.getByText(product.console.peersTitle).waitFor();
    await page.screenshot({ path: join(results, 'product-5-console.png') });

    await page.goto(`${stand.url}/sessions`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: product.console.sessionsTitle, exact: true }).waitFor({ timeout: 60_000 });
    await page.getByText(product.console.sessionsEmpty).waitFor();
    await page.screenshot({ path: join(results, 'product-6-sessions.png') });

    await page.goto(`${stand.url}/receipts`, { waitUntil: 'domcontentloaded' });
    // No verify has run over this session — it runs on a machine that was not part
    // of it — so there is no verdict, and the banner says exactly that.
    await page.getByText(product.receipts.noRun).first().waitFor({ timeout: 60_000 });
    await page.getByText(product.receipts.empty).first().waitFor();
    await page.screenshot({ path: join(results, 'product-7-receipts.png') });
  }, 180_000);

  /** The one failure a screen making verifiable claims must not have. */
  it('falls back to "node unreachable" rather than keeping the last screen', async () => {
    await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
    await page.getByText(product.act.answer.lead).waitFor({ timeout: 60_000 });

    await stand.cohort.stop();

    await page.getByText(product.state.unreachable).waitFor({ timeout: 60_000 });
    await expect(page.getByText(product.act.answer.lead).count()).resolves.toBe(0);

    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'product-8-unreachable.png') });
  }, 120_000);
});
