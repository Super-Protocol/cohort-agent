import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BundleManifest, MANIFEST_FILE, sha256Hex } from '@cohort-agent/receipts';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import { assembleBundle, RECEIPTS_PATH } from '../verify/fetch.js';
import type { StepId, StepStatus } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';
import { archiveKeyOf, SESSION_ID, writeTwoLifetimes } from './fixtures/lifetimes.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
let anchor: TrustAnchor;

beforeAll(async () => {
  anchor = await loadTrustAnchor(join(repoRoot, 'policies'));
});

/**
 * A session store that has outlived the Pod that opened it (SUP-1430).
 *
 * The defect SUP-1417 measured on the recording stand: `s-cohort` is a persistent store seven Pod
 * lifetimes old, the identity and receipt keys are generated per process, and `identity.json`
 * published exactly one of each — so every span an earlier Pod signed was checked against a key
 * nobody publishes any more. 340 of that run's 357 failures were that one thing.
 *
 * The fixture is the smallest bundle that has the property: one deployment, two lifetimes, spans
 * signed by both, and a peer that observed the deployment once in each. The steps asserted on are
 * the three the keys are read by — the identity documents, the span signatures and the passport
 * chain — and every other step's findings are left alone, because this bundle deliberately
 * carries no evidence, no trust section and no Cedar.
 */
describe('a session whose store outlived the process that opened it', () => {
  const linesOf = async (dir: string, step: StepId, status: StepStatus): Promise<string[]> => {
    const report = await verifyBundle(dir, { anchor });
    const findings = report.steps.find((entry) => entry.id === step)?.findings ?? [];
    return findings.filter((finding) => finding.status === status).map((finding) => finding.line);
  };

  const failuresOf = (dir: string, step: StepId): Promise<string[]> => linesOf(dir, step, 'failed');
  const passesOf = (dir: string, step: StepId): Promise<string[]> => linesOf(dir, step, 'ok');

  it('checks every span against the receipt key of the lifetime that signed it', async () => {
    const bundle = await writeTwoLifetimes();

    expect(await failuresOf(bundle.dir, 'signatures')).toEqual([]);
    // The line says which keys carried it, because a reader of the frame is owed the fact that
    // this session spans more than one process: one key in force and one retired with a Pod.
    expect((await passesOf(bundle.dir, 'signatures')).join('\n')).toContain(
      `and 1 retired receipt key(s) of earlier process lifetimes (${bundle.first.keys.receipt.kid})`,
    );
  }, 30_000);

  it('is the defect when the earlier lifetime is not published: its spans cannot be checked', async () => {
    // The same store and the same spans, with a document that publishes only the key in force —
    // which is exactly what `main` built before this change.
    const bundle = await writeTwoLifetimes({ publishHistory: false });

    const failures = await failuresOf(bundle.dir, 'signatures');
    expect(failures.join('\n')).toContain('was signed by');
    expect(failures.join('\n')).toContain('a key identity.json does not list');
    expect(failures.join('\n')).toContain(bundle.first.keys.receipt.kid);
  }, 30_000);

  it('accepts a peer’s archive of the document the earlier lifetime served', async () => {
    const bundle = await writeTwoLifetimes();

    const passes = (await passesOf(bundle.dir, 'identity')).join('\n');
    expect(passes).toContain('an earlier process lifetime');
    expect(passes).toContain(await archiveKeyOf(bundle.first.document));
    // And the observation made in that lifetime resolves to the document it was made against,
    // rather than reading as a peer that observed something the bundle does not carry.
    expect(passes).toContain(`identity ${bundle.first.identityHash} attested by observation of lab-a`);
    expect(await failuresOf(bundle.dir, 'identity')).toEqual([]);
  }, 30_000);

  it('refuses an archived document signed by a key the host publishes nowhere', async () => {
    const bundle = await writeTwoLifetimes();
    // A document that verifies on its own terms and belongs to nobody: the file is a peer's
    // unsigned claim about another deployment, so what attributes it is the host's own published
    // key list and nothing else.
    const foreign = await writeTwoLifetimes();
    const key = await archiveKeyOf(bundle.first.document);
    await writeFile(
      join(bundle.dir, ...key.split('/')),
      await readFile(join(foreign.dir, ...(await archiveKeyOf(foreign.first.document)).split('/'))),
    );
    await rehash(bundle.dir);

    expect((await failuresOf(bundle.dir, 'identity')).join('\n')).toContain(
      'publishes neither in force nor as a retired per-process key',
    );
  }, 60_000);

  it('resolves a handshake proof and a passport signed in the lifetime that has ended', async () => {
    const bundle = await writeTwoLifetimes();

    const passes = (await passesOf(bundle.dir, 'passports')).join('\n');
    expect(passes).toContain(`with identity key ${bundle.first.keys.identity.kid} (retired with an earlier process`);
    // The passport's `iss` is the deployment's SVID, whose instance segment comes from the chart
    // and is therefore the same in both lifetimes — so what names the lifetime is the `kid`.
    expect(await failuresOf(bundle.dir, 'passports')).toEqual([]);
  }, 30_000);

  it('does not ask an unpresented chain of that lifetime for a proof nobody signed', async () => {
    // What the stand's `s-cohort` carries after a restart (SUP-1450): a passport bound to the
    // retired lifetime's identity key, minted for a leg the callee turned away before the prove
    // round, so there is no `HandshakeProve` of that key in this bundle or in any other. The
    // document publishes the key as retired and step 3 verifies that lifetime's spans against it —
    // the only thing missing is a proof the handshake never got as far as signing.
    const bundle = await writeTwoLifetimes({ handshakeProof: false });

    expect(await linesOf(bundle.dir, 'passports', 'missing')).toEqual([]);
    expect((await linesOf(bundle.dir, 'passports', 'not-proven')).join('\n')).toContain(
      `no stored HandshakeProve is signed by ${bundle.first.keys.identity.kid}`,
    );
    expect(await failuresOf(bundle.dir, 'passports')).toEqual([]);
  }, 30_000);
});

