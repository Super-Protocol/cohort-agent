import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type BundleManifest, MANIFEST_FILE, sha256Hex } from '@cohort-agent/receipts';
import { isSafeBundleKey, messageOf } from './bundle.js';

/** Where a node publishes its own part of a session bundle (CTO decision on SUP-1269). */
export const RECEIPTS_PATH = '/.well-known/cohort-agent/receipts';

export interface AssembleParams {
  /** The hostnames to read, in any order. One part each. */
  hosts: readonly string[];
  /** The session to assemble; without it, each host is asked which sessions it publishes. */
  sessionId?: string;
  /** Where the assembled bundle is written. */
  out: string;
  fetcher?: typeof fetch;
  /** Seconds to wait for each request. */
  timeoutMs?: number;
}

export interface AssembleResult {
  bundleDir: string;
  sessionId: string;
  parts: Array<{ host: string; node: string; files: number }>;
  problems: string[];
}

/**
 * Assemble a session bundle from the nodes that published it.
 *
 * On a real deployment the receipt store is an `emptyDir` and a published cluster space's tenant
 * credential grants `pods/log` and nothing that reads a file, so `verify` has no input unless each
 * node publishes its own part. ADR-006's consequence line already says the session bundle is
 * publishable — it carries hashes, ranges and public documents only — so the gate serves it
 * unauthenticated under `/.well-known/cohort-agent/receipts/<sessionId>/`, excluded from any auth
 * proxy like the other `/.well-known/` paths, and the QR-code promise becomes "point at these
 * hostnames".
 *
 * Nothing about that transport is trusted. Every file is checked against the hash in the manifest
 * it travelled with, every path is checked to stay inside the output directory, and the
 * verification that follows rests on the signatures and the pinned roots — exactly as it does for
 * a directory handed over on a USB stick. A host that serves a tampered part produces a bundle
 * that fails step 1, which is the point of step 1.
 */
