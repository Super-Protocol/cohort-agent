import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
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
import { ACTS, type ActId, actIdOf } from '../src/lib/room';
import type { BoardAct } from '../src/lib/session';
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
 * a 60-line policy file, a perimeter's inside — is allowed to be longer than
 * the frame, with a visible way to reach the rest: `.scroll-pane`, which draws
 * a track. A pane that hides content and says nothing is the cropped panel.
 *
 * The four screens below are measured on the act the session ends on, which is
 * the one state a suite can park a live stand in. The acts the session passes
 * *through* are measured by `walks the arc at 1920`, which records the board
 * states the nodes wrote and serves each one back to a browser at rest: two of
 * them — the laboratories act and the exchange act — were the 1920 frames the
 * clinic's own inside was cut by its own wall on, until SUP-1354.
 */
const results = resolve(dirname(fileURLToPath(import.meta.url)), '../test-results/screens-whole');

interface Measurement {
  documentOverflowPx: number;
  croppedPanels: string[];
  outsideTheFrame: string[];
  overprinted: string[];
}

/** The part of a streamed product state this suite reads. */
interface StreamedState {
  board?: { act?: BoardAct };
  receipts?: { name: string }[];
}

/** What the arc left behind: a frame per act, and the receipts it was written by. */
interface Recording {
  /** The first state of each act, by `ActId`, as the stream served it. */
  readonly acts: Map<string, string>;
  /** Every act the stream served, in the order it served them, one per change. */
  readonly arc: ActId[];
  /** Every receipt span name the session had written, latest state. */
  receipts: string[];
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

