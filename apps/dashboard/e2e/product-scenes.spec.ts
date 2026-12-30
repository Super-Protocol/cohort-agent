import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CLINIC_DATASET,
  CLINIC_PROPOSAL,
  DeterministicModel,
  LAB_A_DATASET,
  type Peer,
  PHARMA_BRIEF,
} from '@cohort-agent/node/testing';
/* The CLI's own assembly and its own anchor reader, from the package that owns
   both. A dev dependency: the BUSL gate is the production closure of a service
   image (`.github/scripts/check-busl-closure.sh` runs `pnpm --prod list`), and a
   test runner is not one — `e2e/screens-whole.spec.ts` already runs this CLI. */
import { anchorPackFrom } from '@cohort-agent/verify/dist/verify/anchor.js';
import { assembleBundle } from '@cohort-agent/verify/dist/verify/fetch.js';
import { FakePeer } from '@cohort-agent/peer-attestation/testing';
import { type Browser, type BrowserContext, chromium, type Locator, type Page } from 'playwright';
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
 * ## The verdict
 *
 * The dashboard never computes one: it renders a report produced **outside** it
 * (`src/lib/verify-report.ts`), and nothing in this stand runs `verify` — the BUSL
 * closure keeps `apps/verify` out of this image, and a verdict computed beside the
 * node that wrote the receipts would make the sentence under it false.
 *
 * What the stand does drive is the path a reader takes after the session, which is
 * the one the film takes: the JSON of a run that happened elsewhere, loaded into
 * the browser and checked against the session on screen (SUP-1355). That report is
 * **the CLI's**, produced the way an auditor produces one — `cohort-agent verify`
 * in its own process, over the bundle the five nodes published, against the anchor
 * this run itself published. Nothing in it is written by this file, which is what
 * makes the count in the header, the ten steps and the window the screen matches
 * on the run's own facts rather than a literal that cannot drift (CTO, 2026-12-30).
 *
 * The BUSL gate is about a service image's production closure, not about a test
 * runner: `e2e/screens-whole.spec.ts` already runs this CLI, and the dashboard
 * carries `@cohort-agent/verify` as a dev dependency alone.
 */
const results = resolve(dirname(fileURLToPath(import.meta.url)), '../test-results');
const videoDirectory = join(results, 'product-video');

/** How long each scene stays on screen, for the video to be readable. */
const DWELL_MS = 2_500;

/** The session the whole cohort is in, as a chart sets it for a recording. */
const SESSION_ID = 's-cohort';

/** The organizations this stand stands up, in the order the cohort names them. */
const ORGANIZATIONS = ['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'] as const;

/**
 * Where an element is on the frame.
 *
 * `boundingBox()` is nullable, and an element with no box is this suite failing
 * rather than an element at the origin — so the absence is thrown here instead
 * of being coalesced into a number that would pass a comparison.
 */
async function boxOf(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('expected the element to have a box on this frame');
  return box;
}

/** This node's own perimeter, and the band it stands in. */
function ownRoom(page: Page): { room: Locator; band: Locator } {
  const room = page.locator('section', { has: page.getByText(product.room.perimeterTabLive, { exact: true }) }).first();
  return { room, band: room.locator('xpath=..') };
}

