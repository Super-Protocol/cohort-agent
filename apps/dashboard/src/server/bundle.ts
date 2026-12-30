import type { DashboardConfig } from './config';

/** `@cohort-agent/receipts`'s own constant, repeated for the reason below. */
const MANIFEST_FILE = 'manifest.json';

/**
 * The session bundle, as the Receipts view reads it.
 *
 * The attributes on that screen are the **signed bytes a reader can re-hash**, so
 * they come from the bundle the node publishes and not from a second copy shaped
 * for a screen (`docs/product-surface-contract.md`). The receipt stream carries
 * the four attributes a sentence may interpolate and nothing else; everything the
 * third column renders is here.
 *
 * ## Why this parses the file itself
 *
 * `payloadsFromSpansFile` in `@cohort-agent/receipts` is the same ten lines of
 * traversal, and importing it would pull the OpenTelemetry SDK into a Next.js
 * image that otherwise has no tracer in it. What is read is the file that package
 * writes — `spans/<node>.otlp.json`, one standard `ExportTraceServiceRequest` —
 * and nothing here interprets it: a span's attributes are carried through with
 * the keys the receipt holds, `cohort.` prefixes and all.
 */
export interface BundleSpan {
  /** The span id, which is the id the receipt stream and the message provenance cite. */
  spanId: string;
  name: string;
  /** Span start and end, in milliseconds since the epoch. */
  startedAtMs: number;
  endedAtMs: number;
  /** The attributes verbatim, in the order the receipt carries them. */
  attributes: { label: string; value: string }[];
}

/**
 * One read of this node's part of the bundle, with the manifest it was taken from.
 *
 * `manifestHash` is what makes a cached read safe to keep: the manifest names
 * every file by sha256, so a bundle that has grown — a session writes receipts
 * while the screen is open — has a different manifest and is re-read.
 */
export interface BundleRead {
  sessionId: string;
  manifestHash: string;
  spans: BundleSpan[];
  /**
   * The organizations this bundle carries, as the manifest names them.
   *
   * A node's own bundle names itself; a recording merges every node's and names
   * all of them (`packages/receipts/src/bundle.ts`). Either way it is the set a
   * loaded `verify` report has to cover to be a verdict over the receipts on this
   * screen, which is the one thing the Receipts screen checks a report against
   * besides its session id (`src/lib/verify-report.ts`, SUP-1355).
   */
  participants: string[];
  /**
   * When this bundle's receipts begin, as the manifest names it.
   *
   * The same field a `verify` report carries the window of the bundle it read in,
   * which is what makes the two comparable: a run whose bundle had closed before
   * this instant read none of these receipts (SUP-1355). Empty where the manifest
   * has no start.
   */
  startedAt: string;
}

interface BundleManifest {
  sessionId: string;
  participants: string[];
  startedAt: string;
  endedAt: string;
  files: Record<string, string>;
}

/**
 * Reads the bundle of the session the node is serving, or `null`.
 *
 * `null` is a node that publishes no bundle — the manifest did not parse, or the
 * session has none yet — and the receipts view renders that absence. Nothing is
 * reconstructed: a receipts screen with no bundle behind it has nothing to show.
 *
 * The cache is one entry, because one process is one session: a manifest that has
 * not moved means a bundle that has not moved, and re-reading every span file on
 * a one-second poll would make the screen the heaviest reader the node has.
 */
export async function readBundle(
  config: DashboardConfig,
  fetcher: typeof fetch,
  cache: { current: BundleRead | null } = bundleCache,
): Promise<BundleRead | null> {
  const sessions = await readJson<{ sessions?: unknown }>(
    new URL('/internal/receipts', config.nodeUrl),
    config,
    fetcher,
  );
  const sessionId = Array.isArray(sessions?.sessions) ? String(sessions.sessions[0] ?? '') : '';
  if (sessionId === '') return null;

  const base = `/internal/receipts/${encodeURIComponent(sessionId)}/`;
  const manifest = await readJson<BundleManifest>(new URL(`${base}${MANIFEST_FILE}`, config.nodeUrl), config, fetcher);
  if (manifest === null || typeof manifest.files !== 'object' || manifest.files === null) return null;

  const manifestHash = JSON.stringify(manifest.files);
  if (cache.current?.sessionId === sessionId && cache.current.manifestHash === manifestHash) return cache.current;

  const participants = Array.isArray(manifest.participants)
    ? manifest.participants.filter((participant): participant is string => typeof participant === 'string')
    : [];
  const startedAt = typeof manifest.startedAt === 'string' ? manifest.startedAt : '';

  const spans: BundleSpan[] = [];
  for (const key of Object.keys(manifest.files)) {
    if (!key.startsWith('spans/') || !key.endsWith('.json')) continue;
    const file = await readJson<unknown>(new URL(base + key, config.nodeUrl), config, fetcher);
    if (file !== null) spans.push(...spansOf(file));
  }
  spans.sort((left, right) => left.endedAtMs - right.endedAtMs || (left.spanId < right.spanId ? -1 : 1));

  const read: BundleRead = { sessionId, manifestHash, spans, participants, startedAt };
  cache.current = read;
  return read;
}

const bundleCache: { current: BundleRead | null } = { current: null };

/**
 * The spans of one `ExportTraceServiceRequest`, flattened.
 *
 * The shape is OTLP's: resource spans carry scope spans carry spans, and an
 * attribute is a `{key, value}` whose value names its own type. Only the four
 * scalar types a receipt uses are read; anything else renders as the JSON the
 * receipt carries rather than as nothing.
 */
function spansOf(file: unknown): BundleSpan[] {
  const request = file as { resourceSpans?: { scopeSpans?: { spans?: unknown[] }[] }[] };
  const out: BundleSpan[] = [];
  for (const resourceSpan of request.resourceSpans ?? []) {
    for (const scopeSpan of resourceSpan.scopeSpans ?? []) {
      for (const raw of scopeSpan.spans ?? []) {
        const span = raw as {
          spanId?: string;
          name?: string;
          startTimeUnixNano?: string;
          endTimeUnixNano?: string;
          attributes?: { key?: string; value?: Record<string, unknown> }[];
        };
        if (typeof span.spanId !== 'string' || typeof span.name !== 'string') continue;
        out.push({
          spanId: span.spanId,
          name: span.name,
          startedAtMs: millisOf(span.startTimeUnixNano),
          endedAtMs: millisOf(span.endTimeUnixNano),
          attributes: (span.attributes ?? []).flatMap((attribute) =>
            typeof attribute.key === 'string' ? [{ label: attribute.key, value: scalarOf(attribute.value) }] : [],
          ),
        });
      }
    }
  }
  return out;
}

/** Nanoseconds as the OTLP file writes them — a decimal string — in milliseconds. */
function millisOf(nanos: string | undefined): number {
  if (nanos === undefined) return 0;
  const value = Number(nanos);
  return Number.isFinite(value) ? value / 1_000_000 : 0;
}

function scalarOf(value: Record<string, unknown> | undefined): string {
  if (value === undefined) return '';
  for (const key of ['stringValue', 'intValue', 'doubleValue', 'boolValue']) {
    const held = value[key];
    if (held !== undefined) return String(held);
  }
  const array = (value.arrayValue as { values?: Record<string, unknown>[] } | undefined)?.values;
  if (Array.isArray(array)) return array.map((item) => scalarOf(item)).join(', ');
  return JSON.stringify(value);
}

async function readJson<T>(url: URL, config: DashboardConfig, fetcher: typeof fetch): Promise<T | null> {
  try {
    const response = await fetcher(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(config.requestTimeoutMs),
      cache: 'no-store',
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}
