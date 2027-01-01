import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
  /** Everything the server wrote, for a failure that is the server's and not the screen's. */
  logs(): string;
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
  /**
   * The console's own origin, and where the pack this container reads is.
   *
   * Both are what a deployment with an identity provider gets from the chart: the
   * redirect URI is built from the first (`<publicUrl>/auth/callback`), and the
   * OIDC client secret is read out of the second. A stand without a provider
   * passes neither and behaves exactly as it did before stage 2.
   *
   * `publicUrl` is a port this process holds until the server takes it, which is
   * why the stand resolves it rather than the caller: a redirect URI has to be the
   * origin the server is actually listening on.
   */
  oidc?: {
    /** Written as the pack this dashboard container reads, with the secret in it. */
    clientSecret?: string;
  };
  /**
   * The port the dashboard listens on, where the caller has to know it in advance.
   *
   * A provider registers the redirect URIs it will accept, so a suite that drives
   * a real one has to know the console's origin before it imports the realm
   * (`keycloak-sign-in.spec.ts`). Everything else lets the stand pick.
   */
  port?: number;
}

export async function startStand(options: StandOptions): Promise<Stand> {
  const cohort = await Cohort.start([...options.organizations], options.cohort);
  const viewer = cohort.peer(options.viewer ?? options.organizations[0] ?? '');

  const port = options.port ?? (await freePort());
  const publicUrl = `http://127.0.0.1:${port}`;
  let packFile: string | undefined;
  if (options.oidc !== undefined) {
    // The pack as the chart mounts it into this container, with the one field the
    // dashboard reads out of it. Not the signed one: the node holds that, and
    // this half is the unsigned `credentials` sibling (ADR-010 §1.3).
    packFile = join(mkdtempSync(join(tmpdir(), 'cohort-dashboard-pack-')), 'pack.json');
    writeFileSync(
      packFile,
      JSON.stringify({ credentials: { oidcClientSecret: options.oidc.clientSecret ?? '' } }),
      'utf8',
    );
  }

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
    /* The board is read every 250ms here rather than every second: a test that
       drives five nodes should not spend most of its time waiting for a poll.
       `COHORT_STAND_POLL_MS` widens it on demand, and it is the lever a suite
       that claims to be independent of the poll is checked with: the arc
       recorded in `screens-whole.spec.ts` missed the laboratories act on CI and
       once in 28 local runs, and at `COHORT_STAND_POLL_MS=3000` it missed it on
       every run, with the same message (SUP-1461). */
    COHORT_BOARD_POLL_MS: process.env.COHORT_STAND_POLL_MS ?? '250',
    ...(options.oidc === undefined
      ? {}
      : {
          COHORT_CONSOLE_PUBLIC_URL: publicUrl,
          ...(packFile === undefined ? {} : { COHORT_PACK_FILE: packFile }),
          /* There is no TLS over loopback, and a browser refuses to store a
             `Secure` cookie from `http://` — so the suite would never hold a
             session at all. The name is the awkward one on purpose. */
          COHORT_INSECURE_COOKIES: 'true',
        }),
  };

  const server = spawn('node', ['node_modules/next/dist/bin/next', 'start'], {
    cwd: dashboardRoot,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs: string[] = [];
  server.stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
  server.stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));

  const url = publicUrl;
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
    logs: () => logs.join(''),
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
      // `/api/healthz` and not `/`: the probe has to answer while nobody is
      // signed in, which is exactly what the chart's probe needs of it too
      // (ADR-010 §1.5 keeps it in front of the door).
      const response = await fetch(`${url}/api/healthz`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`${url} did not answer within 60s`);
}

/** A port the operating system says is free, so two suites can run at once. */
export function freePort(): Promise<number> {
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
