import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CLINIC_PROPOSAL } from '@cohort-agent/node/testing';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { copy } from '../src/copy/dashboard';
import { type Stand, startStand } from './stand';

/**
 * The three outcomes, on the screen that gets filmed (SUP-1249 acceptance).
 *
 * Five real nodes, the production dashboard server, a real Chromium, and a video
 * of the whole thing. What it asserts is not that the components render — the
 * stories do that, in both themes, with axe — but that **the screen follows the
 * nodes**: it is empty until something has been verified, it shows two
 * organizations once they have verified each other, and it shows three
 * laboratories with three different outcomes once the Clinic has put the same
 * proposal to each of them.
 *
 * Nothing in this file puts a value on the screen. Every digest, policy hash,
 * reason and outcome it asserts was produced by a node, over a pinned channel,
 * out of the committed officer-signed packs and policy sets.
 *
 * This is the template for the stage-4 recording (SUP-1252): the sequence below
 * is the storyboard's, and the video it writes is the one the Videographer's
 * recording replaces with the deployed clouds. The one difference to carry
 * forward is the receipt transport — the cohort here records spans in memory
 * instead of signing them to a bundle, so the span ids on screen are this
 * harness's rather than a bundle's.
 *
 * It drives Playwright through its library API from vitest rather than through
 * the Playwright runner, because the nodes, the dashboard and the browser then
 * live in one process: the test can make the Clinic contact a laboratory and
 * watch the board move, with no second control channel to keep in step.
 */
const results = resolve(dirname(fileURLToPath(import.meta.url)), '../test-results');
const videoDirectory = join(results, 'video');

/**
 * How long each scene stays on screen.
 *
 * The assertions pass in milliseconds — five nodes in one process are fast — and a
 * video that cut between scenes that quickly would be unreadable and useless as
 * the template for the stage-4 recording. Nothing is waited *for* here; the board
 * has already arrived at the scene when this runs.
 */
const DWELL_MS = 2_500;