/**
 * Assembling the parts of a session older than its Pods (SUP-1430 item 3).
 *
 * What the recording stand's `verify --from` actually did: the Clinic publishes its current
 * `identity/clinic.json` and a peer's part carries a copy of the same path from a Pod that is
 * gone. The merge had no rule for that, so whichever host was read first won — and when it was
 * the peer, the Clinic's own document, its trust section and the roots that section pins went with
 * it (SUP-1417).
 */
describe('assembling one host’s identity document from several parts', () => {
  const CURRENT = '{"hostname":"clinic.example","instance":"i-01","issuedAt":"2026-12-28T08:00:00.000Z"}\n';
  const STALE = '{"hostname":"clinic.example","instance":"i-01","issuedAt":"2026-12-20T09:00:00.000Z"}\n';

  /** Two hosts: the Clinic, and a peer whose part carries a copy of the Clinic's document. */
  const hosts = (served: Record<string, { participants: string[]; files: Record<string, string> }>): typeof fetch =>
    (async (input) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      const host = url.hostname;
      const part = served[host];
      if (part === undefined) return new Response('', { status: 404 });
      const path = url.pathname.slice(`${RECEIPTS_PATH}/${SESSION_ID}/`.length);
      if (path === MANIFEST_FILE) {
        const manifest: BundleManifest = {
          sessionId: SESSION_ID,
          participants: part.participants,
          startedAt: '2026-12-20T09:00:00.000Z',
          endedAt: '2026-12-28T08:30:00.000Z',
          files: Object.fromEntries(Object.entries(part.files).map(([key, body]) => [key, sha256Hex(body)])),
        };
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      const body = part.files[path];
      return body === undefined ? new Response('', { status: 404 }) : new Response(body, { status: 200 });
    }) as typeof fetch;

  const clinic = { participants: ['clinic'], files: { 'identity/clinic.json': CURRENT } };
  const peer = { participants: ['lab-a'], files: { 'identity/clinic.json': STALE } };

  it.each([
    ['the peer first', ['lab-a.example', 'clinic.example']],
    ['the Clinic first', ['clinic.example', 'lab-a.example']],
  ])('keeps the document the deployment itself publishes, whichever host is read — %s', async (_label, order) => {
    const out = await mkdtemp(join(tmpdir(), 'cohort-assembled-'));
    const assembled = await assembleBundle({
      hosts: order,
      sessionId: SESSION_ID,
      out,
      fetcher: hosts({ 'clinic.example': clinic, 'lab-a.example': peer }),
    });

    // No finding: an archive of an earlier lifetime is a thing a bundle out of a persistent store
    // is expected to carry, not a merge nobody can resolve.
    expect(assembled.problems).toEqual([]);
    expect(await readFile(join(out, 'identity', 'clinic.json'), 'utf8')).toBe(CURRENT);
    // And the merged manifest names the bytes that are on disk, or step 1 would report the
    // directory as not matching it.
    const manifest = JSON.parse(await readFile(join(out, MANIFEST_FILE), 'utf8')) as BundleManifest;
    expect(manifest.files['identity/clinic.json']).toBe(sha256Hex(CURRENT));
  });

  it('still refuses two hosts that both claim to be the organization', async () => {
    const out = await mkdtemp(join(tmpdir(), 'cohort-assembled-'));
    const assembled = await assembleBundle({
      hosts: ['clinic.example', 'clinic-two.example'],
      sessionId: SESSION_ID,
      out,
      fetcher: hosts({
        'clinic.example': clinic,
        // Two deployments under one organization name is not a lifetime, and the merge has no
        // answer for it any more than it ever did.
        'clinic-two.example': { participants: ['clinic'], files: { 'identity/clinic.json': STALE } },
      }),
    });

    expect(assembled.problems.join('\n')).toContain('is published by more than one host with different bytes');
  });

  it('still refuses two peers that disagree about a document neither of them owns', async () => {
    const out = await mkdtemp(join(tmpdir(), 'cohort-assembled-'));
    const assembled = await assembleBundle({
      hosts: ['lab-a.example', 'lab-b.example'],
      sessionId: SESSION_ID,
      out,
      fetcher: hosts({
        'lab-a.example': peer,
        'lab-b.example': { participants: ['lab-b'], files: { 'identity/clinic.json': CURRENT } },
      }),
    });

    expect(assembled.problems.join('\n')).toContain('is published by more than one host with different bytes');
  });
});

/** The manifest over what is on disk now, for a suite that edited a file after it was written. */
async function rehash(dir: string): Promise<void> {
  const { hashTree } = await import('@cohort-agent/receipts');
  const manifest = JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8')) as BundleManifest;
  await writeFile(
    join(dir, MANIFEST_FILE),
    `${JSON.stringify({ ...manifest, files: await hashTree(dir) }, null, 2)}\n`,
    'utf8',
  );
}
