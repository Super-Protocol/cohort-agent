import { execFile, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  CLINIC_DATASET,
  CLINIC_PROPOSAL,
  DeterministicModel,
  LAB_A_DATASET,
  type Peer,
  PHARMA_BRIEF,
} from '@cohort-agent/node/testing';

import { startStand } from './stand';

/**
 * What the QA sweep (`qa-sweep.spec.ts`) drives, in the two places it runs.
 *
 * The sweep is one file and the cloud pass is not a fork of it (CTO, SUP-1314):
 * the screens, the beats, the videos and the findings file are the same, and
 * everything that differs between a stand in this process and five deployments
 * on two clouds is behind this interface.
 *
 * | | `stand` | `remote` |
 * |---|---|---|
 * | the nodes | five in this process (`stand.ts`) | five Pods, already deployed |
 * | the arc | this suite starts it | the sponsor's own node starts it at bootstrap |
 * | taking the node away | `cohort.stop()` | not done: QA does not delete a Pod mid-sweep |
 * | the verify report | assembled here, `verify` over the directory | `verify --from <hosts>`, over the network |
 *
 * Both run `verify` **outside** the deployment, which is the whole claim the
 * verdict screen makes: a report produced by a process that shares a Pod with
 * the node that wrote the receipts would make the sentence under it false
 * (`src/server/verify-report.ts`).
 */
export interface SweepTarget {
  readonly kind: 'stand' | 'remote';
  /** The board this sweep films: one organization's own screen. */
  readonly url: string;
  /**
   * Make the sponsor ask this organization, where the sweep is the side that
   * asks. `null` where the deployment does it on its own, so the scene waits
   * for the screen to change instead of making it change.
   */
  readonly admitSponsor: (() => Promise<void>) | null;
  /** Start the opening act, for the same reason, or `null`. */
  readonly openingAct: (() => Promise<void>) | null;
  /** Take the nodes away, to reach the "node unreachable" state, or `null`. */
  readonly stop: (() => Promise<void>) | null;
  /**
   * A `verify` report over this session, produced outside the deployment.
   *
   * Returns the path of the report and the verdict the run reached, or `null`
   * with a reason when this target cannot produce one (no `--trust` anchor on a
   * cloud pass, `apps/verify` not built here).
   */
  readonly verify: (out: string) => Promise<VerifyRun>;
  /**
   * A board serving the same session **with that report mounted**, which is what
   * a chart does with `COHORT_VERIFY_REPORT_PATH`.
   *
   * On a stand this is a second server of the same build; on a deployment it is
   * the deployment itself, and whether a verdict is on its screen is a fact
   * about the deployment that the sweep reports rather than arranges.
   */
  readonly boardWithVerdict: (report: string) => Promise<string>;
  readonly close: () => Promise<void>;
}

export interface VerifyRun {
  report: string | null;
  verdict: string | null;
  note: string;
}

const dashboardRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(dashboardRoot, '../..');
const VERIFY_CLI = join(repoRoot, 'apps/verify/dist/cli.js');

export interface StandTargetOptions {
  sessionId: string;
  /** One model call per this many ms, so the agent's own act is watchable. */
  modelDelayMs: number;
}

/**
 * Five real nodes in one process, and the production dashboard build over them.
 *
 * Real gates, real pinned channels, both Cedar engines, the committed
 * officer-signed packs and the production receipt transport; the one fixture is
 * the platform's Deployment Evidence, which a local process cannot produce.
 */
