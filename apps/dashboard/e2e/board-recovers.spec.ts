import { createServer, request as proxyRequest, type Server, type ServerResponse } from 'node:http';

import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { copy } from '../src/copy/dashboard';
import { type Stand, startStand } from './stand';

/**
 * A board open across its node's restart (SUP-1294 acceptance).
 *
 * What was filed: Pharma's board was opened, Pharma was republished, and the page
 * read "Node unreachable" for the whole arc that followed — two minutes with the
 * node serving and `GET /api/board` on the same hostname returning a full board.
 * A reload drew the complete board in two seconds.
 *
 * The cause is not in the node and not in the stream: while the node's Pod is
 * being republished its hostname answers the stream with a status rather than
 * dropping the connection, and a status is the one failure `EventSource` does not
 * reconnect from — the browser fails the connection for good. So the piece under
 * test is the hostname's behaviour, and that is what this file stands up: the
 * real stand behind an ingress the test can switch between forwarding and serving
 * the refusal an unpublished hostname serves.
 *
 * No video and no dwell. This is a regression test, not a scene; the recording's
 * own storyboard is `three-outcomes.spec.ts`.
 */
describe('a board open across its node going away and coming back', () => {
  let stand: Stand;
  let ingress: Ingress;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    stand = await startStand({ organizations: ['pharma', 'clinic'], viewer: 'pharma', subscribeTo: ['clinic'] });
    ingress = await startIngress(stand.url);
    browser = await chromium.launch();
    context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
    page = await context.newPage();
  }, 180_000);

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await ingress?.close();
    await stand?.close();
  }, 120_000);

  it('leaves "node unreachable" on its own once the hostname serves again', async () => {
    /* `/audit` since SUP-1312: `/` is the product surface now. */
    await page.goto(`${ingress.url}/audit`, { waitUntil: 'domcontentloaded' });

    // A board: the node wrote `policy.loaded` at start-up, so the header is on
    // screen with the node's own session on it.
    await page.getByText(copy.header.sessionLabel, { exact: true }).waitFor({ timeout: 30_000 });

    // The Pod goes away: the stream the browser is holding is cut, and every
    // request after it gets the gateway's refusal rather than no answer at all.
    ingress.refuse();

    await page.getByText(copy.common.unreachable, { exact: true }).waitFor({ timeout: 30_000 });
    await expect(page.getByText(copy.header.sessionLabel, { exact: true }).count()).resolves.toBe(0);

    // The part that matters, and the part a faster test would miss: the browser
    // asks for the stream again and is handed the refusal. That answer — a status
    // rather than a dropped connection — is what used to end the page's life.
    await expect.poll(() => ingress.refusedStreams(), { timeout: 30_000 }).toBeGreaterThanOrEqual(1);

    // Whatever happens next must happen in *this* document. A board that only
    // comes back with a reload is the defect, not the fix.
    await page.evaluate(() => {
      (window as unknown as { boardWasNotReloaded?: boolean }).boardWasNotReloaded = true;
    });

    // And the node is serving again, on the same hostname, as it was throughout.
    ingress.serve();

    await page.getByText(copy.header.sessionLabel, { exact: true }).waitFor({ timeout: 60_000 });
    await expect(page.getByText(copy.common.unreachable, { exact: true }).count()).resolves.toBe(0);
    await expect(
      page.evaluate(() => (window as unknown as { boardWasNotReloaded?: boolean }).boardWasNotReloaded === true),
    ).resolves.toBe(true);
  }, 180_000);
});

/**
 * The hostname in front of the dashboard, with a switch on it.
 *
 * `serve` forwards to the stand. `refuse` answers `503 text/html` — what a
 * `conf-apps.superprotocol.dev` hostname serves between `unpublish` and the new
 * Pod being ready — and cuts the connections the previous Pod had open, because
 * those went away with it.
 */
interface Ingress {
  url: string;
  refuse(): void;
  serve(): void;
  /** How many stream requests have been answered with the refusal so far. */
  refusedStreams(): number;
  close(): Promise<void>;
}

async function startIngress(target: string): Promise<Ingress> {
  const upstream = new URL(target);
  let refusing = false;
  const open = new Set<ServerResponse>();

  let refused = 0;

  const server: Server = createServer((incoming, outgoing) => {
    if (refusing) {
      if (incoming.url?.startsWith('/api/board') === true) refused += 1;
      outgoing.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      outgoing.end('<html><body>503 Service Temporarily Unavailable</body></html>');
      return;
    }

    open.add(outgoing);
    outgoing.on('close', () => open.delete(outgoing));

    const forwarded = proxyRequest(
      {
        host: upstream.hostname,
        port: upstream.port,
        path: incoming.url,
        method: incoming.method,
        headers: { ...incoming.headers, host: upstream.host },
      },
      (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(outgoing);
      },
    );
    forwarded.on('error', () => {
      if (!outgoing.headersSent) outgoing.writeHead(502, { 'content-type': 'text/html; charset=utf-8' });
      outgoing.end();
    });
    incoming.pipe(forwarded);
  });

  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  if (port === 0) throw new Error('the ingress did not get a port');

  return {
    url: `http://127.0.0.1:${port}`,
    refuse(): void {
      refusing = true;
      for (const outgoing of open) outgoing.destroy();
      open.clear();
    },
    serve(): void {
      refusing = false;
    },
    refusedStreams(): number {
      return refused;
    },
    close(): Promise<void> {
      return new Promise((closed) => {
        server.closeAllConnections();
        server.close(() => closed());
      });
    },
  };
}
