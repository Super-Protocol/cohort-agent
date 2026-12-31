import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { product } from '../src/copy/product';
import { readProduct, remoteTarget, type SweepTarget, standTarget } from './qa-target';

/**
 * The QA sweep of the application (SUP-1314).
 *
 * Every storyboard-v4 product scene and every screen a person opens, in one
 * theme and one viewport per run, with **a video per scene** and a screenshot
 * per beat. It is the harness the cloud pass re-runs, so the same file drives a
 * stand in this process and five deployments on two clouds (`qa-target.ts`).
 *
 * ```bash
 * # five real nodes here, the production build over them
 * QA_SWEEP=1 QA_WIDTH=1920 QA_HEIGHT=1080 QA_THEME=light \
 *   pnpm exec vitest run --project=e2e qa-sweep
 *
 * # the deployments, observed
 * QA_SWEEP=1 QA_TARGET=remote \
 *   QA_BASE_URL=https://cohort-rec-clinic-board.conf-apps.superprotocol.dev \
 *   QA_HOSTS=cohort-rec-pharma.conf-apps.superprotocol.dev,cohort-rec-clinic.conf-apps.superprotocol.dev,… \
 *   QA_SESSION_ID=s-cohort QA_TRUST_DIR=<the anchor published for these deployments> \
 *   pnpm exec vitest run --project=e2e qa-sweep
 * ```
 *
 * `QA_TRUST_DIR` is the anchor published for **the deployment set being swept** —
 * the `<organization>/pack.json` of the five nodes that are running, minus
 * `credentials`. It is not interchangeable between stands: every deployment mints
 * its own officer key, so `recordings/2026-12-28/anchor` verifies the 2026-12-28
 * recording and nothing else, and pointing a later set at it comes out FAILED on
 * `trust section of … is signed by a key this anchor does not publish` — which is
 * the anchor doing its job (SUP-1314, the 0.1.7 cloud pass). Without one the
 * verdict scene records why and films the screens anyway.
 *
 * | variable | |
 * |---|---|
 * | `QA_SWEEP` | `1` to run it at all. Off in CI: the sweep is a QA run with its own artefacts, not a gate |
 * | `QA_TARGET` | `stand` (default) or `remote` |
 * | `QA_WIDTH` / `QA_HEIGHT` / `QA_THEME` | one pass; the sweep is four of them, 1920 and 1440, light and dark |
 * | `QA_OUT` | where videos, screenshots and `findings.json` are written; `<QA_OUT>/<width>-<theme>/` per pass |
 * | `QA_BASE_URL` / `QA_HOSTS` / `QA_SESSION_ID` / `QA_TRUST_DIR` | remote only: the board filmed, the hosts `verify --from` reads, the session, the published packs |
 * | `QA_MODEL_DELAY_MS` | stand only: one model call per this many ms, so the agent's own act is watchable |
 * | `QA_FORCE_DARK` | `1` only for a build from before SUP-1343, where nothing selected the dark palette; it is recorded in the findings whenever it is used |
 * | `QA_PATIENCE` | multiplier on every wait: 1 on a stand, 12 on a deployment, less for a probe |
 *
 * Published with `qa-publish SUP-1314 <stamp>-<target> <QA_OUT>`, which is the
 * prefix layout the CTO reads a pass by: `SUP-1314/<stamp>-<target>/<width>-<theme>/`.
 *
 * ## What it asserts, and what it only records
 *
 * It fails on the things a sweep must not pass without — the three outcomes, the
 * answer, the receipts, a screen that says a node is unreachable rather than
 * keeping the last one, and, once a `verify` run has produced a report, that
 * run's verdict on the screen. What the verdict area says with no report behind
 * it is recorded instead: it is a fact about the deployment and not a state a
 * sweep gets to require (SUP-1355, SUP-1362).
 *
 * Everything else is written to `findings.json` and left for a person to read: a
 * sweep's job is to come back with a list, not to stop at the first surprise,
 * and on a cloud pass half the list is about timing nobody controls.
 */