describe('the three outcomes on a live board', () => {
  let stand: Stand;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    // A fresh directory each run: the video of a run that failed is not evidence
    // for the next one, and the file this test publishes has a fixed name. Only
    // this spec's own files, though — `rmSync(results)` took the product
    // surface's frames and video with it whenever the whole suite ran (SUP-1312).
    rmSync(videoDirectory, { recursive: true, force: true });
    mkdirSync(videoDirectory, { recursive: true });
    for (const frame of ['scene-0-waiting', 'scene-1-organizations', 'scene-3-three-outcomes', 'scene-x-unreachable']) {
      rmSync(join(results, `${frame}.png`), { force: true });
    }
    stand = await startStand({
      organizations: ['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'],
      viewer: 'clinic',
      subscribeTo: ['pharma'],
      // Scene 1 reads left to right: the sponsor, the channel, the clinic.
      order: ['pharma.conf-apps.superprotocol.dev', 'clinic.conf-apps.superprotocol.dev'],
    });

    browser = await chromium.launch();
    context = await browser.newContext({
      // The frame the storyboard is cut from.
      viewport: { width: 1920, height: 1080 },
      recordVideo: { dir: videoDirectory, size: { width: 1920, height: 1080 } },
      // The light theme is what gets filmed (`docs/visual-language.md`).
      colorScheme: 'light',
    });
    page = await context.newPage();
  }, 180_000);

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
      renameSync(join(videoDirectory, latest.file), join(videoDirectory, 'three-outcomes.webm'));
      process.stdout.write(`\nrecording: ${join(videoDirectory, 'three-outcomes.webm')}\n`);
    }
  }, 120_000);

  it('shows no organization card before anything has been verified', async () => {
    /* `/audit` since SUP-1312: the board this suite is about is the audit panel,
       and `/` is the product surface now. Same node, same stream. */
    await page.goto(`${stand.url}/audit`, { waitUntil: 'domcontentloaded' });

    // The session exists — the node wrote `policy.loaded` at start-up — so the
    // header is on screen with the node's own clock.
    await page.getByText(copy.header.sessionLabel, { exact: true }).waitFor({ timeout: 30_000 });

    // And nothing else is: no node has verified another, so no card can state
    // that an organization's evidence is fresh or its signer hardware-bound.
    // `exact` throughout: Playwright matches a bare string as a case-insensitive
    // substring, and the header's "Pinned deployment digests" would otherwise
    // answer for a card's "Deployment digest".
    await expect(page.getByText(copy.node.digestLabel, { exact: true }).count()).resolves.toBe(0);
    await expect(page.getByText(copy.header.syntheticBadge, { exact: true }).count()).resolves.toBeGreaterThan(0);
    // Nor a channel between the cards that are not there.
    await expect(page.getByText(copy.node.channelEstablished, { exact: true }).count()).resolves.toBe(0);

    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'scene-0-waiting.png') });
  }, 60_000);

  it('shows two organizations once they have verified each other', async () => {
    // Pharma puts its proposal to the Clinic. That is a real handshake: Pharma
    // verifies the Clinic's evidence outbound, the Clinic's gate verifies
    // Pharma's inbound, and both write receipts for it.
    const decision = await stand.cohort.peer('pharma').handshake.initiate({
      peerOrganization: 'clinic',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    expect(decision.outcome).toBe('ADMITTED');

    const cards = page.locator('article').filter({ has: page.getByText(copy.node.digestLabel, { exact: true }) });
    await expect.poll(() => cards.count(), { timeout: 30_000 }).toBe(2);

    // Left to right, in the order the board was told to show them.
    await cards.nth(0).getByText('Pharma', { exact: true }).first().waitFor();
    await cards.nth(1).getByText('Clinic', { exact: true }).first().waitFor();

    // The claims on the cards are verifications, and they are on screen as such.
    await expect(page.getByText(copy.node.evidenceFresh, { exact: true }).count()).resolves.toBe(2);
    await expect(page.getByText(copy.node.signerHardwareBound, { exact: true }).count()).resolves.toBe(2);
    await expect(page.getByText(copy.node.channelEstablished, { exact: true }).count()).resolves.toBeGreaterThanOrEqual(
      1,
    );

    // The boundary the Clinic's officer signed, as the officer wrote it: the
    // `@summary` annotation of `clinic-no-raw-records`, under the meaning hash.
    await page.getByText('Never release a raw record.').first().waitFor();
    await page.getByText(copy.node.approvedBy).first().waitFor();

    // After the dwell, not before: the step rows and the cards reveal on a
    // stagger, and a screenshot taken on the first frame catches them half drawn.
    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'scene-1-organizations.png') });
  }, 120_000);

  it('shows three laboratories with three outcomes, each decided where it is decided', async () => {
    const propose = (peerOrganization: string) =>
      stand.cohort.peer('clinic').handshake.initiate({
        peerOrganization,
        datasetId: 'clinic-records',
        proposal: { ...CLINIC_PROPOSAL },
      });

    expect((await propose('lab-a')).outcome).toBe('ADMITTED');
    expect((await propose('lab-b')).outcome).toBe('DECLINED');
    expect((await propose('lab-c')).outcome).toBe('BLOCKED');

    // The board moved to the laboratories on its own: the act is derived from the
    // session, and the session now has handshakes in it.
    await page.getByText(copy.handshake.subtitle).waitFor({ timeout: 30_000 });

    const panel = page.locator('section', { hasText: copy.handshake.subtitle });
    await expect.poll(() => panel.locator('article').count(), { timeout: 30_000 }).toBe(3);

    for (const outcome of [copy.outcome.admitted.label, copy.outcome.declined.label, copy.outcome.blocked.label]) {
      await expect.poll(() => panel.getByText(outcome, { exact: true }).count(), { timeout: 30_000 }).toBe(1);
    }

    // DECLINED carries the engine's own line, which is Cedar's and not ours, and
    // the policy the Clinic's own boundary refused the counter-proposal by.
    await panel.getByText('Forbidden by within-passport-ceiling.').first().waitFor();
    await panel.getByText('within-passport-ceiling', { exact: true }).first().waitFor();
    // The offer itself: Lab B asked for 50 where the passport ceiling is 20.
    await panel.getByText(copy.outcome.declined.counterLabel).first().waitFor();

    // BLOCKED carries the two digests and the claim ADR-008 allows, and no diff:
    // the changed line is a build fact and a node cannot diff two images.
    await panel.getByText(copy.outcome.blocked.payloadLabel).first().waitFor();
    await panel.getByText(copy.outcome.blocked.diffUnavailable).first().waitFor();

    // Four steps per laboratory, three cards: twelve rows, whatever they say.
    await expect.poll(() => panel.getByText(copy.handshake.steps.boundary).count()).toBe(3);

    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'scene-3-three-outcomes.png') });
  }, 180_000);

  it('falls back to "node unreachable" rather than keeping the last board', async () => {
    // The one failure a screen making verifiable claims must not have. The nodes
    // go away; the board must go with them.
    await stand.cohort.stop();

    await page.getByText(copy.common.unreachable).waitFor({ timeout: 30_000 });
    await expect(page.getByText(copy.handshake.subtitle).count()).resolves.toBe(0);

    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'scene-x-unreachable.png') });
  }, 60_000);
});
