import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BundleManifest, hashTree, MANIFEST_FILE, sha256Hex } from '@cohort-agent/receipts';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import {
  CAMERA_COLUMNS,
  DisplayNames,
  digestHandle,
  evidenceLine,
  exchangesLine,
  handle,
  nodesLine,
  widthOf,
} from '../verify/brief.js';
import { Bundle, isSafeBundleKey } from '../verify/bundle.js';
import { linesOf, renderJson, renderText } from '../verify/render.js';
import { EXIT_CODES, reportOf, STEP_IDS, StepRecorder } from '../verify/report.js';
import type { LoadedTrust } from '../verify/trust.js';
import { verifyBundle } from '../verify/verify.js';
import { verifyCommand } from '../verify-command.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
let anchor: TrustAnchor;

beforeAll(async () => {
  anchor = await loadTrustAnchor(join(repoRoot, 'policies'));
});

/**
 * The parts of `verify` that do not need a session: what a report says, how it is printed, and what
 * the command does with a directory that is not a bundle.
 *
 * The end-to-end suite checks the ten steps against a real session; these check the shape of the
 * answer, because the demo dashboard streams it as classified lines and the exit code is what a CI
 * job and a `verify … && echo ok` read (SUP-1245, ADR-007 item 3).
 */
describe('the verify report', () => {
  const report = (findings: (step: StepRecorder) => void) => {
    const step = new StepRecorder(1, 'manifest', 'manifest covers every file');
    findings(step);
    return reportOf({
      bundleDir: '/tmp/bundle',
      sessionId: 's-test',
      participants: ['clinic', 'pharma'],
      startedAt: '2026-12-28T00:00:00.000Z',
      endedAt: '2026-12-28T00:00:10.000Z',
      spans: 41,
      mode: 'offline',
      trustAnchor: '/repo/policies',
      steps: [step.result()],
      elapsedMs: 900,
    });
  };

  it('is VERIFIED only when every required part is there and the rest is network', () => {
    const verified = report((step) => {
      step.headline('manifest covers 3 file(s) of session s-test');
      step.notProven('root quote for recording-cloud-1: not re-checked');
    });

    // A clause that needs a network is printed and does not move the verdict: saying NOT VERIFIED
    // for it would be claiming the clause was refuted.
    expect(verified.verdict).toBe('VERIFIED');
    expect(verified.notProven).toEqual(['root quote for recording-cloud-1: not re-checked']);
    expect(verified.missing).toEqual([]);
    expect(verified.failures).toEqual([]);
    expect(EXIT_CODES[verified.verdict]).toBe(0);
  });

  it('is INCOMPLETE when a part the bundle had to carry is not there', () => {
    const incomplete = report((step) => {
      step.headline('manifest covers 3 file(s) of session s-test');
      step.missing('clinic: identity/clinic.json is not in the bundle');
    });

    // Nothing was refuted, and the evidence for what the bundle claims was left out. Different
    // accusation from a tampered bundle, so a different word and a different nonzero code.
    expect(incomplete.verdict).toBe('INCOMPLETE');
    expect(incomplete.missing).toHaveLength(1);
    expect(EXIT_CODES[incomplete.verdict]).toBe(3);
  });

  it('is FAILED as soon as one check ran and did not hold, missing parts or not', () => {
    const failed = report((step) => {
      step.missing('clinic: identity/clinic.json is not in the bundle');
      step.fail('spans/clinic.otlp.json hashes to beef, where the manifest records cafe');
    });

    expect(failed.verdict).toBe('FAILED');
    expect(failed.failures).toHaveLength(1);
    expect(failed.missing).toHaveLength(1);
    expect(EXIT_CODES[failed.verdict]).toBe(1);
  });

  it('prints the verdict first, with a mark on every line', () => {
    const text = renderText(
      report((step) => {
        step.headline('manifest covers 3 file(s) of session s-test');
        step.notProven('root quote for recording-cloud-1: not re-checked');
      }),
    );

    const lines = text.trimEnd().split('\n');
    expect(lines[0]).toBe('VERIFIED');
    expect(lines[1]).toBe('✓ manifest covers 3 file(s) of session s-test');
    expect(lines[2]).toBe('! root quote for recording-cloud-1: not re-checked');
    // The anchor is named rather than pathed on camera: `policies/` is what a reader can clone.
    expect(lines.at(-1)).toBe('  2 nodes, 41 spans, offline re-check against policies/, 0.9 s');
    expect(
      renderText(
        report((step) => step.pass('a detail')),
        { verbose: true },
      ),
    ).toContain('offline re-check against /repo/policies');
  });

  it('marks a missing part like a failure and says which kind in the verdict', () => {
    const lines = linesOf(report((step) => step.missing('clinic: identity/clinic.json is not in the bundle')));

    // Three marks, four statuses: `×` is "something is wrong with this bundle" and `!` is "this was
    // not checked", so a reader never has to tell a missing part from an unreached clause by colour.
    // The verdict is not a check: the headline's weight, no mark, and a tone of its own.
    expect(lines[0]).toEqual({ kind: 'headline', tone: 'warn', text: 'INCOMPLETE — 1 required part missing' });
    expect(lines[1]).toEqual({ kind: 'fail', text: 'clinic: identity/clinic.json is not in the bundle' });
  });

  it('keeps every failure and every missing part in the short form, and drops only passes', () => {
    const mixed = report((step) => {
      step.pass('a detail the closing scene does not need');
      step.fail('something that did not hold');
      step.missing('something the bundle left out');
      step.notProven('something that could not be checked');
    });

    expect(linesOf(mixed).map((line) => line.text)).toEqual([
      'NOT VERIFIED',
      'something that did not hold',
      'something the bundle left out',
      'something that could not be checked',
      expect.stringContaining('offline re-check'),
    ]);
    expect(linesOf(mixed, { verbose: true }).map((line) => line.text)).toContain(
      'a detail the closing scene does not need',
    );
  });

  /**
   * The two forms of one transcript (SUP-1287).
   *
   * A step may write a second, shorter wording for the frame, and a family of findings may say its
   * reason once with a count. What the default form must never do is lose a claim: the tests below
   * are the two directions of that — the camera wording replaces the line, and `--verbose` still
   * carries the line it replaced.
   */
  describe('the camera wording', () => {
    it('replaces the line in the default form and keeps it in --verbose', () => {
      const transcript = report((step) => {
        step.headline(
          'clinic (clinic.test): evidence 45ef61b52212ab… approved by pharma',
          undefined,
          'Clinic  digest 45ef61b52212',
        );
        step.notProven('root quote for cloud-1: cert chain revocation needs Intel collateral', undefined, false);
        step.notProven('root quote for cloud-2: cert chain revocation needs Intel collateral', undefined, false);
        step.notProven('Root TCB status and revocation: not proven offline, 2 roots');
      });

      expect(linesOf(transcript).map((line) => line.text)).toEqual([
        'VERIFIED',
        'Clinic  digest 45ef61b52212',
        'Root TCB status and revocation: not proven offline, 2 roots',
        expect.stringContaining('offline re-check'),
      ]);
      const verbose = linesOf(transcript, { verbose: true }).map((line) => line.text);
      expect(verbose).toContain('clinic (clinic.test): evidence 45ef61b52212ab… approved by pharma');
      expect(verbose.filter((line) => line.startsWith('root quote for'))).toHaveLength(2);
      // Both forms carry the reason and the count: `brief: false` folds a line, never a claim.
      expect(transcript.notProven).toHaveLength(3);
    });

    it('reads what is wrong first and what was not reached last', () => {
      const transcript = report((step) => {
        step.notProven('a clause this run could not reach');
        step.headline('a fact the scene is about');
        step.fail('something that did not hold');
        step.missing('something the bundle left out');
      });

      expect(linesOf(transcript).map((line) => `${line.kind}:${line.text}`)).toEqual([
        'headline:NOT VERIFIED',
        'fail:something that did not hold',
        'fail:something the bundle left out',
        'ok:a fact the scene is about',
        'warn:a clause this run could not reach',
        expect.stringContaining('dim:'),
      ]);
      // `--verbose` is a transcript of the run and stays in the order the steps ran.
      expect(linesOf(transcript, { verbose: true })[1]?.text).toBe('a clause this run could not reach');
    });

    it('wraps the default form to the frame, with the mark keeping its column', () => {
      const long = `a line about ${'x'.repeat(60)} and ${'y'.repeat(40)} as well`;
      const lines = renderText(
        report((step) => step.fail(long)),
        { columns: 100 },
      )
        .trimEnd()
        .split('\n');

      expect(lines[1]?.startsWith('× a line about')).toBe(true);
      // Broken between words, so the next word would not have fitted: nothing is cut mid-value.
      expect(lines[1]?.endsWith('and')).toBe(true);
      expect(lines[2]?.startsWith('  yyy')).toBe(true);
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(100);
      // A terminal narrower than the frame is honoured; a wider one is not, because the frame is 100.
      expect(
        renderText(
          report((step) => step.fail(long)),
          { columns: 400 },
        ),
      ).toBe(
        renderText(
          report((step) => step.fail(long)),
          { columns: 100 },
        ),
      );
      // `--verbose` is not wrapped: its lines carry values a reader is copying out.
      expect(
        renderText(
          report((step) => step.fail(long)),
          { verbose: true },
        ).split('\n')[1],
      ).toBe(`× ${long}`);
    });

    /**
     * A failure in the camera vocabulary too (SUP-1289).
     *
     * SUP-1287 gave `headline` and `notProven` a second wording and left `fail` and `missing`
     * printing the one they had, which is how `× clinic: span 5349c6569a475bfe …` reached a frame
     * where every other line said `Clinic` and shortened a digest to twelve characters.
     */
    it('gives a failure and a missing part the same second wording, and keeps the first', () => {
      const transcript = report((step) => {
        step.fail(
          'clinic: span 5349c6569a475bfe (handshake.outcome): signature verification failed',
          undefined,
          'Clinic: span 5349c656 (handshake.outcome): signature verification failed',
        );
        step.missing(
          'clinic: evidence/clinic.bundle.json is not in the bundle',
          undefined,
          'Clinic: no archived Deployment Evidence of it travels in this bundle',
        );
      });

      expect(linesOf(transcript).map((line) => line.text)).toEqual([
        'NOT VERIFIED',
        'Clinic: span 5349c656 (handshake.outcome): signature verification failed',
        'Clinic: no archived Deployment Evidence of it travels in this bundle',
        expect.stringContaining('offline re-check'),
      ]);
      // Every value in full, for the reader who is checking a bundle rather than watching a film.
      expect(renderText(transcript, { verbose: true })).toContain('span 5349c6569a475bfe');
      expect(transcript.failures).toHaveLength(1);
      expect(transcript.missing).toHaveLength(1);
    });

    /**
     * One sentence, said once.
     *
     * A swapped policy set refuses every decision of the organization it belongs to — eleven of them
     * in the end-to-end bundle — and each is its own finding, with its own probe and its own exchange
     * hash. On a frame they are one claim, and a failure is never folded into somebody else's
     * sentence, so the repeated wording is what collapses rather than the findings.
     */
    it('says a repeated camera wording once and keeps every finding behind it', () => {
      const transcript = report((step) => {
        for (const probe of ['requester:0', 'requester:1', 'responder:0']) {
          step.missing(
            `clinic ${probe}: no archived policy set of clinic, so its decision cannot be replayed`,
            undefined,
            'Clinic: no archived policy set of it travels in the bundle',
          );
        }
      });

      expect(linesOf(transcript).map((line) => line.text)).toEqual([
        'INCOMPLETE — 3 required parts missing',
        'Clinic: no archived policy set of it travels in the bundle',
        expect.stringContaining('offline re-check'),
      ]);
      // The count the headline reports, and the three probes, are both still there.
      expect(transcript.missing).toHaveLength(3);
      expect(linesOf(transcript, { verbose: true }).filter((line) => line.kind === 'fail')).toHaveLength(3);
    });

    /**
     * What gives way when a hostile bundle has more to say than a frame holds (SUP-1289).
     *
     * Never a `×` and never a `!`: a reader of a NOT VERIFIED frame came for what is wrong and for
     * what this run could not reach. The passes give way, and the frame says how many and where to
     * read them — `SceneFrame` hides what does not fit without saying so, and a frame that quietly
     * lost three lines to CSS is a frame nobody can check.
     */
    it('abridges the passes rather than the failures when the frame runs out', () => {
      const transcript = report((step) => {
        step.fail('something that did not hold');
        step.notProven('a clause this run could not reach');
        for (let index = 0; index < 30; index += 1) step.headline(`a fact the scene is about, number ${index}`);
      });

      const lines = linesOf(transcript);
      expect(lines).toHaveLength(24);
      expect(lines.map((line) => line.kind).filter((kind) => kind === 'fail')).toEqual(['fail']);
      expect(lines.map((line) => line.kind).filter((kind) => kind === 'warn')).toEqual(['warn']);
      expect(lines.at(-4)?.text).toBe('a fact the scene is about, number 18');
      // "and", because this line's job is to say the block above it is cut rather than to make an
      // aside about a count; `dim` and unmarked, because a `✓` would claim the passes it stands in
      // for (Design Engineer, review of PR #37).
      expect(lines.at(-3)).toEqual({ kind: 'dim', text: 'and 11 more passing checks; --verbose prints them' });
      // The verdict, the failure, the unreached clause and the closing summary all survive.
      expect(lines.at(-2)?.text).toBe('a clause this run could not reach');
      // `--verbose` prints all thirty-two findings and is not held to a frame at all.
      expect(linesOf(transcript, { verbose: true })).toHaveLength(34);
    });

    /**
     * Which passes give way first, which is a claim about what a frame invites a reader to conclude
     * (SUP-1290).
     *
     * The pass block is two kinds of line. A **single claim** — the pinned roots, the span
     * signatures, Cedar, the passports, the PSI hash — is already a count and a whole category of
     * check. An **enumeration** is a set of instances, where the instances are cheap and the set is
     * the information. Cutting an enumeration from the end turns a partial list into what reads as a
     * complete one: four of the Clinic's seven exchanges, every one of them Clinic sending, and a
     * sceptic concludes the return direction was never checked off a frame where it holds.
     *
     * So an enumeration folds whole, to its own count, before any single claim gives way: the
     * exchanges first, then the nodes, and the counted line only after both.
     */
    describe('the fold order, when a frame cannot hold the passes', () => {
      /** The pass block in step order: the nodes, the single claims, then the exchanges. */
      const block = (singles: number) =>
        report((step) => {
          step.fail('something that did not hold');
          step.notProven('a clause this run could not reach');
          for (const node of ['Clinic', 'Lab A', 'Lab B', 'Pharma']) {
            step.headline(`${node}: evidence approved`, undefined, `${node}  hardware-bound signer`, 'nodes');
          }
          step.collapse('nodes', '4 nodes, hardware-bound signers, one digest 45ef61b52212');
          for (let index = 0; index < singles; index += 1) step.headline(`a whole category of check ${index}`);
          for (let index = 0; index < 7; index += 1) {
            step.headline(`exchange ${index} in full`, undefined, `Clinic -> Peer ${index}  ADMITTED`, 'exchanges');
          }
          step.collapse('exchanges', '7 exchanges replayed: 4 ADMITTED, 2 DECLINED, 1 BLOCKED');
        });
      const texts = (singles: number) => linesOf(block(singles)).map((line) => line.text);

      it('leaves both enumerations alone while the frame holds them', () => {
        // 4 + 8 + 7 = 19 passes against the 20 a frame with one failure and one unreached clause
        // leaves: nothing has to give, so nothing does.
        const lines = texts(8);
        expect(lines).toContain('Clinic -> Peer 0  ADMITTED');
        expect(lines).toContain('Clinic  hardware-bound signer');
        expect(lines.filter((line) => line.startsWith('and '))).toEqual([]);
      });

      it('folds the exchanges first, and only the exchanges', () => {
        const lines = texts(12);
        expect(lines).toContain('7 exchanges replayed: 4 ADMITTED, 2 DECLINED, 1 BLOCKED');
        expect(lines.filter((line) => line.startsWith('Clinic -> Peer'))).toEqual([]);
        // The nodes are still enumerated, and no single claim has given way.
        expect(lines).toContain('Clinic  hardware-bound signer');
        expect(lines).toContain('Pharma  hardware-bound signer');
        for (let index = 0; index < 12; index += 1) expect(lines).toContain(`a whole category of check ${index}`);
        expect(lines.filter((line) => line.startsWith('and '))).toEqual([]);
      });

      it('folds the nodes next, before any single claim gives way', () => {
        const lines = texts(18);
        expect(lines).toContain('7 exchanges replayed: 4 ADMITTED, 2 DECLINED, 1 BLOCKED');
        expect(lines).toContain('4 nodes, hardware-bound signers, one digest 45ef61b52212');
        expect(lines.filter((line) => line.startsWith('Lab A'))).toEqual([]);
        for (let index = 0; index < 18; index += 1) expect(lines).toContain(`a whole category of check ${index}`);
        expect(lines.filter((line) => line.startsWith('and '))).toEqual([]);
      });

      it('counts what it drops only once both have folded, and counts the checks not the lines', () => {
        const lines = texts(22);
        // Both folds have happened and the frame still overruns, so the counted line appears — by
        // which point it is dropping whole categories of check, which is the case it exists for.
        expect(lines).toContain('4 nodes, hardware-bound signers, one digest 45ef61b52212');
        expect(lines).toContain('and 11 more passing checks; --verbose prints them');
        // Eleven, not five: the four single claims that fell off, plus the seven exchanges behind
        // the collapsed line that fell off with them. A line that speaks for seven counts as seven.
        expect(lines.filter((line) => line.startsWith('a whole category of check'))).toHaveLength(18);
        expect(lines).not.toContain('7 exchanges replayed: 4 ADMITTED, 2 DECLINED, 1 BLOCKED');
        expect(linesOf(block(22))).toHaveLength(24);
      });

      it('never leaves part of an enumeration on the frame, at any size', () => {
        // The property the fold exists for, swept rather than sampled: a frame shows seven
        // exchanges or none of them, four nodes or none of them. Four of seven is the frame that
        // invites the wrong reading, and there is no size at which it is the frame a reader gets.
        for (let singles = 0; singles <= 40; singles += 1) {
          const lines = texts(singles);
          const pairs = lines.filter((line) => line.includes(' -> Peer '));
          expect([0, 7], `${singles} single claims`).toContain(pairs.length);
          const nodes = lines.filter((line) => line.endsWith('hardware-bound signer'));
          expect([0, 4], `${singles} single claims`).toContain(nodes.length);
        }
      });

      it('never folds a single claim: it is printed in full or counted, never summarised', () => {
        // A single claim has no collapsed form to fold to, and nothing invents one for it: on every
        // frame it either stands as the category it is or it is behind the counted line.
        for (let singles = 0; singles <= 40; singles += 1) {
          const lines = texts(singles);
          const printed = lines.filter((line) => line.startsWith('a whole category of check'));
          // Printed in full, every one of them — never shortened into a count of its own.
          for (const line of printed) expect(line).toMatch(/^a whole category of check \d+$/);
          // And where one did not fit, the counted line is there to say so.
          if (printed.length < singles) expect(lines.filter((line) => line.startsWith('and '))).toHaveLength(1);
        }
      });

      it('leaves an enumeration of one as the line it already is', () => {
        const single = report((step) => {
          for (let index = 0; index < 30; index += 1) step.headline(`a whole category of check ${index}`);
          step.headline('the one exchange in full', undefined, 'Clinic -> Pharma  ADMITTED', 'exchanges');
          step.collapse('exchanges', '1 exchange replayed: 1 ADMITTED');
        });

        // `1 exchange replayed: 1 ADMITTED` says less than the exchange does and saves no line, so
        // the fold does not happen and the counted line is what gives way instead.
        expect(linesOf(single).map((line) => line.text)).not.toContain('1 exchange replayed: 1 ADMITTED');
      });

      /** The fold is the renderer's bookkeeping: what a component and `--json` read is a line. */
      it('hands the dashboard a line and not a group key', () => {
        for (const line of linesOf(block(12)).filter((line) => line.kind === 'ok')) {
          expect(Object.keys(line).sort()).toEqual(['kind', 'text']);
        }
        const parsed = JSON.parse(renderJson(block(12))) as { lines: Array<Record<string, unknown>> };
        for (const line of parsed.lines) expect(Object.keys(line)).not.toContain('group');
      });
    });

    it('never breaks a machine value in half', () => {
      const digest = 'f'.repeat(120);
      const lines = renderText(
        report((step) => step.fail(`a span signed by ${digest}`)),
        { columns: 100 },
      )
        .trimEnd()
        .split('\n');

      expect(lines[2]).toBe(`  ${digest}`);
    });
  });

  /**
   * The evidence line against a hostname nobody controls the length of (SUP-1287).
   *
   * The e2e bundle's hostnames are 34 characters, which is as long as the drawn line could afford;
   * this repository already names a 40-character host and a 49-character one. Measured here rather
   * than on the day it is filmed, because the failure mode is every node's line wrapping at once and
   * the frame quietly growing by five lines.
   */
  describe('the evidence line, against the hostnames this repository has', () => {
    const SUITE = 'clinic.conf-apps.superprotocol.dev';
    const BOARD = 'clinic-board.conf-apps.superprotocol.dev';
    const CONSOLE = 'cohort-dev-s3-console.conf-apps.superprotocol.dev';

    /** The four evidence lines of a bundle whose longest hostname is `longest`, mark included. */
    const bundleLines = (longest: string): string[] => {
      const hosts = new Map([
        ['pharma', 'pharma.conf-apps.superprotocol.dev'],
        ['clinic', longest],
        ['lab-a', 'lab-a.conf-apps.superprotocol.dev'],
        ['lab-b', 'lab-b.conf-apps.superprotocol.dev'],
      ]);
      const display: Record<string, string> = {
        pharma: 'Pharma',
        clinic: 'Clinic',
        'lab-a': 'Lab A',
        'lab-b': 'Lab B',
      };
      const peers = [...hosts].map(([node, hostname]) => ({
        hostname,
        organization: node,
        displayName: display[node] as string,
        cloud: 'recording-cloud-1',
        cloudBuild: 'api-6d36444',
      }));
      const names = new DisplayNames([{ peers } as unknown as LoadedTrust], hosts);
      return [...hosts.keys()].map(
        (node) =>
          `✓ ${evidenceLine({ address: names.address(node), hardwareBound: true, digest: '45ef61b52212'.padEnd(64, 'a') })}`,
      );
    };

    it.each([
      ['the suite\u2019s own', SUITE],
      ['this repository\u2019s 40-character', BOARD],
      ['this repository\u2019s 49-character', CONSOLE],
    ])('fits the frame beside %s hostname', (_case, hostname) => {
      const lines = bundleLines(hostname);
      for (const line of lines) expect(widthOf(line), line).toBeLessThanOrEqual(CAMERA_COLUMNS);
      // Whole, every time: a half hostname fetches nothing, and it is how a reader re-runs the check.
      expect(lines.some((line) => line.includes(hostname))).toBe(true);
      expect(lines.every((line) => line.endsWith('digest 45ef61b52212'))).toBe(true);
      // One wording per bundle, so the column the frame shows stays a column: the facts are what
      // follows the last run of spaces, and the addresses before them are padded to one width.
      const facts = new Set(lines.map((line) => line.slice(line.lastIndexOf('  ') + 2)));
      expect(facts.size, [...facts].join(' | ')).toBe(1);
      expect(new Set(lines.map((line) => line.indexOf(facts.values().next().value as string))).size).toBe(1);
    });

    it('spells out the signer where there is room and keeps the binding where there is not', () => {
      expect(bundleLines(SUITE)[0]).toContain('hardware-bound signer, digest');
      expect(bundleLines(CONSOLE)[0]).toMatch(/hardware-bound, digest/);
      // What it never does is drop the binding itself, or say the wrong thing about it.
      expect(evidenceLine({ address: 'Clinic clinic.test', hardwareBound: false, digest: 'a'.repeat(64) })).toContain(
        'signer not hardware-bound',
      );
    });
  });

  /**
   * The two lines an enumeration folds to, as strings (SUP-1290).
   *
   * `abridged()` is tested through a frame, which pins the fold *order* and leaves the wordings
   * themselves only as whatever the end-to-end bundle happens to produce. These are the lines
   * standing in for four nodes and seven exchanges on a frame where none of them is printed, so
   * what they say when a bundle disagrees with itself — a signer that is not hardware-bound, a
   * second approved digest, a verdict outside the canonical three — is the honest work they do, and
   * no bundle in the suite produces any of it (CTO, review of PR #38).
   */
  describe('the lines an enumeration folds to', () => {
    const DIGEST = '45ef61b52212'.padEnd(64, 'a');
    const bound = (count: number, digest = DIGEST) =>
      Array.from({ length: count }, () => ({ hardwareBound: true, digest }));

    it('states four hardware-bound signers of one digest as the set they are', () => {
      expect(nodesLine(bound(4))).toBe('4 nodes, hardware-bound signers, one digest 45ef61b52212');
    });

    it('does not round a signer that is not hardware-bound up into the set', () => {
      expect(nodesLine([...bound(3), { hardwareBound: false, digest: DIGEST }])).toBe(
        '4 nodes, 3 of 4 signers hardware-bound, one digest 45ef61b52212',
      );
    });

    it('counts the digests rather than naming one, where the nodes do not share one', () => {
      // No handle, because two handles on one line would be a second enumeration inside the fold —
      // and `one digest` would be the claim the bundle just refuted.
      expect(nodesLine([...bound(3), { hardwareBound: true, digest: 'b'.repeat(64) }])).toBe(
        '4 nodes, hardware-bound signers, 2 approved digests',
      );
    });

    it('counts the verdicts out in the canonical order, whatever order they arrived in', () => {
      const shuffled = ['BLOCKED', 'ADMITTED', 'DECLINED', 'ADMITTED', 'ADMITTED', 'DECLINED', 'ADMITTED'];
      expect(exchangesLine(shuffled)).toBe('7 exchanges replayed: 4 ADMITTED, 2 DECLINED, 1 BLOCKED');
    });

    it('does not list a verdict no exchange ended on', () => {
      // `0 BLOCKED` on a frame reads as a column heading rather than as a count.
      expect(exchangesLine(['ADMITTED', 'ADMITTED'])).toBe('2 exchanges replayed: 2 ADMITTED');
    });

    it('appends a verdict outside the canonical three rather than dropping it', () => {
      // A receipt whose `outcome` this tool does not recognise is exactly what a reader of a hostile
      // bundle has to be told about, so it is counted after the three and never silently absorbed.
      expect(exchangesLine(['ADMITTED', '<no outcome>', 'ADMITTED'])).toBe(
        '3 exchanges replayed: 2 ADMITTED, 1 <no outcome>',
      );
    });
  });

  /**
   * The two lengths every machine value on a frame is printed at (SUP-1289).
   *
   * Eight characters for a span id, exchange hash, `jti`, PSI run or key id; twelve for a deployment
   * digest. The `sha256/` a receipt prefixes a base64url value with comes off first: it is the same
   * seven characters on every value, so keeping it would leave one character of the digest itself.
   */
  it('prints a handle at the length the frame agreed on, prefix and all', () => {
    expect(handle('5349c6569a475bfe')).toBe('5349c656');
    expect(digestHandle('45ef61b52212ab7c45ef61b52212ab7c45ef61b52212ab7c45ef61b52212ab7c')).toBe('45ef61b52212');
    expect(handle('sha256/W18uro1hdYfTT8Ii8BASj5VwSapMzWEof-43nehBCXI')).toBe('W18uro1h');
    expect(digestHandle('sha256/W18uro1hdYfTT8Ii8BASj5VwSapMzWEof-43nehBCXI')).toBe('W18uro1hdYfT');
    // Shorter than the handle: printed as it is, with nothing appended to suggest there is more.
    expect(handle('abc')).toBe('abc');
  });

  it('classifies every line for the dashboard terminal', () => {
    const parsed = JSON.parse(renderJson(report((step) => step.fail('something that did not hold')))) as {
      verdict: string;
      lines: Array<{ kind: string }>;
      steps: unknown[];
    };

    expect(parsed.verdict).toBe('FAILED');
    expect(parsed.lines[0]).toEqual({ kind: 'headline', tone: 'fail', text: 'NOT VERIFIED' });
    expect(parsed.steps).toHaveLength(1);
  });

  it('numbers the ten steps of ADR-006 in order', () => {
    expect(STEP_IDS).toHaveLength(10);
    expect(STEP_IDS[0]).toBe('manifest');
    expect(STEP_IDS.at(-1)).toBe('laboratories');
  });
});

