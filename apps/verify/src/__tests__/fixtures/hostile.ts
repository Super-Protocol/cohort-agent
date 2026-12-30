import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BundleManifest, hashTree, MANIFEST_FILE } from '@cohort-agent/receipts';

/**
 * The bundles built to break the reader, in one place.
 *
 * `hostile-bundle.spec.ts` asks what `verify` concludes about them; `camera-form.spec.ts` asks what
 * the frame of that conclusion looks like. Two questions about the same input, so the input is
 * written once — a second copy of it would be two hostile bundles drifting apart under one name.
 */

/**
 * A bundle of exactly these files, with a manifest that is honest about them.
 *
 * The manifest is hashed from what was written, so step 1 has nothing to say and the step under
 * test is the one that gets the finding.
 */
export async function writeBundle(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cohort-hostile-'));
  for (const [key, contents] of Object.entries(files)) {
    const path = join(dir, ...key.split('/'));
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, contents, 'utf8');
  }
  const manifest: BundleManifest = {
    sessionId: 's-test',
    participants: [],
    startedAt: '2026-12-28T00:00:00.000Z',
    endedAt: '2026-12-28T00:00:10.000Z',
    files: await hashTree(dir),
  };
  await writeFile(join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return dir;
}

/** Three links, each naming the next as its parent: a walk with no memory never terminates. */
export const PASSPORT_RING: Record<string, string> = {
  'tokens/aaaaaaaaaaaaaaaa.jwt': `${unsignedPassport('aaaaaaaaaaaaaaaa', 'cccccccccccccccc')}\n`,
  'tokens/bbbbbbbbbbbbbbbb.jwt': `${unsignedPassport('bbbbbbbbbbbbbbbb', 'aaaaaaaaaaaaaaaa')}\n`,
  'tokens/cccccccccccccccc.jwt': `${unsignedPassport('cccccccccccccccc', 'bbbbbbbbbbbbbbbb')}\n`,
};

/** One span whose start time is not a number, which the session window used to throw over. */
export const UNREADABLE_TIMESTAMP: Record<string, string> = {
  'spans/clinic.otlp.json': JSON.stringify({
    resourceSpans: [
      {
        resource: { attributes: [] },
        scopeSpans: [
          {
            scope: { name: 'cohort-agent' },
            spans: [{ spanId: 'a'.repeat(16), name: 'handshake.outcome', startTimeUnixNano: 'not-a-number' }],
          },
        ],
      },
    ],
  }),
};

/** An unsigned passport with valid claims. Step 6 reads the chain shape before any signature. */
export function unsignedPassport(jti: string, parentJti: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'cohort-passport+jwt', kid: 'k' }), 'utf8').toString(
    'base64url',
  );
  const claims = {
    iss: 'spiffe://clinic.example/cohort-agent/node/45ef61b52212/i-01',
    sub: 'spiffe://pharma.example/cohort-agent/node/45ef61b52212/i-01',
    aud: 'spiffe://lab-a.example/cohort-agent/node/45ef61b52212/i-01',
    iat: 1,
    exp: 2,
    jti,
    cnf: { jkt: 'a'.repeat(43) },
    task: { id: '0'.repeat(16), purpose: 'cohort-feasibility', depth: 1, parentJti },
    scope: {
      attributeClasses: ['dx.c50'],
      outputKinds: ['range'],
      kMin: 10,
      kMax: 20,
      roundingWidthMin: 20,
      notAfter: '2026-12-28T00:10:00.000Z',
    },
    policy: { hash: `sha256/${'b'.repeat(43)}`, signer: 'officer' },
    exchange: { hash: `sha256/${'c'.repeat(43)}` },
    act: { sub: 'spiffe://clinic.example/cohort-agent/node/45ef61b52212/i-01' },
  };
  return `${header}.${Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')}.signature`;
}