export async function assembleBundle(params: AssembleParams): Promise<AssembleResult> {
  const fetcher = params.fetcher ?? fetch;
  const timeoutMs = params.timeoutMs ?? 15_000;
  const problems: string[] = [];
  const parts: AssembleResult['parts'] = [];

  const files = new Map<string, string>();
  const participants = new Set<string>();
  let sessionId = params.sessionId;
  let startedAt: string | undefined;
  let endedAt: string | undefined;

  for (const host of params.hosts) {
    const resolved = sessionId ?? (await discoverSession(host, fetcher, timeoutMs, problems));
    if (resolved === undefined) continue;
    sessionId = resolved;

    const base = `https://${host}${RECEIPTS_PATH}/${encodeURIComponent(resolved)}`;
    const manifest = await readJson<BundleManifest>(`${base}/${MANIFEST_FILE}`, fetcher, timeoutMs, problems);
    if (manifest === undefined) continue;
    if (manifest.sessionId !== resolved) {
      problems.push(`${host} serves a manifest for session ${String(manifest.sessionId)}`);
      continue;
    }

    let written = 0;
    for (const [key, expected] of Object.entries(manifest.files ?? {})) {
      if (!isSafeBundleKey(key)) {
        problems.push(`${host} names ${JSON.stringify(key)}, which is not a path inside a bundle`);
        continue;
      }

      // The host's own entry goes into the merged manifest **before** the file is fetched, and it
      // stays there whatever happens next. That is what makes a dropped part a FAILED verdict
      // rather than a quiet absence: a file this host said it has and did not deliver comes out of
      // step 1 as "in the manifest and not in the bundle", in this run and in every later run over
      // the saved directory. Recording only what arrived would leave the directory perfectly
      // self-consistent and the verdict VERIFIED.
      const first = files.get(key);
      if (first === undefined) files.set(key, expected);

      const body = await readBytes(
        `${base}/${key.split('/').map(encodeURIComponent).join('/')}`,
        fetcher,
        timeoutMs,
        problems,
      );
      if (body === undefined) continue;
      let bytes = body;
      let actual = sha256Hex(body);

      if (actual !== expected) {
        // A session still running re-derives `spans/<node>.otlp.json` and its signatures from the
        // append-only journal, so a manifest fetched a moment earlier can name the previous
        // export. One re-read against a fresh manifest settles that; anything still mismatched is
        // a host serving bytes it does not stand behind.
        const retried = await refetch({ host, base, key, fetcher, timeoutMs, problems });
        if (retried === undefined) continue;
        if (retried.digest !== retried.expected) {
          problems.push(
            `${host} served ${key} as ${retried.digest} where its own manifest records ${retried.expected}`,
          );
          continue;
        }
        bytes = retried.body;
        actual = retried.digest;
        if (first === undefined) files.set(key, actual);
      }

      if (first !== undefined && first !== actual) {
        // Two nodes contributing different bytes for one path is a merge nobody can resolve. The
        // first entry stands, so step 1 reports a directory that does not match its manifest.
        problems.push(`${key} is published by more than one host with different bytes`);
        continue;
      }
      const target = join(params.out, ...key.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      written += 1;
    }

    for (const participant of manifest.participants ?? []) participants.add(participant);
    if (startedAt === undefined || (manifest.startedAt && manifest.startedAt < startedAt)) {
      startedAt = manifest.startedAt;
    }
    if (endedAt === undefined || (manifest.endedAt && manifest.endedAt > endedAt)) {
      endedAt = manifest.endedAt;
    }
    parts.push({ host, node: (manifest.participants ?? []).join(',') || host, files: written });
  }

  if (sessionId === undefined) {
    throw new Error('no host published a session, so there is nothing to assemble');
  }

  // The merged manifest is this tool's own statement about what it collected, not a document any
  // node signed: it names the parts and their hashes so step 1 checks the directory as assembled.
  const merged: BundleManifest = {
    sessionId,
    participants: [...participants].sort(),
    startedAt: startedAt ?? new Date(0).toISOString(),
    endedAt: endedAt ?? new Date(0).toISOString(),
    files: Object.fromEntries([...files.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
  };
  await mkdir(params.out, { recursive: true });
  await writeFile(join(params.out, MANIFEST_FILE), `${JSON.stringify(merged, null, 2)}\n`, 'utf8');

  return { bundleDir: params.out, sessionId, parts, problems };
}

/**
 * One re-read of a file whose hash did not match, against a freshly fetched manifest.
 *
 * Only the two derived files of a live session can legitimately move — the spans file and its
 * signatures, both regenerated from the append-only journal — so this is one retry and not a loop.
 * A second mismatch is the host, not the clock.
 */
async function refetch(args: {
  host: string;
  base: string;
  key: string;
  fetcher: typeof fetch;
  timeoutMs: number;
  problems: string[];
}): Promise<{ body: Buffer; digest: string; expected: string } | undefined> {
  const { host, base, key, fetcher, timeoutMs, problems } = args;
  const manifest = await readJson<BundleManifest>(`${base}/${MANIFEST_FILE}`, fetcher, timeoutMs, problems);
  const expected = manifest?.files?.[key];
  if (expected === undefined) {
    problems.push(`${host} no longer names ${key} in its manifest`);
    return undefined;
  }
  const body = await readBytes(
    `${base}/${key.split('/').map(encodeURIComponent).join('/')}`,
    fetcher,
    timeoutMs,
    problems,
  );
  if (body === undefined) return undefined;
  return { body, digest: sha256Hex(body), expected };
}

/** The sessions a host publishes, when the caller did not name one. */
async function discoverSession(
  host: string,
  fetcher: typeof fetch,
  timeoutMs: number,
  problems: string[],
): Promise<string | undefined> {
  const index = await readJson<{ sessions?: unknown }>(
    `https://${host}${RECEIPTS_PATH}/`,
    fetcher,
    timeoutMs,
    problems,
  );
  const sessions = Array.isArray(index?.sessions) ? (index?.sessions as unknown[]) : [];
  const first = sessions.find((session): session is string => typeof session === 'string' && session.length > 0);
  if (first === undefined) {
    problems.push(`${host} publishes no session at ${RECEIPTS_PATH}/`);
    return undefined;
  }
  return first;
}

async function readBytes(
  url: string,
  fetcher: typeof fetch,
  timeoutMs: number,
  problems: string[],
): Promise<Buffer | undefined> {
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      problems.push(`${url} answered ${response.status}`);
      return undefined;
    }
    return Buffer.from(await response.arrayBuffer());
  } catch (cause) {
    problems.push(`${url} could not be read: ${messageOf(cause)}`);
    return undefined;
  }
}

async function readJson<T>(
  url: string,
  fetcher: typeof fetch,
  timeoutMs: number,
  problems: string[],
): Promise<T | undefined> {
  const body = await readBytes(url, fetcher, timeoutMs, problems);
  if (body === undefined) return undefined;
  try {
    return JSON.parse(body.toString('utf8')) as T;
  } catch (cause) {
    problems.push(`${url} is not JSON: ${messageOf(cause)}`);
    return undefined;
  }
}