  /**
   * Every act of the arc at 1920, measured on the board states the nodes wrote.
   *
   * The acts between the first handshake and the answer are not states a suite
   * can park a live stand in: five local nodes walk the whole arc in about four
   * seconds, and an act that is over before the next board poll is one a
   * browser never draws. So this records the arc instead of chasing it — it
   * reads `/api/product`, the same stream the screen subscribes to, keeps the
   * first state of each act the nodes produced, and afterwards serves each one
   * back to a real browser at 1920 and measures the room at rest.
   *
   * Nothing is simulated by doing that. Every frame it measures is a document
   * this clinic's own node served during this run; what the replay removes is
   * the race, not the node. The two frames it exists for are the laboratories
   * act and the exchange act, where at 1920 the clinic's own perimeter hid 60px
   * and 40px of its inside behind its own wall, with the `BOUNDARY` footer
   * drawn over the bottom of the boundary row and a styled scrollbar that draws
   * nothing on a still — on camera, a cropped panel (SUP-1354).
   *
   * **Recording a stream is still sampling it.** `/api/product` is served from a
   * poll of the node (`src/server/sse.ts`), so the acts this reads are the ones a
   * tick happened to land on, and the exchange act is the shortest of the arc: on
   * this stand the `psi.run` receipt and the `CohortResult` that ends the act are
   * 30–230ms apart, against a 250ms poll. Two docs-only pull requests went red on
   * exactly that — an act that ran and was never sampled (SUP-1395). So the arc is
   * held at the act instead of chased through it: `holdTheAnswer` keeps the
   * clinic's own result at its boundary until the stream has served an `exchange`
   * state. Waiting changes no document — the node writes the same receipts in the
   * same order — and it is bounded, so a session that never reaches the act still
   * finishes its arc and fails on an assertion that names what the receipts saw.
   */
  it('walks the arc at 1920 with every act whole', async () => {
    /* The lead sentence of the act header is the act (`product.act`), and it is
       the only thing on the frame that names one. */
    const leads = new Map<string, string>(
      Object.entries(product.act).flatMap(([id, line]) => (typeof line === 'string' ? [] : [[id, line.lead]])),
    );

    const recorded: Recording = { acts: new Map<string, string>(), arc: [], receipts: [] };
    const recorder = new AbortController();
    const recording = record(`${stand.url}/api/product`, recorder.signal, recorded);
    const answer = holdTheAnswer(stand.viewer);

    try {
      const decision = await stand.cohort.peer('pharma').handshake.initiate({
        peerOrganization: 'clinic',
        datasetId: 'clinic-records',
        proposal: { ...CLINIC_PROPOSAL },
      });
      expect(decision.outcome).toBe('ADMITTED');

      const [outcome] = await stand.cohort.peer('pharma').driver.openingAct();
      expect(outcome?.stage).toBe('criteria-sent');

      /* The act, or an arc that got past it without the hold engaging — which is
         itself something the assertion below has to report rather than hang on. */
      await until(() => recorded.acts.has('exchange') || recorded.acts.has('answer'), 120_000);
    } finally {
      answer.release();
    }

    await expect.poll(() => recorded.acts.has('answer'), { timeout: 420_000, interval: 100 }).toBe(true);
    recorder.abort();
    await recording;

    /* The replay is the stand's own dashboard with one route held still: every
       request but `/api/product` goes to the node's container, and that one is
       served the recorded state and then kept open. A stream that ends is a
       node that went away as far as the screen is concerned (SUP-1294), so a
       one-shot answer would put "node unreachable" on the frame a second
       later. */
    const held = new Set<ServerResponse>();
    let replayed = '';
    const replay = createServer((request, response) => {
      void (async () => {
        const path = request.url ?? '/';
        if (path.startsWith('/api/product')) {
          response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
          response.write(`data: ${replayed}\n\n`);
          held.add(response);
          request.on('close', () => held.delete(response));
          return;
        }
        const upstream = await fetch(`${stand.url}${path}`, { headers: { accept: request.headers.accept ?? '*/*' } });
        const headers: Record<string, string> = {};
        for (const [key, value] of upstream.headers) {
          if (key !== 'content-encoding' && key !== 'content-length') headers[key] = value;
        }
        response.writeHead(upstream.status, headers);
        response.end(Buffer.from(await upstream.arrayBuffer()));
      })();
    });
    await new Promise<void>((ready) => replay.listen(0, '127.0.0.1', ready));
    const replayUrl = `http://127.0.0.1:${(replay.address() as AddressInfo).port}`;

    const context = await browser.newContext({ viewport: FRAMES[0], colorScheme: 'light' });
    const page = await context.newPage();
    const findings: string[] = [];
    try {
      for (const [act, recordedState] of recorded.acts) {
        replayed = recordedState;
        await page.goto(`${replayUrl}/`, { waitUntil: 'domcontentloaded' });
        await page.getByText(leads.get(act) ?? act).waitFor({ timeout: 60_000 });
        /* An act sets the band's column widths and they animate for 420ms
           (`act-transition`); a column measured halfway is narrower than the
           one anybody sees. */
        await page.waitForFunction(
          () => {
            const band = document.querySelector('.act-transition');
            if (band === null) return false;
            const tracks = getComputedStyle(band).gridTemplateColumns;
            const settled = (window as unknown as { tracks?: string }).tracks === tracks;
            (window as unknown as { tracks?: string }).tracks = tracks;
            return settled;
          },
          { timeout: 10_000, polling: 120 },
        );

        await page.screenshot({ path: join(results, `arc-${act}-1920-light.png`) });
        const measured = await measure(page);
        for (const finding of [
          ...measured.croppedPanels,
          ...measured.outsideTheFrame.map((it) => `outside the frame: ${it}`),
          ...measured.overprinted.map((it) => `overprinted: ${it}`),
        ]) {
          findings.push(`${act}: ${finding}`);
        }
      }
    } finally {
      await context.close();
      for (const response of held) response.destroy();
      await new Promise<void>((closed) => replay.close(() => closed()));
    }

    expect(findings).toEqual([]);
    /* The two acts this test was added for, and the one the session ends on.
       `proof` is a screen rather than an act of this arc.

       The acts that were recorded and the receipts the session wrote travel with
       the failure, because they are the two things that tell the next reader of a
       CI log which bug this is: an act the stream never served, with the receipts
       of the act on the list, is this harness; an act whose receipts are missing
       too is the session, and a product bug (SUP-1395). */
    const missing = ['laboratories', 'exchange', 'answer'].filter((act) => !recorded.acts.has(act));
    expect(
      missing,
      `acts recorded: ${[...recorded.acts.keys()].join(' → ')}; receipts written: ${tally(recorded.receipts)}`,
    ).toEqual([]);

    /* And it served them forwards. An arc may skip an act the poll was too slow
       to land on, but it may never step back into one the session had left: the
       act machine never unsets `board.psi` and the node never unsends a result,
       so a `laboratories` after an `exchange` is a stale read delivered after a
       fresh one — the stream serving two overlapping polls out of order, which is
       what put `laboratories → exchange → laboratories → answer` on this stand
       and is now serialised in `src/server/sse.ts` (SUP-1398). This is that fix's
       regression test on the real stand, where the overlap actually happens. */
    const served = recorded.arc.map((act) => ACTS.indexOf(act));
    const backwards = recorded.arc.filter((_, step) => step > 0 && (served[step] ?? 0) < (served[step - 1] ?? 0));
    expect(backwards, `arc served: ${recorded.arc.join(' → ')}`).toEqual([]);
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
          /* Both of the act header's sentences, whole: they are the voice-over
             (SUP-1311), and at 1440 the row's `truncate` was cutting the second
             one — `…and an approved versi…` (CTO, 2026-12-30). */
          const sentences = await page.evaluate(() => {
            const lead = document.querySelector('h1');
            const tail = lead?.nextElementSibling as HTMLElement | null;
            return [lead, tail].map((node) => ({
              text: (node?.textContent ?? '').slice(0, 40),
              whole: node === null || node === undefined ? false : node.scrollWidth <= node.clientWidth + 1,
            }));
          });
          expect(sentences.filter((sentence) => !sentence.whole)).toEqual([]);
          // An envelope names its schema, always — all three of them, in full.
          for (const schema of ['LabRequest', 'PsiRound', 'CohortResult']) {
            await expect.poll(() => page.getByText(schema, { exact: true }).count()).toBeGreaterThan(0);
          }
          await expectWhole(page, name('room'));

          // Receipts and verify: all ten steps of the run, inside their panel.
          await page.goto(`${stand.url}/receipts`, { waitUntil: 'domcontentloaded' });
          await page.getByText(product.receipts.checksTitle).first().waitFor({ timeout: 60_000 });
          /* On the frame, not merely in the DOM: the column scrolls, and a
             verdict's own steps are what the screen is for (SUP-1337). */
          const steps = await page.evaluate(() => {
            const panel = document.querySelector('section[aria-label="What verify checked"]');
            const rows = panel === null ? [] : Array.from(panel.querySelectorAll('li'));
            const edge = panel?.getBoundingClientRect();
            return rows.map((row) => {
              const box = row.getBoundingClientRect();
              const id = row.querySelector('span:last-of-type')?.textContent ?? '';
              const whole = edge !== undefined && box.top >= edge.top - 1 && box.bottom <= edge.bottom + 1;
              return { id, whole };
            });
          });
          expect(steps.length).toBe(10);
          expect(steps.filter((step) => !step.whole)).toEqual([]);
          await expectWhole(page, name('receipts'), [
            product.receipts.spansTitle,
            product.receipts.selected,
            product.receipts.checksTitle,
          ]);

          // The organization console, whose Cedar pane is longer than any frame
          // and says so with a track rather than ending mid-policy.
          await page.goto(`${stand.url}/console`, { waitUntil: 'domcontentloaded' });
          await page.getByText(product.console.boundaryTitle).waitFor({ timeout: 60_000 });
          await expectWhole(page, name('console'), ['main', product.console.sourceTitle]);

          await page.goto(`${stand.url}/sessions`, { waitUntil: 'domcontentloaded' });
          await page
            .getByRole('heading', { name: product.console.sessionsTitle, exact: true })
            .waitFor({ timeout: 60_000 });
          await expectWhole(page, name('sessions'), ['main']);
        } finally {
          await context.close();
        }
      }, 600_000);
    }
  }

  /**
   * The first state of each act, off the stream the screen itself subscribes to.
   *
   * `/api/product` sends an event whenever the node's five documents change, so
   * reading it from here is reading exactly what the browser would have drawn —
   * including the acts it is through before its next frame.
   *
   * The receipt names ride along because they are what a missing act has to be
   * read against (SUP-1395). The document is the session's whole receipt stream
   * so far, so they are read off one state rather than accumulated — the longest
   * one seen, which also survives a stream this recorder had to reopen.
   *
   * `arc` is every act the stream served, in the order it served them: the order
   * is the property SUP-1398 fixed, and this is where a real stand can break it.
   */
  async function record(source: string, signal: AbortSignal, into: Recording): Promise<void> {
    try {
      const response = await fetch(source, { signal });
      const reader = response.body?.getReader();
      if (reader === undefined) return;
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';
        for (const event of events) {
          const payload = event.replace(/^data: /, '');
          let state: StreamedState | undefined;
          try {
            state = (JSON.parse(payload) as { product?: StreamedState }).product;
          } catch {
            continue;
          }
          const act = state?.board?.act;
          if (state === undefined || act === undefined) continue;
          if (state.receipts !== undefined && state.receipts.length >= into.receipts.length) {
            into.receipts = state.receipts.map((receipt) => receipt.name);
          }
          const id = actIdOf(act);
          if (into.arc.at(-1) !== id) into.arc.push(id);
          if (!into.acts.has(id)) into.acts.set(id, payload);
        }
      }
    } catch {
      // The recorder was aborted, which is how it is meant to stop.
    }
  }

  /**
   * Hold this node's own answer at its boundary until the act it comes out of has
   * been served, and release it whatever happened.
   *
   * The exchange act is `board.psi` set and no `CohortResult` across the boundary
   * yet (`src/lib/board/compose.ts`), and the clinic's node reaches both within a
   * few tens of milliseconds: the result is reported as soon as the rounds are
   * in. So the one thing that makes the act a frame rather than a coin toss is
   * the result waiting — which is what a camera operator does to a scene, and
   * what the suite already does to the browser by replaying the state.
   *
   * Only `CohortResult` waits. The `PsiRound` messages of the run cross through
   * the same method and are the first half of the act; holding those would hold
   * the act's own cause. Nothing else about the gateway changes: the rules run on
   * the message the driver built, the receipt records the crossing it always
   * recorded, and the wait is in front of all of it.
   */
  function holdTheAnswer(peer: Stand['viewer']): { release: () => void } {
    const egress = peer.egress;
    const send = egress.sendToPeer.bind(egress);
    let open = (): void => undefined;
    const served = new Promise<void>((resolve) => {
      open = resolve;
    });
    egress.sendToPeer = async (args: Parameters<typeof send>[0]) => {
      if (args.request.schema === 'CohortResult') await served;
      return await send(args);
    };
    return {
      release: (): void => {
        egress.sendToPeer = send;
        open();
      },
    };
  }

  /**
   * Returns once `reached()` is true, or at the deadline — and never throws.
   *
   * What a deadline means is the assertion's business: a wait that threw here
   * would end the arc on a timeout instead of on the message that names the acts
   * and the receipts, which is the whole point of SUP-1395.
   */
  async function until(reached: () => boolean, timeout: number): Promise<void> {
    const deadline = Date.now() + timeout;
    while (!reached() && Date.now() < deadline) {
      await new Promise((next) => setTimeout(next, 25));
    }
  }

  /** `egress.message ×3, psi.run ×1, …` — a receipt stream a failure message can carry. */
  function tally(names: readonly string[]): string {
    const counted = new Map<string, number>();
    for (const name of names) counted.set(name, (counted.get(name) ?? 0) + 1);
    return [...counted].map(([name, count]) => `${name} ×${count}`).join(', ');
  }

  /**
   * Nothing cut off, nothing outside the frame, nothing over anything else —
   * and a screenshot of it.
   *
   * `scrolls` names the panes on this screen whose length is the session's and
   * not the design's; every one of them still has to draw something a still
   * frame shows. A perimeter is never one of them (CTO, 2026-12-30).
   */
  async function expectWhole(page: Page, file: string, scrolls: string[] = []): Promise<void> {
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(results, `${file}.png`) });
    const measured = await measure(page, scrolls);
    expect(`${file}: ${JSON.stringify(measured.croppedPanels)}`).toBe(`${file}: []`);
    expect(`${file}: ${JSON.stringify(measured.outsideTheFrame)}`).toBe(`${file}: []`);
    expect(`${file}: ${JSON.stringify(measured.overprinted)}`).toBe(`${file}: []`);
    expect(measured.documentOverflowPx).toBe(0);
  }

  /** The same four numbers, without asserting on them. */
  async function measure(page: Page, scrolls: string[] = []): Promise<Measurement> {
    return await page.evaluate((allowed) => {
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
          if (node.scrollWidth > node.clientWidth + 1) {
            cropped.push(`${label} is ${node.scrollWidth}px wide in ${node.clientWidth}px`);
          }
          if (node.scrollHeight > node.clientHeight + 1) {
            const hidden = node.scrollHeight - node.clientHeight;
            /* What a still frame shows: a `.scroll-shade` paints gradients into
               the pane's own background, a classic scrollbar takes width out of
               it, and Chromium's overlay scrollbar does neither. */
            const saysSo =
              style.backgroundImage.includes('gradient') ||
              node.offsetWidth - node.clientWidth >= 1 ||
              node.offsetHeight - node.clientHeight >= 1;
            if (!allowed.includes(label)) {
              cropped.push(`${label} hides ${hidden}px and is not one of the panes allowed to`);
            } else if (!saysSo) {
              cropped.push(`${label} hides ${hidden}px and draws nothing a still frame shows`);
            }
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
    }, scrolls);
  }
});
