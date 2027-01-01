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
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { product } from '../src/copy/product';
import { ACTS, type ActId, actIdOf } from '../src/lib/room';
import type { BoardAct } from '../src/lib/session';
import { type Stand, startStand } from './stand';
import { FRAMES, measure, expectWhole as measureWhole } from './whole';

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
   * held at the act instead of chased through it: `holdTheArc` keeps the clinic's
   * own crossings at its boundary until the stream has served the act each of them
   * ends. Waiting changes no document — the node writes the same receipts in the
   * same order — and it is bounded, so a session that never reaches the act still
   * finishes its arc and fails on an assertion that names what the receipts saw.
   *
   * **Every act between the first handshake and the answer needs that hold, not
   * only the shortest one.** The laboratories act was left to the poll because a
   * second of data leg looks long beside 250ms, and it reddened pull requests that
   * changed no dashboard file at all (SUP-1461). A second is not long here: a tick
   * that lands while a read is out is dropped rather than queued, five nodes and
   * the protocol run saturate one event loop, and the dashboard reads the node's
   * documents on each tick — the board first and the rest after — so the stream's
   * effective interval is a read, and the act it carries is as old as the start of
   * one. On a measured run of this stand the only state served between the first
   * laboratory's outcome and the answer named an act older than either. The
   * `laboratories` the suite used to record was a read left in flight when the
   * answer hold stalled the arc, which is a coin toss rather than a wait.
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
    const hold = holdTheArc(stand.viewer, recorded, 120_000);

    try {
      const decision = await stand.cohort.peer('pharma').handshake.initiate({
        peerOrganization: 'clinic',
        datasetId: 'clinic-records',
        proposal: { ...CLINIC_PROPOSAL },
      });
      expect(decision.outcome).toBe('ADMITTED');

      const [outcome] = await stand.cohort.peer('pharma').driver.openingAct();
      expect(outcome?.stage).toBe('criteria-sent');

      /* The last held act, or an arc that got past it without the hold engaging —
         which is itself something the assertion below has to report rather than
         hang on. Waiting on the exchange covers the laboratories act too: the
         `LabRequest` that starts the run the exchange act is read off is itself
         held until the laboratories act has been served. */
      await until(() => recorded.acts.has('exchange') || recorded.acts.has('answer'), 120_000);
    } finally {
      hold.release();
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
          await measureWhole(page, results, name('room'));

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
          await measureWhole(page, results, name('receipts'), [
            product.receipts.spansTitle,
            product.receipts.selected,
            product.receipts.checksTitle,
          ]);

          // The organization console, whose Cedar pane is longer than any frame
          // and says so with a track rather than ending mid-policy.
          await page.goto(`${stand.url}/console`, { waitUntil: 'domcontentloaded' });
          await page.getByText(product.console.boundaryTitle).waitFor({ timeout: 60_000 });
          await measureWhole(page, results, name('console'), ['main', product.console.sourceTitle]);

          await page.goto(`${stand.url}/sessions`, { waitUntil: 'domcontentloaded' });
          await page
            .getByRole('heading', { name: product.console.sessionsTitle, exact: true })
            .waitFor({ timeout: 60_000 });
          await measureWhole(page, results, name('sessions'), ['main']);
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
   * The act each held crossing comes out of: nothing leaves this node's boundary
   * until the stream has served the act the message would end.
   *
   * - A `LabRequest` is the data leg, and the act it ends is the laboratories:
   *   the driver asks every laboratory in the pack first and sends none of them
   *   anything (`#withLaboratory`), so the frame at this point is the fullest
   *   that act ever is — the three outcomes of the storyboard, all answered.
   * - A `CohortResult` is the answer, and the act it ends is the exchange.
   *
   * `PsiRound` is deliberately absent. Those cross through the same method and
   * are the first half of the exchange act; holding them would hold that act's
   * own cause.
   */
  const HELD_UNTIL_SERVED: Readonly<Record<string, ActId>> = {
    LabRequest: 'laboratories',
    CohortResult: 'exchange',
  };

  /**
   * Hold each of this node's own crossings at its boundary until the act it comes
   * out of has been served, and release all of them whatever happened.
   *
   * The two middle acts are shorter than one read of this stand. The exchange act
   * is `board.psi` set and no `CohortResult` across the boundary yet
   * (`src/lib/board/compose.ts`), and the clinic's node reaches both within a few
   * tens of milliseconds: the result is reported as soon as the rounds are in.
   * The laboratories act is a laboratory asked and no `psi.run` receipt yet, which
   * on this stand is the second the data leg takes — and a second is not long
   * enough either, because five nodes saturate one event loop while the arc runs
   * and a read of the node comes back as slowly as that: on a measured run the
   * only state served between the first laboratory's outcome and the answer named
   * an act older than either (SUP-1461). So the one thing that makes either act a
   * frame rather than a coin toss is the next message waiting — which is what a
   * camera operator does to a scene, and what the suite already does to the
   * browser by replaying the state.
   *
   * Nothing else about the gateway changes: the rules run on the message the
   * driver built, the receipt records the crossing it always recorded, and the
   * wait is in front of all of it. Each wait is bounded, so an act the stream
   * never serves still lets the arc finish and fail on the assertion that names
   * which act it was.
   */
  function holdTheArc(peer: Stand['viewer'], recorded: Recording, window: number): { release: () => void } {
    const egress = peer.egress;
    const send = egress.sendToPeer.bind(egress);
    let released = false;
    egress.sendToPeer = async (args: Parameters<typeof send>[0]) => {
      const act = HELD_UNTIL_SERVED[args.request.schema];
      if (act !== undefined) await until(() => released || recorded.acts.has(act), window);
      return await send(args);
    };
    return {
      release: (): void => {
        released = true;
        egress.sendToPeer = send;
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
});
