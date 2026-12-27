import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SPAN } from '../attributes.js';
import { exportBundle } from '../bundle.js';
import { HOST, NODE, overwrite, startSession } from './helpers/session.js';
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