/**
 * The two bundles the CTO review reproduced, which answered VERIFIED with nothing checked.
 *
 * Both are the same defect from different directions: a bundle can leave out the evidence for the
 * claims it makes, and before the `missing` status existed every absence was an unknown and every
 * unknown left the verdict alone. The first word and the exit code are what a camera and a
 * `verify … && echo ok` read, and "the `!` lines are printed" survives neither.
 */
describe('a bundle with nothing in it', () => {
  it('is INCOMPLETE, not VERIFIED, when it carries only a manifest', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-empty-'));
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        sessionId: 's-forged',
        participants: [],
        startedAt: '2026-12-28T00:00:00.000Z',
        endedAt: '2026-12-28T00:00:10.000Z',
        files: {},
      } satisfies BundleManifest),
      'utf8',
    );

    const report = await verifyBundle(dir, { anchor });
    expect(report.verdict, renderText(report, { verbose: true })).toBe('INCOMPLETE');
    expect(EXIT_CODES[report.verdict]).toBe(3);
    expect(report.missing.join('\n')).toContain('the manifest names no participants');
    expect(report.failures).toEqual([]);
  });

  it('is INCOMPLETE when the spans are there and the evidence they name is not', async () => {
    // The second reproduction: a real bundle with `trust/` and `evidence/` removed and the manifest
    // re-hashed. Built here from one node's part so the suite needs no session.
    const dir = await mkdtemp(join(tmpdir(), 'cohort-stripped-'));
    await mkdir(join(dir, 'spans'), { recursive: true });
    await writeFile(
      join(dir, 'spans', 'clinic.otlp.json'),
      JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: [{ key: 'cohort.node.evidence_host', value: { stringValue: 'clinic.test' } }] },
            scopeSpans: [
              { scope: { name: 'cohort-agent' }, spans: [{ spanId: 'a'.repeat(16), name: 'policy.loaded' }] },
            ],
          },
        ],
      }),
      'utf8',
    );
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        sessionId: 's-stripped',
        participants: ['clinic'],
        startedAt: '2026-12-28T00:00:00.000Z',
        endedAt: '2026-12-28T00:00:10.000Z',
        files: await hashTree(dir),
      } satisfies BundleManifest),
      'utf8',
    );

    const report = await verifyBundle(dir, { anchor });
    expect(report.verdict, renderText(report, { verbose: true })).toBe('INCOMPLETE');
    const missing = report.missing.join('\n');
    expect(missing).toContain('trust/clinic.approved-digests.json is not in the bundle');
    expect(missing).toContain('identity/clinic.json is not in the bundle');
    expect(missing).toContain('signatures/clinic.jsonl is not in the bundle');
    // And no line claims a span signature verified against evidence that is not there.
    expect(renderText(report, { verbose: true })).not.toContain('span signature(s) verify');
  });
});