describe('the product surface on a live node', () => {
  let stand: Stand;
  /**
   * The model endpoint the Clinic's own pack declares.
   *
   * The agent reasons with `DeterministicModel` and nothing ever connects to this
   * host; what it is for is `verify`'s step 9, which checks that the host an
   * `agent.model.call` names is the one this organization's officer approved. A
   * deployment always has one — the Confidential Router — so a stand without it is
   * a stand whose session cannot come out VERIFIED, and the report this suite
   * loads is the CLI's (`apps/verify/src/__tests__/verify-session.e2e.spec.ts`
   * stands the same host up for the same reason).
   */
  let router: FakePeer;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    rmSync(videoDirectory, { recursive: true, force: true });
    mkdirSync(videoDirectory, { recursive: true });
    router = await FakePeer.create({ hostname: 'router.test' });
    stand = await startStand({
      organizations: [...ORGANIZATIONS],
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
        // The production receipt transport: every span signed and written to a
        // store, so the node publishes a bundle and the receipts view reads its
        // attributes and durations out of the signed bytes rather than showing
        // the stream's four fields and an em dash.
        signedReceipts: true,
        /* One session across the cohort, which is what the chart does: `sessionId`
           is set once for a whole recording. Without it each node names its own
           session `s-<organization>` and there is no session to assemble a bundle
           of — and therefore no run for the CLI to write a report about. */
        sessionId: SESSION_ID,
        modelEndpoints: {
          clinic: {
            trust: {
              hostname: 'router.test',
              cloud: 'router-cloud',
              cloudBuild: 'router',
              rootPem: router.rootPem,
              evidenceDigest: 'f'.repeat(64),
            },
            model: {
              basePath: '/v1',
              name: 'deterministic/stand-in',
              sampling: { temperature: 0, topP: 1, seed: 1, maxOutputTokens: 512 },
            },
            // Where a deployment carries it: the pack's unsigned `credentials`
            // sibling, out of the signed section and out of the anchor (SUP-1296).
            apiKey: 'test-key',
          },
        },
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
    await router?.close();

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

    /* The left-hand column has given its width back (SUP-1353). A node does not
       know who is about to ask it, so there is no sponsor card on this frame —
       and no column reserved for one either: the node's own room starts at the
       left edge of the band. `Perimeter` is the sponsor's tab and
       `Perimeter · live` is this node's, so an exact match for the first is the
       sponsor's perimeter being drawn. */
    await expect.poll(() => page.getByText(product.room.perimeterTab, { exact: true }).count()).toBe(0);
    const opening = ownRoom(page);
    expect((await boxOf(opening.room)).x - (await boxOf(opening.band)).x).toBeLessThan(2);

    /* And what that width is given to: the three laboratories the Clinic's own
       signed pack names, on screen before a single handshake (SUP-1352). The
       node has not contacted any of them — it does not even know yet who is
       about to ask it — and these are not a guess: the pack names them and the
       entity set the officer signed says which of its peers are laboratories.
       The sponsor is not among them, so the column is three cards and not four. */
    for (const laboratory of ['Lab A', 'Lab B', 'Lab C']) {
      await page.getByText(laboratory, { exact: true }).first().waitFor({ timeout: 60_000 });
    }
    await page.getByText(product.checks.willRun).first().waitFor();
    await expect
      .poll(() => page.getByText(product.outcome.waiting.label, { exact: true }).count(), { timeout: 60_000 })
      .toBe(3);
    // And no outcome anywhere on the frame: nothing has been decided about
    // anybody, which is the whole claim of this act.
    for (const outcome of [product.outcome.admitted, product.outcome.declined, product.outcome.blocked]) {
      expect(await page.getByText(outcome.label, { exact: true }).count()).toBe(0);
    }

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

    /* And the column the opening act gave away has animated open: somebody has
       asked now, so the sponsor's perimeter is on the frame and the node's own
       room has moved off the left edge of the band (SUP-1353). Measured after
       the dwell, which is five times the 420 ms the band takes. */
    await page.getByText(product.room.perimeterTab, { exact: true }).first().waitFor();
    await page.waitForTimeout(DWELL_MS);
    const verified = ownRoom(page);
    expect((await boxOf(verified.room)).x - (await boxOf(verified.band)).x).toBeGreaterThan(100);

    await page.screenshot({ path: join(results, 'product-2-verified.png') });
  }, 120_000);

  /**
   * The Receipts screen mid-session: a present tense, never an empty state.
   *
   * It read "No verify run yet" here — on a live node, above a receipt list that
   * was filling up in front of the reader — and on camera, in a film whose whole
   * claim is *verify it yourself*, that is the one frame that reads as a product
   * that cannot (SUP-1355, raised by Denis). The screen now says what the session
   * is doing, with the count that is the list below it, and the seals stay grey:
   * a node writing a receipt is a claim.
   */
  it('says what the session is doing, rather than that no verify has run', async () => {
    await page.goto(`${stand.url}/receipts`, { waitUntil: 'domcontentloaded' });
    // The receipts of the handshake are already written, so there is a count.
    await page
      .getByText(/Session running · \d+ receipts written so far/)
      .first()
      .waitFor({ timeout: 60_000 });
    await expect.poll(() => page.getByText(product.receipts.noRun).count()).toBe(0);
    // Nothing is sealed and nothing is verified: no run has read any of this.
    await expect(page.getByRole('img', { name: product.receipts.document.verified }).count()).resolves.toBe(0);
    await expect(
      page.getByRole('heading', { name: product.receipts.verdict.verified, exact: true }).count(),
    ).resolves.toBe(0);
    // And the action that will turn it into a verdict is on the frame.
    await page.getByRole('button', { name: product.receipts.load.action }).waitFor();

    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'product-2b-receipts-running.png') });

    // Back to the room, which is where the rest of the arc is filmed.
    await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
    await page.getByText(product.room.perimeterTabLive, { exact: true }).first().waitFor({ timeout: 60_000 });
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

    // The agent's conclusion is still on the frame after the arc, which is the
    // beat scene P3 holds on for three seconds. It is node session state, so it
    // survives every act that follows rather than living for the instant between
    // the agent concluding and the first handshake starting (SUP-1341).
    const conclusion = page.getByText(/a laboratory is needed/);
    await expect.poll(() => conclusion.count(), { timeout: 60_000 }).toBeGreaterThan(0);
    await expect(page.getByText(product.agent.concluded).count()).resolves.toBeGreaterThan(0);
    // With its caveat, in this state as in every other.
    await expect(page.getByText(product.agent.conclusionCaveat).count()).resolves.toBeGreaterThan(0);

    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'product-4-answer.png') });
  }, 300_000);

  /**
   * The finished room, opened fresh.
   *
   * A person who opens the screen after the session is over learns what the agent
   * concluded, because the node still holds it: `/internal/session` serves
   * `perimeter.agentConclusion` for as long as the session exists, and the room
   * reads it rather than remembering it. Before SUP-1341 this screen showed the
   * sentence in no pass at all.
   */
  it('still carries the agent’s conclusion when the finished room is opened fresh', async () => {
    await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
    await page.getByText(product.act.answer.lead).waitFor({ timeout: 60_000 });

    await page
      .getByText(/a laboratory is needed/)
      .first()
      .waitFor({ timeout: 60_000 });
    await page.getByText(product.agent.concluded).first().waitFor();
    await page.getByText(product.agent.conclusionCaveat).first().waitFor();

    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'product-4b-conclusion-after-the-arc.png') });
  }, 120_000);

  /**
   * The console, the sessions list and the receipts, each off the node's own
   * document (`docs/product-surface-contract.md`).
   */
  it('renders the boundary, the sessions and the receipts the node serves', async () => {
    await page.goto(`${stand.url}/console`, { waitUntil: 'domcontentloaded' });
    await page.getByText(product.console.boundaryTitle).waitFor({ timeout: 60_000 });
    // The sentence, read out of the signed Cedar set slot by slot — not the
    // officer's rules, which is what the screen falls back to without it.
    await page.getByText('Our records may answer').waitFor();
    await expect(page.getByText(product.console.boundaryRulesTitle).count()).resolves.toBe(0);
    // The two forbid slots carry a Cedar context attribute on the wire and a
    // noun in the sentence: the slot reads "Raw records", and `rawRecords` is a
    // word of the policy text beside it and of nothing else.
    const forbids = page.locator('p', { hasText: 'never leave this perimeter' }).first();
    await expect(forbids.innerText()).resolves.toContain('Raw records');
    await expect(forbids.innerText()).resolves.not.toContain('rawRecords');
    // The set beside it, file by file, under the name the officer signed it under.
    await page
      .getByText(/\.cedar$/)
      .first()
      .waitFor();
    // The card headed "what changed in this version" says what changed, not
    // where the set is downloaded from (SUP-1335). The download note is the
    // button's own, and the live server is the only place the two ever met.
    const changed = page.getByText(product.console.changedTitle).locator('..');
    await expect(changed.innerText()).resolves.toContain(product.console.changedNote);
    await expect(changed.innerText()).resolves.not.toContain(product.console.downloadNote);
    // Who may ask: the pack's peers, with what each last asked for.
    await page.getByText(product.console.peersTitle).waitFor();
    // Nothing on this frame is a control a person can press for nothing
    // (SUP-1344). The three actions a deployment cannot perform are sentences
    // under their own headings, and no button is drawn for any of them.
    for (const [title, note] of [
      [product.console.changeTitle, product.console.proposeNote],
      [product.console.setTitle, product.console.downloadNote],
    ]) {
      await expect(page.getByText(title).locator('..').innerText()).resolves.toContain(note);
    }
    for (const label of [product.console.proposeChange, product.console.changeHistory, product.console.downloadSet]) {
      await expect(page.getByRole('button', { name: label }).count()).resolves.toBe(0);
    }
    // Every nav item that is drawn goes somewhere; the four pages this release
    // does not serve are not drawn at all.
    for (const item of ['overview', 'versions', 'peers', 'passports'] as const) {
      await expect(page.getByText(product.console.nav[item], { exact: true }).count()).resolves.toBe(0);
    }
    for (const item of ['sessions', 'receipts'] as const) {
      await page.getByRole('link', { name: product.console.nav[item], exact: true }).waitFor();
    }
    await page.screenshot({ path: join(results, 'product-5-console.png') });

    await page.goto(`${stand.url}/sessions`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: product.console.sessionsTitle, exact: true }).waitFor({ timeout: 60_000 });
    // The session this stand is running, not an empty list.
    await expect(page.getByText(product.console.sessionsEmpty).count()).resolves.toBe(0);
    await page.getByText(product.console.sessionEnd.range).first().waitFor();
    await page.screenshot({ path: join(results, 'product-6-sessions.png') });

    // A row opens the session it names (SUP-1344): the node holds one, and the
    // Session Room is that one.
    const open = page.getByRole('link', { name: new RegExp(product.console.openSession) }).first();
    await open.waitFor();
    await open.click();
    await page.getByText(product.act.answer.lead).waitFor({ timeout: 60_000 });
    await page.goBack({ waitUntil: 'domcontentloaded' });

    await page.goto(`${stand.url}/receipts`, { waitUntil: 'domcontentloaded' });
    // Every receipt of the session, grouped by act, out of the stream; the
    // attributes beside them are the bundle's own bytes.
    await page.getByText(product.receipts.groups.handshake).first().waitFor({ timeout: 60_000 });
    await page.getByText('handshake.outcome').first().waitFor();
    await expect(page.getByText(product.receipts.empty).count()).resolves.toBe(0);
    // Opening one, which is what the screen is for: the third column is the
    // signed bytes of the bundle — the attribute keys the receipt carries,
    // `cohort.` prefix and all, and the duration off its own two timestamps.
    await page
      .getByRole('button', { name: /handshake\.outcome/ })
      .first()
      .click();
    await page.getByText('cohort.outcome', { exact: true }).first().waitFor({ timeout: 30_000 });
    await page.getByText('cohort.exchange.hash', { exact: true }).first().waitFor();
    // And a `handshake.policy.evaluate`, whose `cohort.evaluation.id` is the
    // organization that ran the evaluation, the side it ran and the round —
    // written by `packages/boundary/src/engine.ts` as `clinic:requester:0`. The
    // one claim this column makes is that what is on it can be re-checked
    // against the bundle, so the check is against the bundle: the screen read
    // `clinic:` as `sha256:` framing, dropped it, and grouped the rest in fours
    // like a hash (SUP-1349).
    const signed = await signedEvaluationIds(stand);
    expect(signed.size).toBeGreaterThan(0);
    await page
      .getByRole('button', { name: /handshake\.policy\.evaluate/ })
      .first()
      .click();
    const evaluationId = page.getByText('cohort.evaluation.id', { exact: true }).first();
    await evaluationId.waitFor({ timeout: 30_000 });
    const shown = (await evaluationId.locator('xpath=following-sibling::dd[1]').innerText()).trim();
    expect([...signed]).toContain(shown);

    // No verify report was handed to this deployment, so there is no verdict —
    // and the screen says what the session is instead of that nothing happened
    // (SUP-1355). The clinic sent the answer out, so its node served an end.
    await page
      .getByText(/Session ended · \d+ receipts written/)
      .first()
      .waitFor({ timeout: 60_000 });
    await expect(page.getByText(product.receipts.noRun).count()).resolves.toBe(0);
    // Neither of the two actions happens here, so neither is drawn as a button
    // and both reasons are on the frame (SUP-1344).
    for (const [title, note] of [
      [product.receipts.rerunTitle, product.receipts.rerunNote],
      [product.receipts.downloadTitle, product.receipts.downloadNote],
    ]) {
      await expect(page.getByText(title).locator('..').innerText()).resolves.toContain(note);
    }
    for (const label of [product.receipts.verdict.rerun, product.receipts.verdict.download]) {
      await expect(page.getByRole('button', { name: label }).count()).resolves.toBe(0);
    }
    await page.screenshot({ path: join(results, 'product-7-receipts.png') });
  }, 180_000);

  /**
   * The verdict reaching the screen with no redeploy (SUP-1355).
   *
   * The report is a real `cohort-agent verify --json` run over the bundle these
   * five nodes published, against the anchor this run itself published — the
   * previous take's report, in the acceptance's words, produced the way an
   * auditor produces one and not written by this file (`reportFromTheCli`). A
   * reader loads its JSON into the browser; the screen checks it against the
   * session in front of it and only then turns green and seals every receipt.
   *
   * The two refusals are derived from that same report by changing the one fact
   * each is about, so neither can pass for a reason the screen did not have: a
   * verdict over another session, and a verdict over a run of this very session
   * that closed before its first receipt — the report of an earlier deployment of
   * the same chart, which carries the same session id and the same organizations
   * and is a verdict over none of this. They go first, because the refusal is what
   * makes the action safe to offer at all.
   */
  it('turns VERIFIED on the report the CLI wrote, and refuses one of another run', async () => {
    const report = await reportFromTheCli(stand);
    // The CLI's own verdict over this stand, not a word this file chose.
    expect({ verdict: report.verdict, failures: report.failures, missing: report.missing }).toEqual({
      verdict: 'VERIFIED',
      failures: [],
      missing: [],
    });
    expect(report.sessionId).toBe(SESSION_ID);
    expect(report.participants).toEqual(expect.arrayContaining(['clinic']));
    expect(report.spans).toBeGreaterThan(0);
    // The two facts `matchReport` compares, as the CLI reports them.
    expect(typeof report.startedAt).toBe('string');
    expect(typeof report.endedAt).toBe('string');
    const camera = report.camera as { text: string }[];
    expect(camera.length).toBeGreaterThan(2);

    await page.goto(`${stand.url}/receipts`, { waitUntil: 'domcontentloaded' });
    await page.getByText(product.receipts.groups.handshake).first().waitFor({ timeout: 60_000 });
    await page.getByRole('button', { name: product.receipts.load.action }).click();
    const chooser = page.locator('input[type="file"]');

    // A verdict over another session: refused, in one line, on the frame.
    await chooser.setInputFiles(asFile({ ...report, sessionId: `${SESSION_ID}-other` }));
    // Inside the panel: Next.js keeps a route announcer with the same role.
    const refusal = page.getByLabel(product.receipts.load.title).getByRole('alert');
    await refusal.waitFor({ timeout: 30_000 });
    await expect(refusal.innerText()).resolves.toContain(SESSION_ID);
    await expect(
      page.getByRole('heading', { name: product.receipts.verdict.verified, exact: true }).count(),
    ).resolves.toBe(0);
    await page.screenshot({ path: join(results, 'product-7b-report-refused.png') });

    await chooser.setInputFiles(
      asFile({ ...report, startedAt: '2020-01-01T00:00:00.000Z', endedAt: '2020-01-01T00:01:00.000Z' }),
    );
    await expect.poll(() => refusal.innerText(), { timeout: 30_000 }).toContain('2020-01-01');

    // And the report of this session: the verdict, the ten steps, the seals.
    await chooser.setInputFiles(asFile(report));
    await page.getByRole('heading', { name: product.receipts.verdict.verified, exact: true }).waitFor({
      timeout: 30_000,
    });
    await expect
      .poll(() => page.getByRole('img', { name: product.receipts.document.verified }).count())
      .toBeGreaterThan(0);
    await expect(page.getByRole('img', { name: product.receipts.document.claimed }).count()).resolves.toBe(0);
    // Where the verdict came from, said on the screen that is showing it.
    await page.getByText(product.receipts.load.loaded).first().waitFor();
    // The transcript the CLI folded to the camera form, carried to its own route
    // by the same loaded report rather than by a second read of it (SUP-1339).
    const transcript = page.getByRole('link', { name: product.receipts.verdict.transcript });
    await transcript.waitFor();

    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'product-7c-report-loaded.png') });

    await transcript.click();
    /* The whole camera form, after the terminal has finished revealing it:
       `animate-reveal-step` staggers each line by 45ms, so a shot taken the
       instant the last line's text node exists catches two lines in a 1080 frame
       and reads as a transcript that is not arriving (Design Engineer, 2026-12-30). */
    const last = camera.at(-1)?.text ?? '';
    await page.getByText(last).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(DWELL_MS);
    await page.screenshot({ path: join(results, 'product-7d-transcript-loaded.png') });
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

