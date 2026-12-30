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
 * Every screen whole, at both sizes the product is used at (SUP-1337).
 *
 * `product-scenes.spec.ts` drives the same five nodes and asserts *what* the
 * screens say. This one asserts that all of it is on them: nothing cut off,
 * nothing drawn outside the frame, nothing drawn on top of anything else — at
 * 1920 × 1080, the frame the film is cut from, and at 1440 × 900, the frame
 * most people open it on, in light and in dark.
 *
 * At 1440 none of that held: the Session Room dropped the four check labels,
 * sliced the boundary row and cut the admitted laboratory's own name to `L…`;
 * the Receipts screen drew two of the ten steps `verify` ran outside its panel;
 * the Cedar pane ended mid-policy with nothing on screen to say that it had.
 * At 1920 the acceptance adds the two the CTO's triage found on the recording
 * deployments: an envelope that does not name its schema, and a channel label
 * drawn over a peer's own (2026-12-30).
 *
 * A panel whose length is the *session's* and not the design's — 300 receipts,
 * a 60-line policy file — is allowed to scroll, and is named in `SCROLLS`.
 */
const results = resolve(dirname(fileURLToPath(import.meta.url)), '../test-results/screens-whole');

/** The panels that are meant to be scrolled, by `aria-label` or by tag. */
const SCROLLS = [product.receipts.spansTitle, product.receipts.selected, product.console.sourceTitle, 'main'];

interface Measurement {
  documentOverflowPx: number;
  croppedPanels: string[];
  outsideTheFrame: string[];
  overprinted: string[];
}

/** The two frames the product is used at: the recording's, and a laptop's. */
const FRAMES = [
  { width: 1920, height: 1080 },
  { width: 1440, height: 900 },
] as const;

describe('every screen whole, at 1920 and at 1440', () => {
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

  for (const frame of FRAMES) {
    for (const theme of ['light', 'dark'] as const) {
      it(`shows every screen whole at ${frame.width}, ${theme}`, async () => {
        const context = await browser.newContext({
          viewport: { width: frame.width, height: frame.height },
          colorScheme: theme,
        });
        const page = await context.newPage();
        const name = (screen: string) => `${screen}-${frame.width}-${theme}`;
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
          // An envelope names its schema, always — all three of them, in full.
          for (const schema of ['LabRequest', 'PsiRound', 'CohortResult']) {
            await expect.poll(() => page.getByText(schema, { exact: true }).count()).toBeGreaterThan(0);
          }
          await expectWhole(page, name('room'));

          // Receipts and verify: all ten steps of the run, inside their panel.
          await page.goto(`${stand.url}/receipts`, { waitUntil: 'domcontentloaded' });
          await page.getByText(product.receipts.checksTitle).first().waitFor({ timeout: 60_000 });
          for (const step of ['manifest', 'psi', 'model', 'laboratories']) {
            await expect.poll(() => page.getByText(step, { exact: true }).count()).toBeGreaterThan(0);
          }
          await expectWhole(page, name('receipts'));

          // The organization console, whose Cedar pane is longer than any frame
          // and says so with a track rather than ending mid-policy.
          await page.goto(`${stand.url}/console`, { waitUntil: 'domcontentloaded' });
          await page.getByText(product.console.boundaryTitle).waitFor({ timeout: 60_000 });
          await expectWhole(page, name('console'));

          await page.goto(`${stand.url}/sessions`, { waitUntil: 'domcontentloaded' });
          await page
            .getByRole('heading', { name: product.console.sessionsTitle, exact: true })
            .waitFor({ timeout: 60_000 });
          await expectWhole(page, name('sessions'));
        } finally {
          await context.close();
        }
      }, 600_000);
    }
  }

  /**
   * Nothing cut off, nothing outside the frame, nothing over anything else —
   * and a screenshot of it.
   */
  async function expectWhole(page: Page, file: string): Promise<void> {
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(results, `${file}.png`) });
    const measured: Measurement = await page.evaluate((scrolls) => {
      const root = document.documentElement;
      const cropped: string[] = [];
      const outside: string[] = [];
      const words: { name: string; top: number; bottom: number; left: number; right: number }[] = [];
      for (const element of Array.from(document.querySelectorAll('*'))) {
        const node = element as HTMLElement;
        const box = node.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        /* A visually hidden label is a 1×1 box with a sentence in it, which is
           what it is for. */
        if (node.classList.contains('sr-only')) continue;
        const style = getComputedStyle(node);
        const label = node.getAttribute('aria-label') ?? node.tagName.toLowerCase();
        /* `auto` and `scroll` only. A box that clips with an ellipsis has said
           so — `truncate` is a visible mark that the string continues, and the
           rail's span names carry one on purpose — while a scroll region with
           more inside it than it shows is the panel this frame is missing. */
        if (/auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) {
          const tall = node.scrollHeight > node.clientHeight + 1 && !scrolls.includes(label);
          const wide = node.scrollWidth > node.clientWidth + 1;
          if (tall || wide) {
            cropped.push(
              `${label}: ${node.scrollWidth}x${node.scrollHeight} in ${node.clientWidth}x${node.clientHeight}`,
            );
          }
        }
        const text = (node.textContent ?? '').trim();
        if (node.childElementCount !== 0 || text === '') continue;
        const pane = node.parentElement?.closest('.scroll-pane') as HTMLElement | null | undefined;
        if (pane === null || pane === undefined) {
          if (box.bottom > root.clientHeight + 1 || box.right > root.clientWidth + 1) {
            outside.push(`${label}: ${text.slice(0, 50)}`);
          }
          words.push({ name: text.slice(0, 30), top: box.top, bottom: box.bottom, left: box.left, right: box.right });
          continue;
        }
        /* A line of a policy file that has been scrolled past is not on the
           screen at all; what is on the screen is the part the pane shows. */
        const edge = pane.getBoundingClientRect();
        const top = Math.max(box.top, edge.top);
        const bottom = Math.min(box.bottom, edge.bottom);
        const left = Math.max(box.left, edge.left);
        const right = Math.min(box.right, edge.right);
        if (bottom - top < 1 || right - left < 1) continue;
        words.push({ name: text.slice(0, 30), top, bottom, left, right });
      }

      /* Nothing is drawn on top of anything else that carries words: a channel
         label over a peer's own name is as unreadable as a cropped one. */
      const overprinted: string[] = [];
      for (let i = 0; i < words.length; i += 1) {
        for (let j = i + 1; j < words.length; j += 1) {
          const a = words[i];
          const b = words[j];
          if (a === undefined || b === undefined) continue;
          const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (across > 2 && down > 2) overprinted.push(`"${a.name}" over "${b.name}"`);
        }
      }

      return {
        documentOverflowPx: root.scrollWidth - root.clientWidth,
        croppedPanels: [...new Set(cropped)],
        outsideTheFrame: [...new Set(outside)],
        overprinted: [...new Set(overprinted)],
      };
    }, SCROLLS);

    expect(`${file}: ${JSON.stringify(measured.croppedPanels)}`).toBe(`${file}: []`);
    expect(`${file}: ${JSON.stringify(measured.outsideTheFrame)}`).toBe(`${file}: []`);
    expect(`${file}: ${JSON.stringify(measured.overprinted)}`).toBe(`${file}: []`);
    expect(measured.documentOverflowPx).toBe(0);
  }
});
