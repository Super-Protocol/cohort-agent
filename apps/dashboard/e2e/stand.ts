import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Cohort, type CohortOptions, type Peer } from '@cohort-agent/node/testing';

/**
 * A whole stand in one process: five real nodes and the dashboard that films them.
 *
 * The nodes are `apps/node`'s own end-to-end cohort — real gates, real pinned
 * channels, both Cedar engines, the committed officer-signed packs — and the
 * dashboard is the production server (`next start` over the real build), reading
 * them exactly as it does in a Pod: its own node over localhost, its own gate for
 * the inbound half, and the other organization over a public status page.
 *
 * The only thing that is not production here is the address the peer status page
 * is read from: the fixture that serves the platform's Deployment Evidence
 * terminates TLS with a root it generated, so the dashboard reads the peer's gate
 * directly rather than through it. Nothing about what is on the screen depends on
 * that: every value on the board comes from receipts the nodes wrote over the
 * pinned channels behind it.
 */
export interface Stand {
  cohort: Cohort;
  /** The organization whose screen is filmed. */
  viewer: Peer;
  /** The dashboard's base URL. */
  url: string;
  close(): Promise<void>;
}

const dashboardRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export interface StandOptions {
  /** Organizations to stand up. The first is the one whose dashboard is served. */
  organizations: readonly string[];
  /**
   * What the cohort itself is given: datasets, study briefs, models.
   *
   * The arc past the first handshake needs them — a node with no dataset has no
   * agent to run and a sponsor with no brief never opens a session — and they
   * are the same corpora and the same stand-in model `apps/node`'s own
   * end-to-end suites drive (`@cohort-agent/node/testing`). The model is the one
   * thing standing in, because a test cannot predict a language model's prose.
   */
  cohort?: CohortOptions;
  /** The organization whose dashboard is served; defaults to the first. */
  viewer?: string;
  /** Organizations whose public status pages the board subscribes to. */
  subscribeTo: readonly string[];
  /** Hostnames in the order the organizations should appear on screen. */
  order?: readonly string[];
}

export async function startStand(options: StandOptions): Promise<Stand> {
  const cohort = await Cohort.start([...options.organizations], options.cohort);
  const viewer = cohort.peer(options.viewer ?? options.organizations[0] ?? '');

  const port = await freePort();
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    HOSTNAME: '127.0.0.1',
    NODE_ENV: 'production',
    COHORT_NODE_URL: viewer.nodeOrigin,
    COHORT_GATE_URL: viewer.gateOrigin,
    COHORT_PEER_STATUS_URLS: options.subscribeTo
      .map((organization) => `${cohort.peer(organization).gateOrigin}/public/status`)
      .join(','),
    ...(options.order === undefined ? {} : { COHORT_BOARD_ORDER: options.order.join(',') }),
    // The board is read every 250ms here rather than every second: a test that
    // drives five nodes should not spend most of its time waiting for a poll.
    COHORT_BOARD_POLL_MS: '250',
  };

  const server = spawn('node', ['node_modules/next/dist/bin/next', 'start'], {
    cwd: dashboardRoot,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs: string[] = [];
  server.stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
  server.stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));

  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForServer(url, server);
  } catch (cause) {
    server.kill('SIGKILL');
    await cohort.stop();
    throw new Error(`the dashboard did not start:\n${logs.join('')}`, { cause });
  }

  return {
    cohort,
    viewer,
    url,
    async close(): Promise<void> {
      server.kill('SIGTERM');
      // A test may have stopped the cohort itself — taking the nodes away is how
      // the board's "unreachable" state is reached — so this is idempotent.
      try {
        await cohort.stop();
      } catch {
        // Already stopped.
      }
    },
  };
}

async function waitForServer(url: string, server: { exitCode: number | null }): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`the server exited with ${server.exitCode}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`${url} did not answer within 60s`);
}

/** A port the operating system says is free, so two suites can run at once. */
function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => (port === 0 ? fail(new Error('no free port')) : done(port)));
    });
  });
}