describe('the bundle a stranger hands you', () => {
  it('refuses a manifest key that would be read outside the directory', () => {
    for (const key of ['../escaped', '/etc/passwd', 'a/../../b', 'spans\\clinic.json', '']) {
      expect(isSafeBundleKey(key), key).toBe(false);
    }
    expect(isSafeBundleKey('spans/clinic.otlp.json')).toBe(true);
  });

  it('reports an escaping manifest key as a finding rather than reading it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        sessionId: 's-test',
        participants: [],
        startedAt: '2026-12-28T00:00:00.000Z',
        endedAt: '2026-12-28T00:00:01.000Z',
        files: { '../../etc/passwd': sha256Hex('nope') },
      } satisfies BundleManifest),
      'utf8',
    );

    const report = await verifyBundle(dir, { anchor });
    expect(report.verdict).toBe('FAILED');
    expect(report.failures.join('\n')).toContain('which is not a path inside the bundle');
  });

  it('notices a file the manifest does not cover', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    await mkdir(join(dir, 'spans'), { recursive: true });
    await writeFile(join(dir, 'spans', 'clinic.otlp.json'), '{}', 'utf8');
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        sessionId: 's-test',
        participants: ['clinic'],
        startedAt: '2026-12-28T00:00:00.000Z',
        endedAt: '2026-12-28T00:00:01.000Z',
        files: {},
      } satisfies BundleManifest),
      'utf8',
    );

    const report = await verifyBundle(dir, { anchor });
    expect(report.failures.join('\n')).toContain('spans/clinic.otlp.json is in the bundle and not in the manifest');
  });

  it('reads a directory once and answers about files it does not hold', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    await mkdir(join(dir, 'messages'), { recursive: true });
    await writeFile(join(dir, 'messages', 'a.json'), '{"messageType":"CohortResult"}', 'utf8');
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        sessionId: 's-test',
        participants: [],
        startedAt: '2026-12-28T00:00:00.000Z',
        endedAt: '2026-12-28T00:00:01.000Z',
        files: await hashTree(dir),
      } satisfies BundleManifest),
      'utf8',
    );

    const bundle = await Bundle.open(dir);
    expect(bundle.has('messages/a.json')).toBe(true);
    expect(bundle.json('messages/nothing.json')).toBeUndefined();
    expect(bundle.under('messages')).toEqual(['messages/a.json']);
  });
});