const RUN = process.env.QA_SWEEP === '1';
const TARGET = (process.env.QA_TARGET ?? 'stand') as 'stand' | 'remote';
const WIDTH = Number(process.env.QA_WIDTH ?? 1920);
const HEIGHT = Number(process.env.QA_HEIGHT ?? 1080);
const THEME = (process.env.QA_THEME ?? 'light') as 'light' | 'dark';
const PASS = process.env.QA_PASS ?? `${WIDTH}-${THEME}`;
const MODEL_DELAY_MS = Number(process.env.QA_MODEL_DELAY_MS ?? 35);
/** How long each scene holds once it has settled, for the video to be readable. */
const DWELL_MS = Number(process.env.QA_DWELL_MS ?? 2_200);
const SESSION_ID = process.env.QA_SESSION_ID ?? (TARGET === 'stand' ? 's-cohort-qa' : '');
const PATIENCE = Number(process.env.QA_PATIENCE ?? (TARGET === 'remote' ? 12 : 1));
/**
 * Put the dark palette on by hand, for a build from before SUP-1343.
 *
 * A context with `colorScheme: 'dark'` is all a node needs since #66 — the dark
 * declarations are under `prefers-color-scheme` and `e2e/theme.spec.ts` holds
 * them there — so this stays off: a sweep that painted the frame could never see
 * that fix regress.
 */
const FORCE_DARK = process.env.QA_FORCE_DARK === '1';
const HOSTS = (process.env.QA_HOSTS ?? '')
  .split(',')
  .map((host) => host.trim())
  .filter((host) => host.length > 0);

const out = resolve(process.env.QA_OUT ?? join(resolve(import.meta.dirname, '..'), 'test-results/qa-sweep'), PASS);
const videos = join(out, 'video');
const screens = join(out, 'screens');
const work = join(out, 'work');

/** `cohort-agent verify`'s three verdicts, as the screen words each of them. */
const VERDICT_WORD: Record<string, string> = {
  VERIFIED: product.receipts.verdict.verified,
  INCOMPLETE: product.receipts.verdict.incomplete,
  FAILED: product.receipts.verdict.notVerified,
};

const notes: Array<{ scene: string; note: string }> = [];
const note = (scene: string, text: string): void => {
  notes.push({ scene, note: text });
  process.stdout.write(`\n[note] ${scene}: ${text}\n`);
};

