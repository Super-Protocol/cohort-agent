import type { Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EgressBypassError } from '../errors.js';
import * as egress from '../index.js';
import { assertSealed } from '../seal.js';
import type { SealedEnvelope } from '../types.js';

const here = dirname(fileURLToPath(import.meta.url));
const packageSrc = join(here, '..');
const workspace = join(here, '..', '..', '..', '..');

async function sources(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out-tsc') {
          continue;
        }
        await walk(path);
        continue;
      }
      if (entry.name.endsWith('.ts')) out.push(path);
    }
  };
  await walk(root);
  return out;
}

/**
 * ADR-004 decision 3 says the gateway is "the only path from `node` to the network", and the
 * issue's acceptance criterion is that this holds at the module level rather than by convention.
 * Three things make it true, and each is checked here.
 */
describe('the egress gateway has no bypass', () => {
  it('exports nothing that can send', () => {
    // A new export is a deliberate act: adding one to this package means updating this list, and
    // a raw sender would have to be justified here first.
    expect(Object.keys(egress).sort()).toEqual(
      [
        'DEFAULT_LIMITS',
        'DEFAULT_SESSION_BUDGET',
        'DEFAULT_SHARE_ROUNDING_WIDTH',
        'EGRESS_RULES',
        'EgressBypassError',
        'createEgressGateway',
        'draftSchemaFor',
        'evaluateEgress',
        'messageHash',
        'remainingBudget',
        // The gateway's own rounding rule. `apps/node` writes the bucket of a count
        // into the `agent.conclusion` receipt beside the message (SUP-1248), and a
        // receipt that bucketed differently from the message would be worse than
        // no receipt — so the rule is exported rather than implemented twice.
        'roundCount',
        'toSets',
      ].sort(),
    );
  });

  it('contains no network or process I/O at all', async () => {
    const forbidden = [
      'node:http',
      'node:https',
      'node:net',
      'node:tls',
      'node:dgram',
      'node:child_process',
      'node:worker_threads',
      'node:fs',
      'undici',
      'axios',
      'node-fetch',
    ];
    const offenders: string[] = [];
    // `tsconfig.lib.json` excludes `src/__tests__`, so the shipped library is what this scans; the
    // test below is the file that names the forbidden modules in the first place.
    for (const file of (await sources(packageSrc)).filter((file) => !file.includes('__tests__'))) {
      const text = await readFile(file, 'utf8');
      for (const module of forbidden) {
        if (text.includes(`'${module}'`)) offenders.push(`${relative(packageSrc, file)} -> ${module}`);
      }
      if (/\bfetch\s*\(/.test(text)) offenders.push(`${relative(packageSrc, file)} -> fetch()`);
    }
    expect(offenders).toEqual([]);
  });

  it('is the only module in the workspace that holds the seal', async () => {
    const importers: string[] = [];
    for (const file of await sources(workspace)) {
      if (file.startsWith(join(packageSrc, 'seal'))) continue;
      const text = await readFile(file, 'utf8');
      if (/from '\.{1,2}\/(\.\.\/)*seal\.js'/.test(text) || text.includes("/seal.js'")) {
        importers.push(relative(workspace, file).split(sep).join('/'));
      }
    }
    expect(importers.sort()).toEqual([
      'packages/egress/src/__tests__/no-bypass.test.ts',
      'packages/egress/src/gateway.ts',
    ]);
  });

  it('refuses an envelope the rules did not produce', () => {
    const forged = { envelope: { parts: [] }, messageHash: 'x', schema: 'CohortResult' };
    expect(() => assertSealed(forged as unknown as SealedEnvelope)).toThrow(EgressBypassError);
    expect(() => assertSealed(null as unknown as SealedEnvelope)).toThrow(EgressBypassError);
  });
});
