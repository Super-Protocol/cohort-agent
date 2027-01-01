import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE, Bundle } from '../verify/bundle.js';
import { type LoadedTrust, loadTrustSections } from '../verify/trust.js';
import {
  APPLIED_DIGEST,
  ORGANIZATION,
  PACK_DIGEST,
  rehash,
  type TrustInForce,
  without,
  writeTrustInForce,
} from './fixtures/trust-in-force.js';

/**
 * The trust a session was admitted under, against the trust its bundle carries
 * (ADR-010 §4.4, SUP-1452).
 *
 * An officer applies a generation from the console; a session opened after that
 * apply is admitted or refused by the generation in force. Its bundle therefore
 * has to carry that generation, and `verify` has to judge the exchange against
 * it — not against the officer pack's `trust.approvedDigests`, which is what a
 * bundle with only the pack's section in it leaves a reader holding.
 *
 * Three readings of one fixture, where generation 1 approves a version of the
 * Clinic the pack does not name at all:
 *
 *  1. The bundle as a node writes it — the generation in force is what the
 *     digest decisions are checked against, and the pack's own section is still
 *     there as the anchor.
 *  2. The same bundle with the applied section taken out — **incomplete**, which
 *     is the whole point. What it must not be is quietly checked against the pack,
 *     because the node never used the pack: a peer it admitted under generation 1
 *     would read as `digest.not-approved` and a peer generation 1 revoked would
 *     verify clean.
 *  3. A bundle with neither the section nor the chain — every recording made
 *     before the chain travelled in a session bundle, and it still reads exactly
 *     as it did.
 */
describe('the trust generation a session ran under', () => {
  let fixture: TrustInForce;
  const copies: string[] = [];

  beforeAll(async () => {
    fixture = await writeTrustInForce();
  });

  afterAll(async () => {
    await Promise.all([fixture?.dir, ...copies].map((dir) => rm(dir, { recursive: true, force: true })));
  });

  const load = async (dir: string): Promise<LoadedTrust> => {
    const [loaded] = await loadTrustSections(await Bundle.open(dir));
    if (loaded === undefined || !loaded.ok) {
      throw new Error(`the fixture's trust section does not load: ${loaded?.ok === false ? loaded.reason : 'absent'}`);
    }
    return loaded.trust;
  };

  /** A copy of the bundle with one file taken out, re-hashed into its own manifest. */
  const withoutFile = async (key: string): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-verify-trust-copy-'));
    copies.push(dir);
    await cp(fixture.dir, dir, { recursive: true });
    await without(dir, key);
    return dir;
  };

  it('is the section the digest decisions are checked against, not the officer pack’s', async () => {
    const trust = await load(fixture.dir);

    expect(trust.applied).toMatchObject({ generation: 1, trustHash: fixture.appliedHash });
    expect(trust.approvedDigests.map((entry) => entry.digest)).toEqual([PACK_DIGEST, APPLIED_DIGEST]);
    // Nothing is missing: the chain names generation 1 and the bundle archives it.
    expect(trust.incomplete).toBeUndefined();
    // And the officer's own section is still the anchor the chain was walked back
    // to — `officer` is the pack's key, never one of this node's.
    expect(trust.officer.kid).toBe(fixture.officerKid);
  });

  it('reports a bundle whose applied section was left out, rather than falling back to the pack', async () => {
    const dir = await withoutFile(BUNDLE.appliedTrust(ORGANIZATION, 1));

    const trust = await load(dir);

    expect(trust.incomplete).toEqual({ generation: 1, key: BUNDLE.appliedTrust(ORGANIZATION, 1) });
    /* The gap is named **as well as** the fall-back being visible: what is left
       here is generation 0, whose section is the officer's, so a reader told
       nothing would be checking the session's digest decisions against a list the
       node stopped using at 07:59:44. */
    expect(trust.approvedDigests.map((entry) => entry.digest)).toEqual([PACK_DIGEST]);
  });

  it('says nothing about a bundle that carries no chain at all, which is every older recording', async () => {
    const dir = await withoutFile(BUNDLE.trustProvenance(ORGANIZATION));

    const trust = await load(dir);

    // The applied generation is still read and still preferred: the chain inside
    // the applied document is what anchors it, and that has not moved.
    expect(trust.applied).toMatchObject({ generation: 1 });
    expect(trust.incomplete).toBeUndefined();
  });

  it('refuses a chain whose origin is not the section this organization’s officer signed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-verify-trust-reanchored-'));
    copies.push(dir);
    await cp(fixture.dir, dir, { recursive: true });
    /* The chain is read for the generation it names, so it is held to the bar the
       applied section's own copy is held to: a number out of an unchecked file is
       not a fact about what was in force. Here the anchor is moved and the applied
       section is taken out, which is the edit that would otherwise turn a reader's
       "this is incomplete" into a claim a forger chose. */
    const path = join(dir, ...BUNDLE.trustProvenance(ORGANIZATION).split('/'));
    const document = JSON.parse(await readFile(path, 'utf8')) as { records: { record: { trustHash: string } }[] };
    (document.records[0] as { record: { trustHash: string } }).record.trustHash = `sha256/${'z'.repeat(43)}`;
    await writeFile(path, `${JSON.stringify(document)}\n`, 'utf8');
    await rehash(dir);

    const [loaded] = await loadTrustSections(await Bundle.open(dir));

    expect(loaded?.ok).toBe(false);
    expect(loaded?.ok === false ? loaded.reason : '').toContain(
      `the officer-signed section of ${ORGANIZATION} is ${fixture.anchorHash}`,
    );
  });
});