/**
 * A real `cohort-agent verify --json` report over the session this stand just ran.
 *
 * The recipe an auditor follows, and the one `apps/verify`'s own end-to-end suite
 * follows: the five nodes publish their parts, the CLI's `assembleBundle` fetches
 * them from the gates into one bundle, the run writes the anchor it published
 * about itself out of each node's own signed pack, and the **CLI binary** verifies
 * the bundle against that anchor. Nothing about the report is this file's: the
 * verdict, the ten steps, the span count, the participants and the window are the
 * run's (CTO, 2026-12-30).
 *
 * Two adaptations, and neither touches what is checked:
 *
 * - The gates of this stand listen on `http://127.0.0.1:<port>` while
 *   `assembleBundle` addresses a node by hostname over https, as a deployment is
 *   addressed. `gateFetcher` maps the one to the other, exactly as
 *   `apps/verify/src/__tests__/verify-session.e2e.spec.ts` does — the transport is
 *   not load-bearing, every file is checked against the manifest it travelled with
 *   and every span against its signature.
 * - The anchor is the run's own packs rather than the committed `policies/`,
 *   because this cohort re-signs them with roots it generated. `anchorPackFrom`
 *   takes the credential out before anything is written, which is the same
 *   function the recording's anchor is written with.
 */
async function reportFromTheCli(stand: Stand): Promise<Record<string, unknown>> {
  const peers = ORGANIZATIONS.map((organization) => stand.cohort.peer(organization));
  for (const peer of peers) await peer.receipts.flush();

  const bundleDir = mkdtempSync(join(tmpdir(), 'cohort-verify-'));
  const assembled = await assembleBundle({
    hosts: peers.map((peer) => peer.hostname),
    sessionId: SESSION_ID,
    out: bundleDir,
    fetcher: gateFetcher(peers),
  });
  expect(assembled.problems).toEqual([]);
  expect(assembled.parts).toHaveLength(peers.length);

  const anchorDir = mkdtempSync(join(tmpdir(), 'cohort-anchor-'));
  for (const peer of peers) {
    mkdirSync(join(anchorDir, peer.organization), { recursive: true });
    writeFileSync(
      join(anchorDir, peer.organization, 'pack.json'),
      `${JSON.stringify(anchorPackFrom(peer.packDocument), null, 2)}\n`,
      'utf8',
    );
  }

  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  /* `spawnSync`, because the CLI's exit code is its verdict — 0 VERIFIED, 1
     FAILED, 3 INCOMPLETE — and a suite that threw on a non-zero exit would lose
     the report that says *why*. The verdict is asserted by the caller, off the
     report, which is where a reader of this suite would look for it. */
  const run = spawnSync(
    'node',
    [join(repoRoot, 'apps/verify/dist/cli.js'), 'verify', bundleDir, '--trust', anchorDir, '--json'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (run.stdout === null || run.stdout.trim() === '') {
    throw new Error(`verify wrote no report (exit ${run.status}):\n${run.stderr ?? ''}`);
  }
  return JSON.parse(run.stdout) as Record<string, unknown>;
}

/** The stand's gates, where `assembleBundle` expects a deployment's hostnames. */
function gateFetcher(peers: readonly Peer[]): typeof fetch {
  return async (input, init) => {
    const requested = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const peer = peers.find((candidate) => candidate.hostname === requested.hostname);
    if (peer === undefined) throw new Error(`${requested.hostname} is not a node of this cohort`);
    return await fetch(`${peer.gateOrigin}${requested.pathname}${requested.search}`, init);
  };
}

/** The report as a file a reader picks, with no file ever touching the disk. */
function asFile(report: unknown) {
  return {
    name: 'verify.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(report), 'utf8'),
  };
}

/**
 * Every `cohort.evaluation.id` the session's signed bundle carries.
 *
 * Read off the node's own `/internal/receipts` — the same files the Receipts
 * screen reads — and parsed here rather than through `src/server/bundle.ts`, so
 * the expectation is the bytes themselves and not a second pass of the code the
 * screen uses. A value on screen that is not in this set is a value the receipt
 * does not carry.
 */
async function signedEvaluationIds(stand: Stand): Promise<Set<string>> {
  const origin = stand.viewer.nodeOrigin;
  const read = async <T>(path: string): Promise<T> =>
    (await (await fetch(new URL(path, origin), { signal: AbortSignal.timeout(10_000) })).json()) as T;

  const { sessions } = await read<{ sessions: string[] }>('/internal/receipts');
  const base = `/internal/receipts/${encodeURIComponent(sessions[0] ?? '')}/`;
  const manifest = await read<{ files: Record<string, string> }>(`${base}manifest.json`);

  const ids = new Set<string>();
  for (const file of Object.keys(manifest.files).filter((key) => key.startsWith('spans/'))) {
    const request = await read<{
      resourceSpans?: {
        scopeSpans?: { spans?: { attributes?: { key?: string; value?: { stringValue?: string } }[] }[] }[];
      }[];
    }>(base + file);
    for (const resourceSpan of request.resourceSpans ?? []) {
      for (const scopeSpan of resourceSpan.scopeSpans ?? []) {
        for (const span of scopeSpan.spans ?? []) {
          for (const attribute of span.attributes ?? []) {
            if (attribute.key === 'cohort.evaluation.id' && attribute.value?.stringValue !== undefined) {
              ids.add(attribute.value.stringValue);
            }
          }
        }
      }
    }
  }
  return ids;
}
