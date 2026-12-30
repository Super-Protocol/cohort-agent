import { describe, expect, it } from 'vitest';

import { type BundleRead, readBundle } from './bundle';
import type { DashboardConfig } from './config';

const config: DashboardConfig = {
  nodeUrl: 'http://127.0.0.1:8081',
  gateUrl: 'http://127.0.0.1:8080',
  peerStatusUrls: [],
  order: [],
  pollIntervalMs: 1_000,
  requestTimeoutMs: 100,
};

const manifest = (files: Record<string, string>) => ({
  sessionId: 's-demo',
  participants: ['clinic'],
  startedAt: '2026-12-27T14:02:41.000Z',
  endedAt: '2026-12-27T14:04:11.000Z',
  files,
});

const span = (spanId: string, name: string, start: string, end: string, attributes: unknown[] = []) => ({
  spanId,
  name,
  startTimeUnixNano: start,
  endTimeUnixNano: end,
  attributes,
});

const file = (...spans: unknown[]) => ({ resourceSpans: [{ scopeSpans: [{ spans }] }] });

function answering(answers: Record<string, { status?: number; body?: unknown }>): {
  fetcher: typeof fetch;
  reads: string[];
} {
  const reads: string[] = [];
  const fetcher = (async (input: URL | RequestInfo) => {
    const url = String(input);
    reads.push(url);
    const match = Object.entries(answers)
      .filter(([prefix]) => url.includes(prefix))
      .sort((left, right) => right[0].length - left[0].length)[0]?.[1];
    if (match === undefined) throw new Error(`nothing is listening on ${url}`);
    return new Response(JSON.stringify(match.body ?? {}), { status: match.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fetcher, reads };
}

const fresh = (): { current: BundleRead | null } => ({ current: null });

/**
 * The published bundle, as the Receipts view reads it.
 *
 * What is under test is that this reads the file `@cohort-agent/receipts` writes
 * and interprets nothing: the span ids, the names, the times and the attribute
 * keys come out of the bundle exactly as the signed bytes carry them, because
 * they are what a reader re-hashes.
 */
describe('reading the session bundle', () => {
  it('reads every spans file the manifest names, in receipt order', async () => {
    const { fetcher } = answering({
      '/internal/receipts/s-demo/manifest.json': {
        body: manifest({ 'spans/clinic.otlp.json': 'a'.repeat(64), 'policies/clinic.cedar': 'b'.repeat(64) }),
      },
      '/internal/receipts/s-demo/spans/clinic.otlp.json': {
        body: file(
          span('b2', 'agent.plan', '1798490376000000000', '1798490376500000000'),
          span('a1', 'policy.loaded', '1798490375000000000', '1798490375041000000'),
        ),
      },
      '/internal/receipts': { body: { sessions: ['s-demo'] } },
    });

    const read = await readBundle(config, fetcher, fresh());

    expect(read?.spans.map((item) => item.spanId)).toEqual(['a1', 'b2']);
    const first = read?.spans[0];
    expect((first?.endedAtMs ?? 0) - (first?.startedAtMs ?? 0)).toBe(41);
    // The organizations the manifest names: what a loaded `verify` report has to
    // cover to be a verdict over these receipts (SUP-1355).
    expect(read?.participants).toEqual(['clinic']);
    expect(read?.startedAt).toBe(manifest({}).startedAt);
  });

  /**
   * A manifest with no participants is a bundle naming no organization, and the
   * Receipts screen refuses every loaded report while that is true — a session id
   * is a name, and matching on it alone would accept another deployment's verdict.
   */
  it('names no organization rather than guessing one', async () => {
    const { fetcher } = answering({
      '/internal/receipts/s-demo/manifest.json': {
        body: { ...manifest({ 'spans/clinic.otlp.json': 'a'.repeat(64) }), participants: undefined },
      },
      '/internal/receipts/s-demo/spans/clinic.otlp.json': { body: file(span('a1', 'policy.loaded', '1', '2')) },
      '/internal/receipts': { body: { sessions: ['s-demo'] } },
    });

    const read = await readBundle(config, fetcher, fresh());
    expect(read?.participants).toEqual([]);
  });

  /** The keys the receipt carries, `cohort.` prefix and all, and every scalar form. */
  it('carries an attribute through with the key and the value the receipt holds', async () => {
    const { fetcher } = answering({
      '/internal/receipts/s-demo/manifest.json': { body: manifest({ 'spans/clinic.otlp.json': 'a'.repeat(64) }) },
      '/internal/receipts/s-demo/spans/clinic.otlp.json': {
        body: file(
          span('a1', 'psi.run', '1', '2', [
            { key: 'cohort.psi.protocol', value: { stringValue: 'ecdh-psi-p256' } },
            { key: 'cohort.psi.rounds', value: { intValue: 2 } },
            { key: 'cohort.psi.client', value: { boolValue: true } },
            { key: 'cohort.psi.classes', value: { arrayValue: { values: [{ stringValue: 'biomarker' }] } } },
          ]),
        ),
      },
      '/internal/receipts': { body: { sessions: ['s-demo'] } },
    });

    const read = await readBundle(config, fetcher, fresh());

    expect(read?.spans[0].attributes).toEqual([
      { label: 'cohort.psi.protocol', value: 'ecdh-psi-p256' },
      { label: 'cohort.psi.rounds', value: '2' },
      { label: 'cohort.psi.client', value: 'true' },
      { label: 'cohort.psi.classes', value: 'biomarker' },
    ]);
  });

  /**
   * The manifest names every file by sha256, so a bundle that has not moved is a
   * bundle that does not have to be read again — and one that has grown is.
   */
  it('re-reads the spans only when the manifest has moved', async () => {
    const answers = {
      '/internal/receipts/s-demo/manifest.json': { body: manifest({ 'spans/clinic.otlp.json': 'a'.repeat(64) }) },
      '/internal/receipts/s-demo/spans/clinic.otlp.json': { body: file(span('a1', 'policy.loaded', '1', '2')) },
      '/internal/receipts': { body: { sessions: ['s-demo'] } },
    };
    const cache = fresh();

    const { fetcher, reads } = answering(answers);
    await readBundle(config, fetcher, cache);
    await readBundle(config, fetcher, cache);
    expect(reads.filter((url) => url.endsWith('.otlp.json'))).toHaveLength(1);

    const moved = answering({
      ...answers,
      '/internal/receipts/s-demo/manifest.json': { body: manifest({ 'spans/clinic.otlp.json': 'c'.repeat(64) }) },
    });
    await readBundle(config, moved.fetcher, cache);
    expect(moved.reads.filter((url) => url.endsWith('.otlp.json'))).toHaveLength(1);
  });

  it('is absent when the node publishes no bundle', async () => {
    const { fetcher } = answering({ '/internal/receipts': { status: 404 } });
    expect(await readBundle(config, fetcher, fresh())).toBeNull();
  });

  it('is absent when the manifest does not parse', async () => {
    const { fetcher } = answering({
      '/internal/receipts/s-demo/manifest.json': { body: { nothing: true } },
      '/internal/receipts': { body: { sessions: ['s-demo'] } },
    });
    expect(await readBundle(config, fetcher, fresh())).toBeNull();
  });
});