describe.skipIf(!RUN)(`the application, swept on the ${TARGET} at ${WIDTH}x${HEIGHT} in ${THEME}`, () => {
  let target: SweepTarget;
  let browser: Browser;

  beforeAll(async () => {
    for (const directory of [videos, screens, work]) {
      rmSync(directory, { recursive: true, force: true });
      mkdirSync(directory, { recursive: true });
    }

    if (TARGET === 'remote') {
      const baseUrl = process.env.QA_BASE_URL;
      if (baseUrl === undefined) throw new Error('QA_TARGET=remote needs QA_BASE_URL: the board this sweep films');
      target = remoteTarget({
        baseUrl,
        hosts: HOSTS,
        ...(SESSION_ID === '' ? {} : { sessionId: SESSION_ID }),
        ...(process.env.QA_TRUST_DIR === undefined ? {} : { trustDir: process.env.QA_TRUST_DIR }),
      });
      note('target', `remote: ${target.url}, hosts ${HOSTS.join(', ') || '(none given)'}`);
    } else {
      target = await standTarget({ sessionId: SESSION_ID, modelDelayMs: MODEL_DELAY_MS });
    }
    browser = await chromium.launch();
  }, 600_000);

  afterAll(async () => {
    await browser?.close();
    await target?.close();
    writeFileSync(
      join(out, 'findings.json'),
      `${JSON.stringify({ pass: PASS, target: TARGET, url: target?.url, notes }, null, 2)}\n`,
      'utf8',
    );
  }, 180_000);

  /**
   * One BrowserContext per scene: one video per scene, named after it.
   *
   * What the body returns comes back out, so a scene can report what it found on
   * the screen it filmed — a refusal the Receipts screen printed is the one case,
   * and it has to be acted on after the video is closed rather than inside it.
   */
  async function scene<T>(name: string, body: (page: Page) => Promise<T>): Promise<T> {
    const directory = join(videos, name);
    mkdirSync(directory, { recursive: true });
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: HEIGHT },
      recordVideo: { dir: directory, size: { width: WIDTH, height: HEIGHT } },
      colorScheme: THEME,
      baseURL: target.url,
      ignoreHTTPSErrors: false,
    });
    const page = await context.newPage();
    try {
      return await body(page);
    } finally {
      await context.close();
      const file = readdirSync(directory).find((entry) => entry.endsWith('.webm'));
      if (file !== undefined) renameSync(join(directory, file), join(videos, `${name}.webm`));
      rmSync(directory, { recursive: true, force: true });
    }
  }

  const shot = async (page: Page, name: string): Promise<void> => {
    if (FORCE_DARK) {
      // Only for a version from before SUP-1343, where the dark palette was a
      // `.dark` variant nothing selected. The sweep must not paint the frame it
      // is meant to inspect — a palette put on by this harness is a palette the
      // application was not asked for — so it is off by default, it says in the
      // findings file every time it is used, and after #66 it is never needed.
      await page.evaluate(() => document.documentElement.classList.add('dark'));
      await page.waitForTimeout(500);
      note(name, 'QA_FORCE_DARK: the dark palette was put on by this harness, not by the application');
    }
    await page.screenshot({ path: join(screens, `${name}.png`) });
  };

  /** Wait for a beat without failing the sweep when the session ran past it. */
  async function beat(page: Page, name: string, locate: () => Promise<number>, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ((await locate()) > 0) {
        await shot(page, name);
        return true;
      }
      await page.waitForTimeout(120);
    }
    note(name, 'not on screen within the wait — recorded, not failed');
    return false;
  }

  /**
   * How long a beat is waited for: a stand runs in seconds, a cloud in minutes
   * — five Pods, a real model behind the Router and a session nobody here
   * starts. `QA_PATIENCE` scales it for a probe that only wants to know what a
   * deployment is serving.
   */
  const patience = (seconds: number): number => Math.round(seconds * 1_000 * PATIENCE);

  /**
   * Bound a call into the nodes, so a stall is a note and not a stalled sweep.
   *
   * `openingAct` and `stop` are the two places this suite waits on something
   * other than a screen — an arc the driver is running, a cohort shutting five
   * Nest applications down — and neither carries a timeout of its own. A sweep
   * that hangs there reports nothing at all, which is the one outcome a harness
   * whose job is to come back with a list must not have.
   */
  async function bounded(what: string, run: () => Promise<unknown>, seconds: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const stalled = new Promise<'stalled'>((done) => {
      timer = setTimeout(() => done('stalled'), patience(seconds));
    });
    try {
      const outcome = await Promise.race([run().then(() => 'done' as const), stalled]);
      if (outcome === 'stalled') note(what, `did not return within ${Math.round(patience(seconds) / 1_000)}s`);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** The Receipts screen of whatever board this scene is filming. */
  async function receipts(page: Page): Promise<void> {
    await page.goto('/receipts', { waitUntil: 'domcontentloaded' });
    await page
      .getByText(product.receipts.groups.handshake)
      .first()
      .waitFor({ timeout: patience(60) });
  }

  /**
   * Load a `verify` report into this browser, the way a reader does (SUP-1355).
   *
   * Returns the refusal the screen printed, or `null` when it took the report.
   * `matchReport` checks that the report is a verdict over the session in front
   * of it, and a refusal is one sentence on the frame naming both sides of what
   * did not match — a thing to read, and to film, rather than a wait to sit out.
   */
  async function loadReport(page: Page, report: string): Promise<string | null> {
    await page.getByRole('button', { name: product.receipts.load.action }).click();
    const panel = page.getByRole('dialog', { name: product.receipts.load.title });
    await panel.waitFor({ timeout: patience(30) });
    // `sr-only`, and still the input the label operates: the panel's picker is
    // ours only as far as its text goes (`LoadReport`).
    await panel.locator('input[type="file"]').setInputFiles(report);
    // Scoped to the panel: Next.js keeps a route announcer with the same role.
    const refusal = panel.getByRole('alert');
    const deadline = Date.now() + patience(30);
    while (Date.now() < deadline) {
      if ((await refusal.count()) > 0) return (await refusal.innerText()).trim();
      // The panel closes itself on a report it took, and what is behind it is the
      // verdict.
      if ((await panel.count()) === 0) return null;
      await page.waitForTimeout(120);
    }
    return 'the screen neither took the report nor said why';
  }

  /**
   * The verdict the run reached, in the screen's own word for it.
   *
   * The CLI's `FAILED` is the screen's `Not verified` — the exit code's word and
   * the design's (`src/lib/verify-report.ts`) — so the three are mapped here and
   * a verdict rendered as a different one than the run reached fails the sweep. A
   * verdict word this screen has no sentence for is recorded: a release of the
   * CLI that gains one must be reportable before this file has a line for it.
   */
  async function verdictOnScreen(page: Page, what: string, verdict: string | null): Promise<void> {
    const word = VERDICT_WORD[verdict ?? ''];
    if (word === undefined) {
      note(what, `verify came out ${String(verdict)}, which this screen has no word for`);
      return;
    }
    await page.getByRole('heading', { name: word, exact: true }).waitFor({ timeout: patience(30) });
  }

  it('scene 01 — the opening act, before either organization says anything', async () => {
    await scene('01-opening', async (page) => {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      const opened = await beat(
        page,
        '01-opening',
        () => page.getByText(product.act.opening.lead).count(),
        patience(60),
      );
      if (opened) {
        await page.getByText(product.room.nothingCrossed).first().waitFor();
        await page.waitForTimeout(DWELL_MS);
        await shot(page, '01-opening');
      } else {
        // A deployment the sweep reached after its session had started: the act
        // is past the opening and the frame is filmed where it is.
        await page.waitForTimeout(DWELL_MS);
        await shot(page, '01-opening-already-past');
      }
    });
  }, 900_000);

  it('scene 02 — the sponsor is admitted and the channel opens (P1)', async () => {
    await scene('02-sponsor-admitted', async (page) => {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await page
        .getByText(product.room.timelineTitle)
        .first()
        .waitFor({ timeout: patience(60) });
      await page.waitForTimeout(800);

      if (target.admitSponsor !== null) await target.admitSponsor();

      await expect
        .poll(() => page.getByText(product.room.channelLive, { exact: true }).count(), { timeout: patience(90) })
        .toBeGreaterThan(0);
      // The outcome word itself: on the frame, or folded away at this width.
      const admitted = page.getByText(product.outcome.admitted.label, { exact: true });
      await expect.poll(() => admitted.count(), { timeout: patience(30) }).toBeGreaterThan(0);
      if ((await admitted.first().isVisible()) === false) {
        note(
          '02-sponsor-admitted',
          `the ${product.outcome.admitted.label} badge is in the page and hidden at ${WIDTH}x${HEIGHT}`,
        );
      }
      await page.waitForTimeout(DWELL_MS);
      await shot(page, '02-sponsor-admitted');
    });
  }, 900_000);

  it('scenes 03 — the whole arc: the agent, three laboratories, the sealed count, the answer', async () => {
    await scene('03-arc', async (page) => {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await page
        .getByText(product.room.timelineTitle)
        .first()
        .waitFor({ timeout: patience(60) });

      // On a stand the sweep is the side that asks; a deployment's sponsor
      // started its own act when its Pod came up, and this follows it.
      const openingAct = target.openingAct;
      const arc = openingAct === null ? null : bounded('03-arc', () => openingAct(), 300);

      // P2 — the clinic's agent reads its own records inside its own perimeter.
      await beat(page, '03-p2-agent-reading', () => page.getByText(product.agent.readingTitle).count(), patience(60));
      // P3 — the conclusion, with its caveat. The storyboard holds on it for
      // three seconds, so a window too short to catch is a finding (SUP-1341).
      await beat(page, '03-p3-conclusion', () => page.getByText(product.agent.concluded).count(), patience(25));
      // P4 — three laboratories, three outcomes.
      await beat(
        page,
        '03-p4-three-outcomes',
        async () =>
          (await page.getByText(product.outcome.blocked.label, { exact: true }).count()) +
          (await page.getByText(product.outcome.declined.label, { exact: true }).count()),
        patience(120),
      );
      // P5a — the sealed exchange.
      await beat(page, '03-p5a-sealed', () => page.getByText(product.sealed.title).count(), patience(120));
      // P5b — the range reaches the sponsor.
      await beat(page, '03-p5b-answer', () => page.getByText(product.answer.title).count(), patience(120));

      await arc;

      // The three outcomes are the one thing this sweep does not pass without.
      for (const label of [
        product.outcome.admitted.label,
        product.outcome.declined.label,
        product.outcome.blocked.label,
      ]) {
        await expect
          .poll(() => page.getByText(label, { exact: true }).count(), { timeout: patience(120) })
          .toBeGreaterThan(0);
      }
      await page.getByText(product.act.answer.lead).waitFor({ timeout: patience(120) });
      await page.waitForTimeout(DWELL_MS);
      await shot(page, '03-arc-final');
    });
  }, 1_800_000);

  it('scene 04 — the finished room: a laboratory’s details, the rail, the top bar', async () => {
    await scene('04-room-details', async (page) => {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await page.getByText(product.act.answer.lead).waitFor({ timeout: patience(90) });
      await shot(page, '04-room-final');

      const details = page.getByText(product.room.detailsAction, { exact: true });
      if ((await details.count()) > 0 && (await details.first().isVisible()) === false) {
        note('04-room-details', `the "${product.room.detailsAction}" disclosure is folded away at ${WIDTH}x${HEIGHT}`);
      } else if ((await details.count()) > 0) {
        await details.first().click();
        await page.waitForTimeout(800);
        await shot(page, '04-laboratory-details');
      } else {
        note('04-room-details', `no "${product.room.detailsAction}" control on the finished room`);
      }

      // The rail is a window onto the end of the session and says what it left
      // behind rather than dropping it quietly.
      if ((await page.getByText(/\d+ earlier receipts/).count()) === 0) {
        note('04-room-details', 'the rail shows no "N earlier receipts" row');
      }

      // The agent's conclusion (storyboard P3): the board still serves it, so
      // whether it is on the screen is the screen's decision, not the data's.
      const state = (await readProduct(target.url)) as {
        product?: { board?: { perimeter?: { agentConclusion?: string } } };
      } | null;
      if (state === null) note('04-room-details', 'the board did not answer /api/product');
      const held = state?.product?.board?.perimeter?.agentConclusion;
      const shown = await page.getByText(product.agent.concluded).count();
      note(
        '04-room-details',
        `the board ${held === undefined ? 'serves no conclusion' : `serves the conclusion "${held}"`}; the finished room ${
          shown > 0 ? 'shows it' : 'does not show it'
        }`,
      );
      await page.waitForTimeout(DWELL_MS);
    });
  }, 900_000);

  it('scene 05 — the console: the boundary, the policy text, who may ask', async () => {
    await scene('05-console', async (page) => {
      await page.goto('/console', { waitUntil: 'domcontentloaded' });
      await page.getByText(product.console.boundaryTitle).waitFor({ timeout: patience(60) });
      await page.getByText(product.console.peersTitle).waitFor();
      await page.waitForTimeout(DWELL_MS);
      await shot(page, '05-console');

      // What a person can actually do here: the write actions and the nav.
      for (const label of [product.console.proposeChange, product.console.changeHistory, product.console.downloadSet]) {
        const button = page.getByRole('button', { name: label });
        if ((await button.count()) === 0) {
          note('05-console', `no "${label}" control on the console`);
          continue;
        }
        const disabled = await button.first().isDisabled();
        const title = await button.first().getAttribute('title');
        note(
          '05-console',
          `"${label}" is ${disabled ? 'disabled' : 'enabled'}; the reason is ${
            title === null ? 'nowhere on the element' : `in a native title tooltip: "${title}"`
          }`,
        );
      }
      for (const label of Object.values(product.console.nav)) {
        const link = page.getByRole('link', { name: label, exact: true });
        const plain = page.getByText(label, { exact: true });
        if ((await link.count()) === 0 && (await plain.count()) > 0) {
          note('05-console', `nav item "${label}" is text, not a link — clicking it does nothing`);
        }
      }

      if ((await page.getByText(/\.cedar$/).count()) === 0) {
        note('05-console', 'no .cedar file is named under the boundary sentence');
      }
      await page.waitForTimeout(600);
    });
  }, 900_000);

  it('scene 06 — the sessions list', async () => {
    await scene('06-sessions', async (page) => {
      await page.goto('/sessions', { waitUntil: 'domcontentloaded' });
      await page
        .getByRole('heading', { name: product.console.sessionsTitle, exact: true })
        .waitFor({ timeout: patience(60) });
      await expect(page.getByText(product.console.sessionsEmpty).count()).resolves.toBe(0);
      await page.waitForTimeout(DWELL_MS);
      await shot(page, '06-sessions');

      const row = page.getByRole('link', { name: /^s-/ });
      if ((await row.count()) === 0) {
        note('06-sessions', 'a session row is not a link — there is no way to open one from this list');
      } else {
        await row.first().click();
        await page.waitForTimeout(1_200);
        await shot(page, '06-session-opened');
      }
    });
  }, 900_000);

  it('scene 07 — receipts, with a receipt opened', async () => {
    await scene('07-receipts', async (page) => {
      await page.goto('/receipts', { waitUntil: 'domcontentloaded' });
      await page
        .getByText(product.receipts.groups.handshake)
        .first()
        .waitFor({ timeout: patience(60) });
      await expect(page.getByText(product.receipts.empty).count()).resolves.toBe(0);
      await page.waitForTimeout(DWELL_MS);
      await shot(page, '07-receipts');

      await page
        .getByRole('button', { name: /handshake\.outcome/ })
        .first()
        .click();
      await page
        .getByText('cohort.outcome', { exact: true })
        .first()
        .waitFor({ timeout: patience(30) });
      await page.waitForTimeout(DWELL_MS);
      await shot(page, '07-receipt-opened');
    });
  }, 900_000);

  it('scene 08 — the verdict and the transcript, from a verify run outside the deployment (V1)', async () => {
    const run = await target.verify(work);
    note('08-verdict', run.note);
    /* Held in a constant because the scenes below read it inside a callback, and
       a `verify` run that produced no report — no `--trust` anchor on a cloud
       pass, `apps/verify` not built here — is a screen filmed in whatever state
       this deployment is in rather than a scene skipped. */
    const report = run.report;

    const refused = await scene('08-verdict', async (page): Promise<string | null> => {
      await receipts(page);
      if (report === null) {
        /* No report, so no verdict to draw, and what the verdict area says
           instead is a fact about this deployment rather than a state a sweep
           gets to require: since SUP-1355 a live node says what its own session
           is doing there, and "No verify run yet" is left to a screen with no
           node behind it. The scene records the sentence and films it. */
        const said = (await page.locator('h1').first().innerText()).trim();
        note('08-verdict', `with no report to load, the verdict area says "${said}"`);
        await page.waitForTimeout(DWELL_MS);
        await shot(page, '08-verdict');
        return null;
      }

      const refusal = await loadReport(page, report);
      if (refusal === null) {
        // Where the verdict on this screen came from, said on the screen that
        // is showing it — and the run's own verdict above it.
        await page
          .getByText(product.receipts.load.loaded)
          .first()
          .waitFor({ timeout: patience(30) });
        await verdictOnScreen(page, '08-verdict', run.verdict);
      } else {
        note('08-verdict', `the screen refused this run's own report: ${refusal}`);
      }
      await page.waitForTimeout(DWELL_MS);
      await shot(page, '08-verdict');
      return refusal;
    });

    await scene('09-transcript', async (page) => {
      /* A loaded report lives in the tab it was loaded in (`useLoadedReport`), and
         every scene is its own context — so this one loads it again and follows
         the link from the verdict, which is the reader's own way to this screen
         and the whole point of both screens reading one report (SUP-1339,
         SUP-1355). With no report, or one this screen would not take, the route is
         opened directly and filmed in whatever state it is in. */
      let arrived = false;
      if (report !== null && refused === null) {
        await receipts(page);
        const refusal = await loadReport(page, report);
        if (refusal === null) {
          const transcript = page.getByRole('link', { name: product.receipts.verdict.transcript });
          await transcript.waitFor({ timeout: patience(30) });
          await transcript.click();
          arrived = true;
        } else {
          note('09-transcript', `the screen refused this run's own report: ${refusal}`);
        }
      }
      if (!arrived) {
        const response = await page.goto('/receipts/transcript', { waitUntil: 'domcontentloaded' });
        if ((response?.status() ?? 0) >= 400) {
          note('09-transcript', `/receipts/transcript answered ${String(response?.status())}`);
          return;
        }
      }
      await page.waitForTimeout(1_500);
      await shot(page, '09-transcript');
      await page.waitForTimeout(600);
    });

    /* Both scenes are filmed first, and the refusal fails the sweep after them: a
       screen that would not take the report this sweep's own `verify` run produced
       over the session in front of it is a defect of the product and not a note in
       a file — and the frame that says which of the three facts did not match is
       the first thing whoever reads this failure will want (SUP-1362). */
    if (refused !== null) {
      throw new Error(`the Receipts screen refused this run's own verify report: ${refused}`);
    }
  }, 1_800_000);

  it('scene 10 — the audit board an engineer still reads', async () => {
    await scene('10-audit', async (page) => {
      const response = await page.goto('/audit', { waitUntil: 'domcontentloaded' });
      if ((response?.status() ?? 0) >= 400) {
        note('10-audit', `/audit answered ${String(response?.status())}`);
        return;
      }
      await page.waitForTimeout(2_000);
      await shot(page, '10-audit');
      await page.waitForTimeout(600);
    });
  }, 900_000);

  it('scene 11 — the node goes away and the screen says so', async () => {
    if (target.stop === null) {
      // Not on a deployment: a Pod deleted mid-sweep is a recording nobody asked
      // for, and the state is covered where it can be reached.
      note('11-unreachable', 'skipped on a deployment: the sweep does not take a running node away');
      return;
    }
    await scene('11-unreachable', async (page) => {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await page.getByText(product.act.answer.lead).waitFor({ timeout: patience(90) });
      const stop = target.stop;
      if (stop !== null) await bounded('11-unreachable', () => stop(), 60);
      await page.getByText(product.state.unreachable).waitFor({ timeout: patience(60) });
      await expect(page.getByText(product.act.answer.lead).count()).resolves.toBe(0);
      await page.waitForTimeout(DWELL_MS);
      await shot(page, '11-unreachable');
    });
  }, 900_000);
});
