import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE, Bundle } from '../verify/bundle.js';
import { type LoadedTrust, loadTrustSections, type TrustLoad, trustInForceAt } from '../verify/trust.js';
import {
  APPLIED_DIGEST,
  AT,
  CLINIC_HOST,
  FIRST_DIGEST,
  ORGANIZATION,
  rehash,
  SECOND_APPLIED_DIGEST,
  SECOND_DIGEST,
  type SupersededTrust,
  writeSupersededTrust,
} from './fixtures/superseded-trust.js';

/**
 * A session whose receipts predate a re-signing of the pack (SUP-1458).
 *
 * Found on the live `0.2.5` recording stand: `verify --from <the five> --session
 * s-cohort` was NOT VERIFIED with ten failures and never reached a single
 * signature, over five nodes that had done nothing wrong. The opening act every
 * node runs at start-up is one store, re-opened at every start, and the rollout's
 * second pass re-signs the pack under it — so its officer-signed section is the
 * first pack's and the chain it publishes begins at the second. Since SUP-1452
 * `verify` compares the two, and the comparison could only fail.
 *
 * Both sections are real and both are correct about their own moment. What the
 * node now publishes is the whole history — the chain it superseded, with the
 * section of each of its generations — and what `verify` does with it is match the
 * archived section against **any** chain the node has published rather than
 * against the chain in force alone, and judge each exchange against the generation
 * that was in force when it happened.
 */