export async function standTarget(options: StandTargetOptions): Promise<SweepTarget> {
  const model = new DeterministicModel();
  const stand = await startStand({
    organizations: ['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'],
    viewer: 'clinic',
    subscribeTo: ['pharma'],
    order: ['pharma.conf-apps.superprotocol.dev', 'clinic.conf-apps.superprotocol.dev'],
    cohort: {
      datasets: { clinic: CLINIC_DATASET, 'lab-a': LAB_A_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      models: {
        clinic: {
          endpoint: () => model.endpoint(),
          complete: async (request: { system: string; user: string }) => {
            await new Promise((done) => setTimeout(done, options.modelDelayMs));
            return await model.complete(request);
          },
        },
      },
      // The model endpoint this organization's officer declared, so the arc is
      // the one a deployment runs: an agent calling an endpoint its own pack
      // names, which is what `verify`'s step 9 checks. The root is a published
      // demonstration root and the model behind it is the deterministic
      // stand-in, because a suite cannot predict prose.
      modelEndpoints: {
        clinic: {
          trust: {
            hostname: 'router.test',
            cloud: 'router-cloud',
            cloudBuild: 'router',
            rootPem: demonstrationRootPem(),
            evidenceDigest: 'f'.repeat(64),
          },
          model: {
            basePath: '/v1',
            name: 'deterministic/stand-in',
            sampling: { temperature: 0, topP: 1, seed: 1, maxOutputTokens: 512 },
          },
          apiKey: 'test-key',
        },
      },
      signedReceipts: true,
      sessionId: options.sessionId,
    },
  });

  const peers = ['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'].map((name) => stand.cohort.peer(name));
  let second: ReturnType<typeof spawn> | undefined;

  return {
    kind: 'stand',
    url: stand.url,
    admitSponsor: async () => {
      const decision = await stand.cohort.peer('pharma').handshake.initiate({
        peerOrganization: 'clinic',
        datasetId: 'clinic-records',
        proposal: { ...CLINIC_PROPOSAL },
      });
      if (decision.outcome !== 'ADMITTED') throw new Error(`the sponsor was ${decision.outcome}`);
    },
    openingAct: async () => {
      await stand.cohort.peer('pharma').driver.openingAct();
      await stand.cohort.peer('clinic').sessionState.quiet();
    },
    stop: async () => {
      await stand.cohort.stop();
    },
    verify: async (out: string): Promise<VerifyRun> => {
      for (const peer of peers) await peer.receipts.flush();
      const bundle = join(out, 'bundle');
      const anchor = join(out, 'anchor');
      await assemble(peers, options.sessionId, bundle);
      writeAnchor(peers, anchor);
      return await runVerify([VERIFY_CLI, 'verify', bundle, '--trust', anchor, '--json'], out);
    },
    boardWithVerdict: async (report: string): Promise<string> => {
      const port = await freePort();
      second = spawn('node', ['node_modules/next/dist/bin/next', 'start'], {
        cwd: dashboardRoot,
        env: {
          ...process.env,
          PORT: String(port),
          HOSTNAME: '127.0.0.1',
          NODE_ENV: 'production',
          COHORT_NODE_URL: stand.viewer.nodeOrigin,
          COHORT_GATE_URL: stand.viewer.gateOrigin,
          COHORT_PEER_STATUS_URLS: `${stand.cohort.peer('pharma').gateOrigin}/public/status`,
          COHORT_BOARD_POLL_MS: '250',
          COHORT_VERIFY_REPORT_PATH: report,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const url = `http://127.0.0.1:${port}`;
      await waitForServer(url);
      return url;
    },
    close: async () => {
      second?.kill('SIGTERM');
      await stand.close();
    },
  };
}

export interface RemoteTargetOptions {
  /** The board of the organization whose screen is swept. */
  baseUrl: string;
  /** The five node hostnames `verify --from` reads, in any order. */
  hosts: readonly string[];
  /** The session to assemble; without it each host is asked what it publishes. */
  sessionId?: string;
  /** The published `<organization>/pack.json` directory `verify --trust` is held to. */
  trustDir?: string;
}

/**
 * Five deployments, already running, swept over the network.
 *
 * The sweep observes and never drives: `/internal/*` — the console's writes and
 * the handshake endpoints — is on each node's loopback and the gate relays none
 * of it, so a session starts the way the recording starts it, when the sponsor's
 * Pod comes up with a brief. Every scene that the stand makes happen, this
 * target waits for.
 */
export function remoteTarget(options: RemoteTargetOptions): SweepTarget {
  return {
    kind: 'remote',
    url: options.baseUrl.replace(/\/$/, ''),
    admitSponsor: null,
    openingAct: null,
    stop: null,
    verify: async (out: string): Promise<VerifyRun> => {
      if (options.trustDir === undefined) {
        return {
          report: null,
          verdict: null,
          note: 'no QA_TRUST_DIR: a cloud bundle is anchored to the packs its clouds were deployed with, and verify refuses to guess one',
        };
      }
      const argv = [
        VERIFY_CLI,
        'verify',
        '--from',
        options.hosts.join(','),
        ...(options.sessionId === undefined ? [] : ['--session', options.sessionId]),
        '--out',
        join(out, 'bundle'),
        '--trust',
        options.trustDir,
        '--json',
      ];
      return await runVerify(argv, out);
    },
    // A deployment renders the report its chart mounted, and nothing the sweep
    // hands it from outside. Which verdict is on its screen is one of the facts
    // the cloud pass is there to report.
    boardWithVerdict: async (): Promise<string> => options.baseUrl.replace(/\/$/, ''),
    close: async (): Promise<void> => undefined,
  };
}

/** One product state off a board's own stream, which both targets serve. */
export async function readProduct(baseUrl: string, timeoutMs = 15_000): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl}/api/product`, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal,
    });
    if (!response.ok || response.body === null) return null;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffered = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) return null;
      buffered += decoder.decode(value, { stream: true });
      const end = buffered.indexOf('\n\n');
      if (end === -1) continue;
      const event = buffered.slice(0, end);
      const data = event
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => line.slice('data: '.length))
        .join('');
      await reader.cancel();
      return JSON.parse(data) as unknown;
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The bundle, as a sceptic with five hostnames assembles it.
 *
 * The same merge `apps/verify`'s `assembleBundle` performs over the network —
 * one part per node, merged by session id, every file taken from the manifest it
 * travelled with — done here against the gates of this process, because a local
 * `fetch` cannot reach a public hostname.
 */
async function assemble(peers: readonly Peer[], sessionId: string, bundle: string): Promise<void> {
  mkdirSync(bundle, { recursive: true });
  const merged: {
    sessionId: string;
    participants: string[];
    startedAt?: string;
    endedAt?: string;
    files: Record<string, string>;
  } = { sessionId, participants: [], files: {} };

  for (const peer of peers) {
    const base = `${peer.gateOrigin}/.well-known/cohort-agent/receipts/${encodeURIComponent(sessionId)}`;
    const manifest = (await (await fetch(`${base}/manifest.json`)).json()) as {
      participants?: string[];
      startedAt?: string;
      endedAt?: string;
      files?: Record<string, string>;
    };
    for (const participant of manifest.participants ?? []) {
      if (!merged.participants.includes(participant)) merged.participants.push(participant);
    }
    if (manifest.startedAt !== undefined && (merged.startedAt === undefined || manifest.startedAt < merged.startedAt)) {
      merged.startedAt = manifest.startedAt;
    }
    if (manifest.endedAt !== undefined && (merged.endedAt === undefined || manifest.endedAt > merged.endedAt)) {
      merged.endedAt = manifest.endedAt;
    }
    for (const [key, hash] of Object.entries(manifest.files ?? {})) {
      if (merged.files[key] === undefined) merged.files[key] = hash;
      const response = await fetch(`${base}/${key.split('/').map(encodeURIComponent).join('/')}`);
      if (!response.ok) continue;
      const target = join(bundle, key);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, Buffer.from(await response.arrayBuffer()));
    }
  }

  merged.participants.sort();
  writeFileSync(join(bundle, 'manifest.json'), `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
}

/**
 * The anchor this run published about itself, outside the bundle.
 *
 * `credentials` comes out before anything is written, for the same reason
 * `anchorPackFrom` takes it out of a published pack: an anchor is a document
 * somebody else reads, and the Clinic's pack carries the Router's API key
 * (SUP-1296).
 */
function writeAnchor(peers: readonly Peer[], anchor: string): void {
  mkdirSync(anchor, { recursive: true });
  for (const peer of peers) {
    const pack = Object.fromEntries(
      Object.entries(peer.packDocument as Record<string, unknown>).filter(([key]) => key !== 'credentials'),
    );
    mkdirSync(join(anchor, peer.organization), { recursive: true });
    writeFileSync(join(anchor, peer.organization, 'pack.json'), `${JSON.stringify(pack, null, 2)}\n`, 'utf8');
  }
}

/** `cohort-agent verify`, run as a process outside whatever it is checking. */
async function runVerify(argv: readonly string[], out: string): Promise<VerifyRun> {
  const report = join(out, 'verify.json');
  const run = await promisify(execFile)('node', [...argv], { maxBuffer: 64 * 1024 * 1024 }).catch(
    (error: { stdout?: string; stderr?: string; message?: string }) => ({
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? error.message ?? '',
    }),
  );
  if (run.stdout.trim().length === 0) {
    return { report: null, verdict: null, note: `verify produced no report: ${run.stderr.trim().slice(0, 400)}` };
  }
  writeFileSync(report, run.stdout, 'utf8');
  const verdict = (JSON.parse(run.stdout) as { verdict?: string }).verdict ?? null;
  return { report, verdict, note: `verify ran outside the deployment and came out ${String(verdict)}` };
}

/**
 * A published demonstration root, reused as the model endpoint's pinned root.
 *
 * Read out of the 2026-12-28 recording's anchor only because it is the one
 * published pack in this repository: any recording's clinic pack would do, and
 * nothing about the stand depends on *which* root this is. What `verify`'s step 9
 * checks is that the agent called the endpoint its own pack declares and that the
 * digest it attested to is one that pack approves; the root is the field a pack
 * carries for a cloud, and no evidence is fetched from it here.
 */
function demonstrationRootPem(): string {
  const pack = JSON.parse(readFileSync(join(repoRoot, 'recordings/2026-12-28/anchor/clinic/pack.json'), 'utf8')) as {
    trust: { roots: Array<{ pem: string }> };
  };
  return pack.trust.roots[0]?.pem ?? '';
}

async function freePort(): Promise<number> {
  return await new Promise((done, fail) => {
    const server = createServer();
    server.on('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => done(port));
    });
  });
}

async function waitForServer(url: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`the second dashboard server did not start on ${url}`);
}