describe('the verify command', () => {
  const run = async (argv: readonly string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await verifyCommand(argv, { out: (text) => out.push(text), err: (text) => err.push(text) });
    return { code, out: out.join(''), err: err.join('') };
  };

  it('needs a bundle directory or --from', async () => {
    const { code, err } = await run([]);
    expect(code).toBe(2);
    expect(err).toContain('a bundle directory or --from <hostnames> is required');
  });

  it('refuses a directory and --from together, because only one of them is the bundle', async () => {
    const { code, err } = await run(['./somewhere', '--from', 'clinic.example']);
    expect(code).toBe(2);
    expect(err).toContain('not both');
  });

  it('exits 2 when the directory is not a bundle at all', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    const { code, err } = await run([dir]);
    expect(code).toBe(2);
    expect(err).toContain('cannot be read');
  });

  it('refuses to run at all against an anchor that publishes nothing', async () => {
    // Not a verdict about a bundle: a run with nothing to anchor to could say no more than "this
    // party agrees with itself", and answering VERIFIED to that would be worse than not starting.
    const empty = await mkdtemp(join(tmpdir(), 'cohort-anchor-'));
    const { code, err } = await run(['./somewhere', '--trust', empty]);
    expect(code).toBe(2);
    expect(err).toContain('publishes no <organization>/pack.json');
  });

  it('finds the repository’s policies/ when nobody passes --trust', async () => {
    // The default anchor is resolved from the CLI's own location, not from the working directory:
    // a bundle is usually somewhere else, and an anchor that moved with `cwd` would change meaning
    // with it. A bundle that is not a bundle still exits 2 — after the anchor loaded.
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    const { code, err } = await run([dir]);
    expect(code).toBe(2);
    expect(err).not.toContain('no trust anchor found');
  });

  it('exits 3 on a bundle that is incomplete, and prints the transcript on stdout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        sessionId: 's-test',
        participants: [],
        startedAt: '2026-12-28T00:00:00.000Z',
        endedAt: '2026-12-28T00:00:01.000Z',
        files: {},
      } satisfies BundleManifest),
      'utf8',
    );

    const { code, out } = await run([dir]);
    expect(code).toBe(3);
    expect(out).toContain('INCOMPLETE');
  });

  it('exits 1 on a bundle whose manifest does not describe it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cohort-bundle-'));
    await writeFile(
      join(dir, MANIFEST_FILE),
      JSON.stringify({
        sessionId: 's-test',
        participants: ['clinic'],
        startedAt: '2026-12-28T00:00:00.000Z',
        endedAt: '2026-12-28T00:00:01.000Z',
        files: { 'spans/clinic.otlp.json': sha256Hex('missing') },
      } satisfies BundleManifest),
      'utf8',
    );

    const { code, out } = await run([dir]);
    expect(code).toBe(1);
    expect(out).toContain('NOT VERIFIED');
    expect(out).toContain('spans/clinic.otlp.json is in the manifest and not in the bundle');
  });
});
