import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SPAN } from '../attributes.js';
import { exportBundle, payloadsFromSpansFile } from '../bundle.js';
import { HOST, NODE, openRecorder, overwrite, startSession } from './helpers/session.js';
import { verifyBundle } from './helpers/verify-bundle.js';

async function recordedSession(sessionId = 'session-1') {
  const { recorder } = await startSession(sessionId);
  const policy = recorder.tracer.startSpan(SPAN.policyLoaded);
  policy.setAttribute('policy.hash', 'c'.repeat(64));
  policy.end();

  const tls = recorder.tracer.startSpan(SPAN.handshakePeerTls);
  tls.setAttribute('peer.hostname', 'lab-a.swarm.superprotocol.dev');
  tls.end();

  const outcome = recorder.tracer.startSpan(SPAN.handshakeOutcome);
  outcome.setAttribute('outcome', 'ADMITTED');
  outcome.end();

  await recorder.flush();
  return recorder;
}

describe('the session bundle', () => {
  it('is written in the layout of ADR-006 and validates with a throwaway verifier', async () => {
    const recorder = await recordedSession();
    const result = await exportBundle(recorder.store, { participants: [NODE, 'lab-a'] });
    await recorder.store.close();

    expect(Object.keys(result.manifest.files).sort()).toEqual([
      `identity/${NODE}.json`,
      `signatures/${NODE}.jsonl`,
      `spans/${NODE}.otlp.json`,
    ]);
    expect(result.manifest.participants).toEqual([NODE, 'lab-a']);
    expect(result.spans).toBe(3);

    const report = await verifyBundle(result.bundleDir, NODE);
    expect(report.failures).toEqual([]);
    expect(report.lines.at(-1)).toBe('VERIFIED');
  });

  it('writes the spans file as standard OTLP', async () => {
    const recorder = await recordedSession('session-2');
    const result = await exportBundle(recorder.store);
    await recorder.store.close();

    const otlp = JSON.parse(await readFile(join(result.bundleDir, 'spans', `${NODE}.otlp.json`), 'utf8'));
    expect(otlp.resourceSpans).toHaveLength(1);
    expect(otlp.resourceSpans[0].scopeSpans[0].scope.name).toBe('cohort-agent');
    expect(otlp.resourceSpans[0].scopeSpans[0].spans).toHaveLength(3);
    expect(otlp.resourceSpans[0].resource.attributes).toContainEqual({
      key: 'cohort.node.evidence_host',
      value: { stringValue: HOST },
    });
  });

  it('derives the session window from the spans when none is given', async () => {
    const recorder = await recordedSession('session-3');
    const result = await exportBundle(recorder.store);
    await recorder.store.close();
    expect(Date.parse(result.manifest.startedAt)).toBeLessThanOrEqual(Date.parse(result.manifest.endedAt));
    expect(Date.parse(result.manifest.startedAt)).toBeGreaterThan(Date.parse('2026-01-01'));
  });

  it('fails the verifier when a span is edited after export', async () => {
    const recorder = await recordedSession('session-4');
    const result = await exportBundle(recorder.store);
    await recorder.store.close();

    const spansFile = join(result.bundleDir, 'spans', `${NODE}.otlp.json`);
    const otlp = JSON.parse(await readFile(spansFile, 'utf8'));
    otlp.resourceSpans[0].scopeSpans[0].spans[0].name = 'policy.loaded.tampered';
    await overwrite(spansFile, `${JSON.stringify(otlp, null, 2)}\n`);

    const report = await verifyBundle(result.bundleDir, NODE);
    expect(report.ok).toBe(false);
    expect(report.failures.join(' ')).toContain('does not match its hash');
  });

  it('fails the verifier when the manifest is rewritten to match a tampered span', async () => {
    const recorder = await recordedSession('session-5');
    const result = await exportBundle(recorder.store);
    await recorder.store.close();

    const spansFile = join(result.bundleDir, 'spans', `${NODE}.otlp.json`);
    const otlp = JSON.parse(await readFile(spansFile, 'utf8'));
    otlp.resourceSpans[0].scopeSpans[0].spans[0].attributes = [
      { key: 'policy.hash', value: { stringValue: 'a'.repeat(64) } },
    ];
    await overwrite(spansFile, `${JSON.stringify(otlp, null, 2)}\n`);
    const { hashTree } = await import('../bundle.js');
    const manifestFile = join(result.bundleDir, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    manifest.files = await hashTree(result.bundleDir);
    await overwrite(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);

    const report = await verifyBundle(result.bundleDir, NODE);
    expect(report.ok).toBe(false);
    expect(report.failures.join(' ')).toContain('span');
  });

  it('fails the verifier when a file is added without the manifest naming it', async () => {
    const recorder = await recordedSession('session-6');
    const result = await exportBundle(recorder.store);
    await recorder.store.close();
    await overwrite(join(result.bundleDir, 'messages', 'extra.json'), '{}\n').catch(async () => {
      const { mkdir } = await import('node:fs/promises');
      await mkdir(join(result.bundleDir, 'messages'), { recursive: true });
      await overwrite(join(result.bundleDir, 'messages', 'extra.json'), '{}\n');
    });

    const report = await verifyBundle(result.bundleDir, NODE);
    expect(report.ok).toBe(false);
    expect(report.failures.join(' ')).toContain('not in the manifest');
  });
});

describe('exporting twice', () => {
  it('regenerates the derived files from the journal', async () => {
    const recorder = await recordedSession('session-7');
    const first = await exportBundle(recorder.store);
    expect(first.spans).toBe(3);

    recorder.tracer.startSpan(SPAN.egressMessage).end();
    await recorder.flush();
    const second = await exportBundle(recorder.store);
    await recorder.store.close();

    expect(second.spans).toBe(4);
    const report = await verifyBundle(second.bundleDir, NODE);
    expect(report.failures).toEqual([]);
  });
});

/**
 * What a second process finds when it opens a store the first one left behind —
 * the ledger's case, where the journal is on the state claim and a restart is a
 * restart of the deployment and not the end of its history (SUP-1431).
 */
describe('a store reopened over an existing journal', () => {
  it('publishes the spans of every process that wrote into it', async () => {
    const { recorder: first, root } = await startSession('ledger');
    first.tracer.startSpan(SPAN.boundaryApplied).end();
    await first.flush();
    // The receipt key of the first process dies with it; the second generates its
    // own, exactly as `apps/node` does at every start.
    await first.shutdown();

    const second = await openRecorder(root, 'ledger');
    expect(second.receiptKey.kid).not.toBe(first.receiptKey.kid);
    second.tracer.startSpan(SPAN.consoleInitialised).end();
    await second.flush();
    const result = await exportBundle(second.store, { durable: true });
    await second.store.close();

    const names = payloadsFromSpansFile(
      await readFile(join(result.bundleDir, 'spans', `${NODE}.otlp.json`), 'utf8'),
    ).map((payload) => (payload.span as { name: string }).name);
    // The first process's `boundary.applied` is still published after the
    // restart, which is the whole of the fix: a chain with a record in it and no
    // span to go with it is the one shape a reader cannot tell from a forgery.
    expect(names).toContain(SPAN.boundaryApplied);
    expect(names).toContain(SPAN.consoleInitialised);
    expect(result.spans).toBe(2);
  });

  it('signs each span under the key of the process that wrote it', async () => {
    const { recorder: first, root } = await startSession('ledger-keys');
    first.tracer.startSpan(SPAN.boundaryApplied).end();
    await first.flush();
    await first.shutdown();

    const second = await openRecorder(root, 'ledger-keys');
    second.tracer.startSpan(SPAN.boundaryApplied).end();
    await second.flush();
    const entries = await second.store.readReceipts();
    await second.store.close();

    // Two `kid`s in one signatures file, which is why a reader of a durable store
    // has to resolve a signer across the published key history (SUP-1430) rather
    // than against the one key the current process names.
    const kidOf = (jws: string): string =>
      (JSON.parse(Buffer.from(jws.split('.')[0] ?? '', 'base64url').toString('utf8')) as { kid: string }).kid;
    const kids = new Set(entries.map((entry) => kidOf(entry.jws)));
    expect(kids).toEqual(new Set([first.receiptKey.kid, second.receiptKey.kid]));
  });

  it('states the retention of what it covers in the manifest, and says nothing when not told', async () => {
    const { recorder } = await startSession('ledger-manifest');
    await recorder.flush();

    expect((await exportBundle(recorder.store, { durable: true })).manifest.durable).toBe(true);
    expect((await exportBundle(recorder.store, { durable: false })).manifest.durable).toBe(false);
    // A session bundle declares nothing, so the field is absent rather than a
    // guess: `undefined` in JSON is no key at all.
    expect('durable' in (await exportBundle(recorder.store)).manifest).toBe(false);
    await recorder.store.close();
  });
});
