import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CLINIC_DATASET,
  CLINIC_PROPOSAL,
  DeterministicModel,
  LAB_A_DATASET,
  PHARMA_BRIEF,
} from '@cohort-agent/node/testing';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { product } from '../src/copy/product';
import { type Stand, startStand } from './stand';

/**
 * Every screen whole on a 1440 × 900 laptop, on the live stand (SUP-1337).
 *
 * `product-scenes.spec.ts` drives the same five nodes at 1920, which is the
 * frame that gets filmed. This one is the frame most people will open it on,
 * and it is a different test: not *what* the screen says — the stories and the
 * scenes cover that — but whether all of it is on the screen. At 1440 it was
 * not. The Session Room dropped the four check labels, sliced the boundary row
 * and truncated the admitted laboratory's own name; the Receipts screen drew
 * two of the ten steps `verify` ran outside its panel; the Cedar pane ended
 * mid-policy with nothing on screen to say that it had.
 *
 * So what this measures, on every screen and in both themes, is: nothing is cut
 * off, nothing is drawn outside the frame, and the four names a non-engineer
 * reads are on the Session Room.
 *
 * A panel whose length is the *session's* and not the design's — 300 receipts,
 * a 60-line policy file — is allowed to scroll, and is named in `SCROLLS`.
 */
const results = resolve(dirname(fileURLToPath(import.meta.url)), '../test-results/laptop-1440');

/** The panels that are meant to be scrolled, by `aria-label` or by tag. */
const SCROLLS = [product.receipts.spansTitle, product.receipts.selected, product.console.sourceTitle, 'main'];

interface Measurement {
  documentOverflowPx: number;
  croppedPanels: string[];
  outsideTheFrame: string[];
}