describe('a session whose store outlived a re-signing of the pack', () => {
  let fixture: SupersededTrust;
  const copies: string[] = [];

  beforeAll(async () => {
    fixture = await writeSupersededTrust();
  });

  afterAll(async () => {
    await Promise.all([fixture?.dir, ...copies].map((dir) => rm(dir, { recursive: true, force: true })));
  });

  const loadOf = async (dir: string): Promise<TrustLoad> => {
    const [loaded] = await loadTrustSections(await Bundle.open(dir));
    if (loaded === undefined) throw new Error('the fixture carries no trust section at all');
    return loaded;
  };

  const load = async (dir: string): Promise<LoadedTrust> => {
    const loaded = await loadOf(dir);
    if (!loaded.ok) throw new Error(`the fixture's trust section does not load: ${loaded.reason}`);
    return loaded.trust;
  };

  /** A copy of the bundle with one edit, re-hashed into its own manifest. */
  const edited = async (prefix: string, edit: (dir: string) => Promise<void>): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    copies.push(dir);
    await cp(fixture.dir, dir, { recursive: true });
    await edit(dir);
    await rehash(dir);
    return dir;
  };

  /** The chain document of a copy, read and written back. */
  const editChain = async (dir: string, edit: (document: ChainDocument) => void): Promise<void> => {
    const path = join(dir, ...BUNDLE.trustProvenance(ORGANIZATION).split('/'));
    const document = JSON.parse(await readFile(path, 'utf8')) as ChainDocument;
    edit(document);
    await writeFile(path, `${JSON.stringify(document)}\n`, 'utf8');
  };

  it('loads, where the archived section anchors a chain the node superseded and not the one in force', async () => {
    const trust = await load(fixture.dir);

    // The section in force at the end of the session is the second lifetime's
    // applied generation, and nothing is missing: its section is published inline.
    expect(trust.applied).toMatchObject({ generation: 1, trustHash: fixture.secondAppliedHash });
    expect(trust.incomplete).toBeUndefined();
    expect(trust.approvedDigests.map((entry) => entry.digest)).toEqual([SECOND_DIGEST, SECOND_APPLIED_DIGEST]);
    // And the load says, in so many words, that the bundle's own officer section
    // is the earlier pack's.
    expect(trust.reanchored).toMatchObject({ supersededAt: AT.supersededAt });
    expect(trust.reanchored?.officer.kid).toBe(fixture.officerKid);
  });

  it('accounts for every version either lifetime approved, across the re-anchoring', async () => {
    const trust = await load(fixture.dir);

    expect(trust.approvedEver.map((entry) => entry.digest).sort()).toEqual(
      [FIRST_DIGEST, APPLIED_DIGEST, SECOND_DIGEST, SECOND_APPLIED_DIGEST].sort(),
    );
  });

  it('judges an exchange against the generation in force when it happened, not at the end of the session', async () => {
    const trust = await load(fixture.dir);

    expect(trust.generations?.map((entry) => entry.trustHash)).toEqual([
      fixture.firstAnchorHash,
      fixture.firstAppliedHash,
      fixture.secondAnchorHash,
      fixture.secondAppliedHash,
    ]);

    /* An exchange from the first lifetime, admitted under a version only the
       officer's apply of **that** lifetime approved. Held to the list in force at
       the end of the session it would read as `digest.not-approved` over a node
       that acted correctly — which is the verdict the stand produced. */
    const duringFirst = trustInForceAt(trust, Date.parse(AT.firstApplied) + 60_000);
    expect(duringFirst?.trustHash).toBe(fixture.firstAppliedHash);
    expect(duringFirst?.store?.approvedDigests(CLINIC_HOST, 'api-6d36444')).toContain(APPLIED_DIGEST);

    // And one from the second lifetime, against the list that was in force then.
    const duringSecond = trustInForceAt(trust, Date.parse(AT.secondApplied) + 60_000);
    expect(duringSecond?.trustHash).toBe(fixture.secondAppliedHash);
    expect(duringSecond?.store?.approvedDigests(CLINIC_HOST, 'api-6d36444')).toContain(SECOND_APPLIED_DIGEST);
    expect(duringSecond?.store?.approvedDigests(CLINIC_HOST, 'api-6d36444')).not.toContain(APPLIED_DIGEST);
  });

  it('refuses a bundle whose officer-signed section anchors none of the chains it publishes', async () => {
    const dir = await edited('cohort-verify-superseded-unanchored-', async (copy) => {
      /* A third pack of the same organization, signed by the same officer, that
         neither chain was ever anchored at. Every signature in the bundle still
         verifies; what is gone is the one thing that stops a published history
         being a node agreeing with itself — one of its chains being anchored at
         the section the trust anchor pins. */
      await writeFile(
        join(copy, ...BUNDLE.approvedDigests(ORGANIZATION).split('/')),
        fixture.unrelatedPackJson,
        'utf8',
      );
    });

    const loaded = await loadOf(dir);

    expect(loaded.ok).toBe(false);
    expect(loaded.ok === false ? loaded.reason : '').toMatch(/none of them is anchored at/);
  });

  it('refuses a chain whose published generation 0 is not the one its own records name', async () => {
    const dir = await edited('cohort-verify-superseded-moved-anchor-', async (copy) => {
      await editChain(copy, (document) => {
        for (const epoch of document.superseded ?? []) {
          const anchor = epoch.sections.find((section) => section.generation === 0);
          if (anchor !== undefined) anchor.trustHash = `sha256/${'z'.repeat(43)}`;
        }
      });
    });

    const loaded = await loadOf(dir);

    expect(loaded.ok).toBe(false);
    expect(loaded.ok === false ? loaded.reason : '').toMatch(/starts at generation 0 over/);
  });

  it('refuses a broken link inside the chain the pack superseded', async () => {
    const dir = await edited('cohort-verify-superseded-broken-', async (copy) => {
      await editChain(copy, (document) => {
        const epoch = document.superseded?.[0];
        const link = epoch?.records[1];
        if (link !== undefined) link.record.previousHash = `sha256/${'y'.repeat(43)}`;
      });
    });

    const loaded = await loadOf(dir);

    expect(loaded.ok).toBe(false);
    // A superseded chain is held to what the chain in force is held to: it is a
    // document this node publishes and vouches for.
    expect(loaded.ok === false ? loaded.reason : '').toMatch(/does not verify|follows sha256/);
  });

  it('refuses a published section that does not canonicalise to what its own chain records', async () => {
    const dir = await edited('cohort-verify-superseded-widened-', async (copy) => {
      await editChain(copy, (document) => {
        const section = document.superseded?.[0]?.sections.find((entry) => entry.generation === 1);
        section?.trust.approvedDigests.push({
          hostname: 'lab-d.example',
          cloudBuild: 'api-6d36444',
          listingVersion: 'v0.2.9',
          digest: '9'.repeat(64),
        });
      });
    });

    const loaded = await loadOf(dir);

    expect(loaded.ok).toBe(false);
    expect(loaded.ok === false ? loaded.reason : '').toMatch(/canonicalises to/);
  });

  it('reports a generation the session ran under whose section is nowhere in the bundle, rather than passing it', async () => {
    const dir = await edited('cohort-verify-superseded-stripped-', async (copy) => {
      await editChain(copy, (document) => {
        document.sections = document.sections.filter((section) => section.generation !== 1);
      });
    });

    const trust = await load(dir);

    // Incomplete and not wrong: the list the session's digest decisions were taken
    // under is not here, so neither answer it would give may be reported
    // (SUP-1452's rule, unchanged).
    expect(trust.incomplete).toEqual({ generation: 1, key: BUNDLE.appliedTrust(ORGANIZATION, 1) });
    // The generation is still in the timeline and still has no store, so a step
    // resolving the trust in force at that instant is told nothing rather than the
    // wrong thing.
    expect(trustInForceAt(trust, Date.parse(AT.secondApplied) + 60_000)?.store).toBeUndefined();
  });

  it('refuses an archived applied-trust document that contradicts the chain it names', async () => {
    const dir = await edited('cohort-verify-superseded-archived-', async (copy) => {
      /* A file of an append-only bundle that disagrees with the chain is
         tampering, whichever lifetime it belongs to — reading the trust in force
         off the chains is not a reason to stop checking it. */
      const path = join(copy, ...BUNDLE.appliedTrust(ORGANIZATION, 1).split('/'));
      const document = JSON.parse(await readFile(path, 'utf8')) as {
        trust: { approvedDigests: unknown[] };
      };
      document.trust.approvedDigests.push({
        hostname: 'lab-d.example',
        cloudBuild: 'api-6d36444',
        listingVersion: 'v0.2.9',
        digest: '8'.repeat(64),
      });
      await writeFile(path, `${JSON.stringify(document)}\n`, 'utf8');
    });

    const loaded = await loadOf(dir);

    expect(loaded.ok).toBe(false);
    expect(loaded.ok === false ? loaded.reason : '').toMatch(/canonicalises to/);
  });
});

interface ChainDocument {
  records: { record: { previousHash?: string; trustHash: string } }[];
  sections: { generation: number; trustHash: string; trust: { approvedDigests: unknown[] } }[];
  superseded?: {
    records: { record: { previousHash?: string; trustHash: string } }[];
    sections: { generation: number; trustHash: string; trust: { approvedDigests: unknown[] } }[];
  }[];
}
