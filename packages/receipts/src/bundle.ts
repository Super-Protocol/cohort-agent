import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { sha256Hex } from './jcs.js';
import { fromOtlpRequest, type ReceiptPayload, toOtlpRequest } from './otlp.js';
import type { ReceiptEntry, ReceiptStore } from './store.js';

export const MANIFEST_FILE = 'manifest.json';

export interface BundleManifest {
  sessionId: string;
  /** Node names whose parts are in this directory; the recording host merges by session id. */
  participants: string[];
  startedAt: string;
  endedAt: string;
  /**
   * Whether the journal these files were derived from outlives the process that
   * wrote them. Absent where the exporter says nothing either way.
   *
   * It is the difference between two claims a reader cannot otherwise tell apart:
   * `true` says "these are every receipt this store holds", `false` says "these
   * are the receipts of the process you are talking to", and a reader who finds
   * no span for a change the chain records knows from this field whether that is
   * an absence of evidence or an absence of retention.
   */
  durable?: boolean;
  /** Relative path to sha256, for every file in the bundle except the manifest itself. */
  files: Record<string, string>;
}

export interface ExportOptions {
  participants?: readonly string[];
  startedAt?: string;
  endedAt?: string;
  /** Declared in the manifest as {@link BundleManifest.durable}; omitted when left out. */
  durable?: boolean;
}

export interface ExportResult {
  bundleDir: string;
  manifest: BundleManifest;
  spans: number;
}

/**
 * Write this node's part of the session bundle (ADR-006 decision 5) and the manifest that covers
 * it. The spans file is regrouped from the signed payloads, so what a customer's APM reads and
 * what the signatures cover are the same objects.
 */
export async function exportBundle(store: ReceiptStore, options: ExportOptions = {}): Promise<ExportResult> {
  const entries = await store.readReceipts();
  const payloads = entries.map((entry) => entry.payload);

  await store.writeDerived(
    join('spans', `${store.node}.otlp.json`),
    `${JSON.stringify(toOtlpRequest(payloads), null, 2)}\n`,
  );
  await store.writeDerived(
    join('signatures', `${store.node}.jsonl`),
    entries.map((entry) => JSON.stringify({ spanId: entry.spanId, jws: entry.jws })).join('\n') +
      (entries.length > 0 ? '\n' : ''),
  );

  const window = sessionWindow(payloads);
  const manifest: BundleManifest = {
    sessionId: store.sessionId,
    participants: [...(options.participants ?? [store.node])],
    startedAt: options.startedAt ?? window.startedAt,
    endedAt: options.endedAt ?? window.endedAt,
    ...(options.durable === undefined ? {} : { durable: options.durable }),
    files: await hashTree(store.bundleDir),
  };
  await writeFile(join(store.bundleDir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { bundleDir: store.bundleDir, manifest, spans: entries.length };
}

/** sha256 of every file under `dir`, keyed by its relative path with `/` separators. */
export async function hashTree(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const walk = async (current: string): Promise<void> => {
    for (const item of await readdir(current, { withFileTypes: true })) {
      const path = join(current, item.name);
      if (item.isDirectory()) {
        await walk(path);
        continue;
      }
      const key = relative(dir, path).split(sep).join('/');
      if (key === MANIFEST_FILE) continue;
      files[key] = sha256Hex(await readFile(path));
    }
  };
  await walk(dir);
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function sessionWindow(payloads: readonly ReceiptPayload[]): {
  startedAt: string;
  endedAt: string;
} {
  let start: bigint | undefined;
  let end: bigint | undefined;
  for (const payload of payloads) {
    const span = payload.span as { startTimeUnixNano?: string; endTimeUnixNano?: string };
    if (span.startTimeUnixNano) {
      const value = BigInt(span.startTimeUnixNano);
      if (start === undefined || value < start) start = value;
    }
    if (span.endTimeUnixNano) {
      const value = BigInt(span.endTimeUnixNano);
      if (end === undefined || value > end) end = value;
    }
  }
  return { startedAt: toIso(start), endedAt: toIso(end) };
}

function toIso(nanos: bigint | undefined): string {
  if (nanos === undefined) return new Date(0).toISOString();
  return new Date(Number(nanos / 1_000_000n)).toISOString();
}

export type { ReceiptEntry };

/** Every `{resource, scope, span}` in a bundle's spans file, for a verifier to re-derive. */
export function payloadsFromSpansFile(contents: string): ReceiptPayload[] {
  return fromOtlpRequest(JSON.parse(contents));
}
