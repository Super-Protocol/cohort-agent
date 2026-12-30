import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BundleManifest, MANIFEST_FILE, sha256Hex } from '@cohort-agent/receipts';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import { assembleBundle, RECEIPTS_PATH } from '../verify/fetch.js';
import { verifyBundle } from '../verify/verify.js';
import { PASSPORT_RING, UNREADABLE_TIMESTAMP, writeBundle } from './fixtures/hostile.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
let anchor: TrustAnchor;

beforeAll(async () => {
  anchor = await loadTrustAnchor(join(repoRoot, 'policies'));
});

/**
 * A bundle is a document a stranger hands you, so every one of these is a finding and none of them
 * is a crash, a hang or a quiet pass.
 *
 * The end-to-end suite checks what `verify` says about an honest session; this one checks what it
 * does when the input is built to break it. None of these cases needs a session, which is the
 * point: they are properties of the reader, not of the protocol.
 */
describe('a bundle built to break the reader', () => {
  it('stops at a ring of passports instead of walking it forever', async () => {
    const dir = await writeBundle(PASSPORT_RING);

    const report = await verifyBundle(dir, { anchor });
    expect(report.verdict).toBe('FAILED');
    expect(report.failures.join('\n')).toContain('is part of no chain that ends anywhere');
  }, 20_000);

  it('reports a span with an unreadable timestamp rather than giving up on the whole run', async () => {
    const dir = await writeBundle(UNREADABLE_TIMESTAMP);

    // Before the guard this threw a SyntaxError out of the session-window calculation and the
    // reader saw no transcript at all.
    const report = await verifyBundle(dir, { anchor });
    expect(report.steps).toHaveLength(10);
    // The span is read, reported on by the steps that can say something about it, and the run
    // reaches a verdict: the point is a transcript rather than a stack trace.
    expect(report.failures.join('\n')).toContain('with no reason recorded');
    expect(report.missing.join('\n')).toContain('signatures/clinic.jsonl is not in the bundle');
  });
});

describe('assembling from hosts', () => {
  const MANIFEST: BundleManifest = {
    sessionId: 's-test',
    participants: ['clinic'],
    startedAt: '2026-12-28T00:00:00.000Z',
    endedAt: '2026-12-28T00:00:10.000Z',
    files: { 'spans/clinic.otlp.json': sha256Hex('the bytes this host stands behind') },
  };

  /** A host that answers its manifest honestly and then serves something else. */
  const tamperingHost = (served: string): typeof fetch =>
    (async (input) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (url.pathname === `${RECEIPTS_PATH}/s-test/${MANIFEST_FILE}`) {
        return new Response(JSON.stringify(MANIFEST), { status: 200 });
      }
      if (url.pathname === `${RECEIPTS_PATH}/s-test/spans/clinic.otlp.json`) {
        return new Response(served, { status: 200 });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

  it('leaves a part it refused in the manifest, so the verdict is FAILED and not VERIFIED', async () => {
    const out = await mkdtemp(join(tmpdir(), 'cohort-assembled-'));
    const assembled = await assembleBundle({
      hosts: ['clinic.example'],
      sessionId: 's-test',
      out,
      fetcher: tamperingHost('something else entirely'),
    });

    expect(assembled.problems.join('\n')).toContain('where its own manifest records');

    // The host's own entry stays in the merged manifest whatever happened to the file, so the
    // directory describes what was promised and step 1 says what is missing from it. Recording
    // only what arrived would have left a perfectly self-consistent directory and a VERIFIED run.
    const report = await verifyBundle(out, { anchor });
    expect(report.verdict).toBe('FAILED');
    expect(report.failures.join('\n')).toContain('spans/clinic.otlp.json is in the manifest and not in the bundle');
  });

  it('accepts the part a host does stand behind', async () => {
    const out = await mkdtemp(join(tmpdir(), 'cohort-assembled-'));
    const assembled = await assembleBundle({
      hosts: ['clinic.example'],
      sessionId: 's-test',
      out,
      fetcher: tamperingHost('the bytes this host stands behind'),
    });

    expect(assembled.problems).toEqual([]);
    expect(assembled.parts).toHaveLength(1);
  });
});