describe('the product surface on a 1440 laptop', () => {
  let stand: Stand;
  let browser: Browser;

  beforeAll(async () => {
    rmSync(results, { recursive: true, force: true });
    mkdirSync(results, { recursive: true });

    /* A real `cohort-agent verify --json` verdict for the Receipts screen. It is
       produced here the way an auditor produces one — the CLI, outside the
       deployment, over the committed recording and its anchor — and the stand
       below opens the session that recording names, so the screen's ten steps
       are a run's and not a fixture's. */
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
    const report = join(results, 'verify.json');
    writeFileSync(
      report,
      execFileSync(
        'node',
        [
          join(repoRoot, 'apps/verify/dist/cli.js'),
          'verify',
          join(repoRoot, 'recordings/2026-12-28/s-cohort'),
          '--trust',
          join(repoRoot, 'recordings/2026-12-28/anchor'),
          '--json',
        ],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
      ),
      'utf8',
    );
    process.env.COHORT_VERIFY_REPORT_PATH = report;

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
        sessionId: 's-cohort',
      },
    });
    browser = await chromium.launch();
  }, 300_000);

  afterAll(async () => {
    await browser?.close();
    await stand?.close();
  }, 180_000);

  it('drives the session to the answer act', async () => {
    const decision = await stand.cohort.peer('pharma').handshake.initiate({
      peerOrganization: 'clinic',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    expect(decision.outcome).toBe('ADMITTED');

    const [outcome] = await stand.cohort.peer('pharma').driver.openingAct();
    expect(outcome?.stage).toBe('criteria-sent');
  }, 600_000);

  for (const theme of ['light', 'dark'] as const) {
    it(`shows every screen whole at 1440, ${theme}`, async () => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
      const page = await context.newPage();
      try {
        // The Session Room, on the act the session ends on: the fullest the
        // clinic's own perimeter ever is, and the narrowest the laboratory
        // column ever gets.
        await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });
        await page.getByText(product.act.answer.lead).waitFor({ timeout: 420_000 });
        await page.getByText(product.answer.title).first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(1_000);
        // Denis's four names, on the frame rather than folded away (CTO,
        // 2026-12-29): the admitted laboratory's card and the sponsor's own
        // strip both carry them.
        for (const label of Object.values(product.checks.labels)) {
          await expect.poll(() => page.getByText(label, { exact: true }).count()).toBeGreaterThan(0);
        }
        // The admitted laboratory is named, rather than cut to its first letter.
        await expect.poll(() => page.getByRole('heading', { name: 'Lab A' }).count()).toBeGreaterThan(0);
        await expectWhole(page, `room-${theme}`);

        // Receipts and verify: all ten steps of the run, inside their panel.
        await page.goto(`${stand.url}/receipts`, { waitUntil: 'domcontentloaded' });
        await page.getByText(product.receipts.checksTitle).first().waitFor({ timeout: 60_000 });
        for (const step of ['manifest', 'psi', 'model', 'laboratories']) {
          await expect.poll(() => page.getByText(step, { exact: true }).count()).toBeGreaterThan(0);
        }
        await expectWhole(page, `receipts-${theme}`);

        // The organization console, whose Cedar pane is longer than any frame
        // and says so with a track rather than ending mid-policy.
        await page.goto(`${stand.url}/console`, { waitUntil: 'domcontentloaded' });
        await page.getByText(product.console.boundaryTitle).waitFor({ timeout: 60_000 });
        await expectWhole(page, `console-${theme}`);

        await page.goto(`${stand.url}/sessions`, { waitUntil: 'domcontentloaded' });
        await page
          .getByRole('heading', { name: product.console.sessionsTitle, exact: true })
          .waitFor({ timeout: 60_000 });
        await expectWhole(page, `sessions-${theme}`);
      } finally {
        await context.close();
      }
    }, 600_000);
  }

  /** Nothing cut off, nothing outside the frame — and a screenshot of it. */
  async function expectWhole(page: Page, file: string): Promise<void> {
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(results, `${file}.png`) });
    const measured: Measurement = await page.evaluate((scrolls) => {
      const root = document.documentElement;
      const cropped: string[] = [];
      const outside: string[] = [];
      for (const element of Array.from(document.querySelectorAll('*'))) {
        const node = element as HTMLElement;
        const box = node.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        /* A visually hidden label is a 1×1 box with a sentence in it, which is
           what it is for. */
        if (node.classList.contains('sr-only')) continue;
        const style = getComputedStyle(node);
        const name = node.getAttribute('aria-label') ?? node.tagName.toLowerCase();
        /* `auto` and `scroll` only. A box that clips with an ellipsis has said
           so — `truncate` is a visible mark that the string continues, and the
           rail's span names carry one on purpose — while a scroll region with
           more inside it than it shows is the panel this frame is missing. */
        if (/auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) {
          const tall = node.scrollHeight > node.clientHeight + 1 && !scrolls.includes(name);
          const wide = node.scrollWidth > node.clientWidth + 1;
          if (tall || wide) {
            cropped.push(
              `${name}: ${node.scrollWidth}x${node.scrollHeight} in ${node.clientWidth}x${node.clientHeight}`,
            );
          }
        }
        if (node.childElementCount === 0 && (node.textContent ?? '').trim() !== '') {
          const scrolledOut = node.parentElement?.closest('.scroll-pane, [tabindex="0"]') !== null;
          if (!scrolledOut && (box.bottom > root.clientHeight + 1 || box.right > root.clientWidth + 1)) {
            outside.push(`${name}: ${(node.textContent ?? '').trim().slice(0, 50)}`);
          }
        }
      }
      return {
        documentOverflowPx: root.scrollWidth - root.clientWidth,
        croppedPanels: [...new Set(cropped)],
        outsideTheFrame: [...new Set(outside)],
      };
    }, SCROLLS);

    expect(`${file}: ${JSON.stringify(measured.croppedPanels)}`).toBe(`${file}: []`);
    expect(`${file}: ${JSON.stringify(measured.outsideTheFrame)}`).toBe(`${file}: []`);
    expect(measured.documentOverflowPx).toBe(0);
  }
});
