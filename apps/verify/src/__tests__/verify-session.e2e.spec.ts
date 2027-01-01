import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLINIC_DATASET,
  CLINIC_PROPOSAL,
  Cohort,
  DeterministicModel,
  LAB_A_DATASET,
  type Peer,
  PHARMA_BRIEF,
} from '@cohort-agent/node/testing';
import { FakePeer } from '@cohort-agent/peer-attestation/testing';
import { hashTree, MANIFEST_FILE } from '@cohort-agent/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { anchorPackFrom, keyMaterialIn, loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import { CAMERA_COLUMNS, CAMERA_LINES, widthOf } from '../verify/brief.js';
import { assembleBundle } from '../verify/fetch.js';
import { cameraTextOf, renderText, linesOf as transcriptOf } from '../verify/render.js';
import type { StepId, VerifyReport } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';

/**
 * `verify` over a session five real nodes produced, assembled from what each of them published
 * (SUP-1250 acceptance).
 *
 * Nothing above the platform line is a fixture: five real gate-and-node pairs with the committed
 * packs and officer-signed policy sets, real pinned channels, both Cedar engines, the real MCP
 * server, real ES256 handshake proofs, real passports, `@openmined/psi.js` itself — and, because
 * this suite asks for it, the production receipt transport, so every span in the bundle is signed
 * by the signing span processor with the key each node's `identity.json` publishes.
 *
 * The bundle is not handed over in memory either. Each node serves its own part through its gate at
 * `/.well-known/cohort-agent/receipts/<session-id>/`, and `assembleBundle` fetches the five parts
 * and merges them the way a sceptic with five hostnames would. The one thing a local `fetch`
 * cannot do is reach a public hostname, so the fetcher maps each to the gate in this process; what
 * it reaches on the other side is the real controller chain.
 *
 * One clause cannot hold for a local run, and is expected to be reported rather than hidden: the
 * fixture roots carry no embedded TEE quote. It arrives as a "not proven" line, which is the point
 * of the distinction — the verdict is FAILED only for a check that ran and came out wrong. Lab C is
 * the other unproven node and for the legitimate reason: it was refused before there was anything
 * to archive.
 *
 * Pharma is attested by the Clinic's *gate*, and the Clinic's **node** is what archives what the
 * gate forwarded — the identity document, the evidence bundle and the pinned leaf, all three, since
 * SUP-1453. So a sponsor is re-checkable here whether or not the arc ever turns round and calls it
 * back, which it does in this suite and did not in the arc the recording stand cut short.
 */
describe('verify over a session the cohort produced', () => {
  const SESSION_ID = 's-cohort-verify';
  const ORGANIZATIONS = ['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'] as const;

  let cohort: Cohort;
  let router: FakePeer;
  let bundleDir: string;
  let anchor: TrustAnchor;
  let report: VerifyReport;

  const stepOf = (id: StepId) => report.steps.find((step) => step.id === id);
  const linesOf = (id: StepId) => stepOf(id)?.findings.map((finding) => finding.line) ?? [];

  beforeAll(async () => {
    // The model endpoint the Clinic's pack declares. The agent reasons with `DeterministicModel`
    // here, so nothing connects to it; what it is for is step 9, which checks that the host an
    // `agent.model.call` names is the one this organization's officer approved.
    router = await FakePeer.create({ hostname: 'router.test' });

    cohort = await Cohort.start([...ORGANIZATIONS], {
      datasets: { clinic: CLINIC_DATASET, 'lab-a': LAB_A_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      models: { clinic: new DeterministicModel() },
      modelEndpoints: {
        clinic: {
          trust: {
            hostname: 'router.test',
            cloud: 'router-cloud',
            cloudBuild: 'router',
            rootPem: router.rootPem,
            evidenceDigest: 'f'.repeat(64),
          },
          model: {
            basePath: '/v1',
            name: 'deterministic/stand-in',
            sampling: { temperature: 0, topP: 1, seed: 1, maxOutputTokens: 512 },
          },
          // The Router API key, in the pack's unsigned `credentials` sibling, exactly where a
          // deployment carries it. The suite below checks that it reaches neither the published
          // anchor nor the receipt bundle (SUP-1296).
          apiKey: 'test-key',
        },
      },
      // One id for the whole run: a recorded session *is* one session, and `verify` refuses a span
      // that belongs to another one (ADR-006 decision 6 step 4).
      sessionId: SESSION_ID,
      signedReceipts: true,
    });

    const peers = ORGANIZATIONS.map((organization) => cohort.peer(organization));

    // The arc: Pharma asks, the Clinic reads its own notes, Lab A supplies the missing attribute
    // class through a private set intersection, and a range reaches Pharma.
    await cohort.peer('pharma').driver.openingAct();
    await cohort.peer('clinic').sessionState.quiet();

    // One delegated leg, so the bundle carries a chain with more than one link: Pharma asks, and
    // the Clinic brings a laboratory in **on Pharma's task**, which is the narrowing step 6 walks.
    const originating = await cohort.peer('pharma').handshake.initiate({
      peerOrganization: 'clinic',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
    });
    expect(originating.outcome).toBe('ADMITTED');
    const delegated = await cohort.peer('clinic').handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL, attributeClasses: ['biomarker.x.presence'] },
      taskId: originating.passport?.taskId ?? '',
    });
    expect(delegated.passport?.depth).toBe(1);

    // The storyboard's other two answers, so step 10 has all three laboratories to account for.
    for (const laboratory of ['lab-b', 'lab-c']) {
      await cohort.peer('clinic').handshake.initiate({
        peerOrganization: laboratory,
        datasetId: 'clinic-records',
        proposal: { ...CLINIC_PROPOSAL },
      });
    }

    for (const peer of peers) await peer.receipts.flush();

    // `COHORT_VERIFY_BUNDLE_OUT` keeps the assembled bundle somewhere a human named, so the same
    // run that proves the checks can hand over a directory to check by hand — or to commit under
    // `recordings/` once the recording itself is made (SUP-1252).
    bundleDir = process.env.COHORT_VERIFY_BUNDLE_OUT ?? (await mkdtemp(join(tmpdir(), 'cohort-verify-')));
    await mkdir(bundleDir, { recursive: true });
    const assembled = await assembleBundle({
      hosts: peers.map((peer) => peer.hostname),
      sessionId: SESSION_ID,
      out: bundleDir,
      fetcher: gateFetcher(peers),
    });
    expect(assembled.problems).toEqual([]);
    expect(assembled.parts).toHaveLength(peers.length);

    // The anchor: what this run published about itself, outside the bundle. It is the analogue of
    // the committed `policies/` a recording is held to — the same officer keys, and the roots this
    // run actually pinned, which the committed packs cannot carry because roots are pinned per
    // cloud at deploy time. The case below points `--trust` at the committed directory instead and
    // shows the anchor refusing this bundle, which is what proves the anchor is load-bearing.
    // `COHORT_VERIFY_ANCHOR_OUT` keeps it beside the bundle, because a recording has to hand over
    // both: a bundle without the packs its clouds were deployed with cannot be anchored to anything
    // (`recordings/<date>/anchor/`, SUP-1252).
    const anchorDir = process.env.COHORT_VERIFY_ANCHOR_OUT ?? (await mkdtemp(join(tmpdir(), 'cohort-anchor-')));
    for (const peer of peers) {
      await mkdir(join(anchorDir, peer.organization), { recursive: true });
      // An anchor pack, not the deployed pack: the Clinic's carries `credentials`, which holds the
      // Confidential Router API key. The anchor is published — in the recording's case into a
      // public repository — so the credential comes out before it is written (SUP-1295, SUP-1296).
      await writeFile(
        join(anchorDir, peer.organization, 'pack.json'),
        `${JSON.stringify(anchorPackFrom(peer.packDocument), null, 2)}\n`,
        'utf8',
      );
    }
    anchor = await loadTrustAnchor(anchorDir);

    report = await verifyBundle(bundleDir, { anchor });
  }, 300_000);

  afterAll(async () => {
    await cohort?.stop();
    await router?.close();
  });

  it('verifies the session', () => {
    // The transcript on failure, because a list of step ids says nothing about what went wrong.
    expect(report.failures, renderText(report, { verbose: true })).toEqual([]);
    expect(report.verdict).toBe('VERIFIED');
    expect(report.sessionId).toBe(SESSION_ID);
    expect([...report.participants]).toEqual([...ORGANIZATIONS].sort());
  });

  /**
   * The default form against the frame it is filmed in (SUP-1287).
   *
   * `SceneFrame` is 1920x1080 and hides what does not fit, so the budget is 24 lines of 100
   * characters — measured here over the transcript of a real five-node session rather than over a
   * fixture written to fit. Nothing is dropped to get there: every `!` line of this run is still on
   * the frame, with its reason and its count.
   */
  describe('the default form, in the frame the closing scene is filmed in', () => {
    const camera = () => renderText(report, { columns: CAMERA_COLUMNS }).trimEnd().split('\n');

    it('fits 24 lines of 100 characters', () => {
      const lines = camera();
      const transcript = lines.join('\n');
      expect(lines.length, transcript).toBeLessThanOrEqual(CAMERA_LINES);
      for (const line of lines) expect(widthOf(line), line).toBeLessThanOrEqual(CAMERA_COLUMNS);
      // The verdict is the headline and carries no mark: not `✓ VERIFIED`, and not `× NOT VERIFIED`
      // on the run that fails.
      expect(lines[0]).toBe('VERIFIED');
      expect(transcriptOf(report)[0]).toEqual({ kind: 'headline', tone: 'ok', text: 'VERIFIED' });
    });

    it('wraps nothing, so a line of the transcript is a line of the frame', () => {
      // What makes the line count a budget worth asserting: a wording built to the width is one
      // line on the frame, and the transcript the dashboard mounts has the same number of them.
      expect(camera()).toHaveLength(transcriptOf(report).length);
    });

    it('keeps the carrier of every folded claim on the frame', () => {
      expect(foldedClaimsCarried(report)).toEqual([]);
    });

    it('keeps a line of every step that reached a verdict on the frame', () => {
      expect(stepsOffTheFrame(report)).toEqual([]);
    });

    it('states the root pinning once rather than on every node', () => {
      const pinning = camera().filter((line) => line.includes('pinned by their officers'));
      expect(pinning).toHaveLength(1);
      expect(pinning[0]).toMatch(/^✓ \d+ cloud roots pinned by their officers, every node's evidence chains to one$/);
      expect(camera().filter((line) => line.includes('root pinned'))).toEqual([]);
    });

    it('shortens a deployment digest to twelve characters and keeps the hostname whole', () => {
      const evidence = camera().filter((line) => line.includes('hardware-bound signer'));
      expect(evidence).toHaveLength(4);
      for (const line of evidence) {
        expect(line).toMatch(/ digest [0-9a-f]{12}$/);
        expect(line).toContain('.conf-apps.superprotocol.dev');
      }
      // No 64-character digest, key or span id survives into the frame; `--verbose` has them all.
      expect(camera().join('\n')).not.toMatch(/[0-9a-f]{20,}/);
      expect(renderText(report, { verbose: true })).toMatch(/[0-9a-f]{64}/);
    });

    it('prints one line per pair of parties, in the names their packs approved', () => {
      const pairs = camera().filter((line) => / -> /.test(line));
      expect(pairs.filter((line) => line.includes('Clinic -> Pharma'))).toHaveLength(1);
      expect(pairs.filter((line) => line.includes('Clinic -> Lab C'))).toHaveLength(1);
      expect(pairs.some((line) => line.includes('BLOCKED — digest not approved, 0 bytes of payload'))).toBe(true);
      expect(pairs.some((line) => line.includes('DECLINED — forbidden by within-passport-ceiling'))).toBe(true);
      // Every exchange is still checked and still printed: four rounds of `clinic -> pharma` and all.
      const verbose = renderText(report, { verbose: true }).split('\n');
      expect(verbose.filter((line) => line.includes('clinic -> pharma.conf-apps')).length).toBeGreaterThan(1);
    });

    it('folds a family of unreachable clauses into its reason and its count', () => {
      const roots = camera().filter((line) => line.startsWith('! Root'));
      expect(roots).toHaveLength(1);
      expect(roots[0]).toMatch(/6 roots$/);
      // The six per-root lines, and the OID each of them names, are one flag away.
      expect(report.notProven.filter((line) => line.startsWith('root quote for'))).toHaveLength(6);
      expect(renderText(report, { verbose: true })).toContain('0.6.9.42.840.113741.1337.6');
    });

    it('keeps every unproven claim of this run on the frame', () => {
      const unproven = camera()
        .filter((line) => line.startsWith('! '))
        .join('\n');
      expect(unproven).toContain('Lab C: no archived evidence, no observed key binding');
      expect(unproven).toContain('Model endpoint signer: not hardware-bound');
      expect(unproven).toMatch(/were not asked in this session/);
    });

    it('closes with what the run cost and what it was held to', () => {
      expect(camera().at(-1)).toMatch(/^ {2}5 nodes, \d+ spans, offline re-check against \S+\/, \d+\.\d s$/);
    });

    /**
     * The transcript the dashboard's `VerifyTerminal` story is reviewed against.
     *
     * `COHORT_VERIFY_LINES_OUT=apps/dashboard/src/fixtures/verify-transcript.json` writes the lines
     * this run classified, so the story mounts the CLI's own output rather than a hand-written
     * imitation of it (SUP-1287). Off by default: a test run must not edit the repository.
     */
    it('hands the dashboard the lines it classified', async () => {
      const lines = transcriptOf(report);
      expect(lines.length).toBeGreaterThan(10);
      expect(lines.every((line) => line.text.length > 0)).toBe(true);
      expect(lines[0]).toEqual({ kind: 'headline', tone: 'ok', text: 'VERIFIED' });
      const out = process.env.COHORT_VERIFY_LINES_OUT;
      if (out !== undefined) await writeFile(out, `${JSON.stringify(lines, null, 2)}\n`, 'utf8');
    });
  });

  it('runs offline, in about a second', () => {
    expect(report.mode).toBe('offline');
    // Generous next to the "about a second" the storyboard claims, because CI is not a laptop;
    // what it rules out is a verification that quietly went to the network.
    expect(report.elapsedMs).toBeLessThan(30_000);
  });

  it('checks the manifest over the directory as assembled', () => {
    expect(stepOf('manifest')?.status).toBe('ok');
    expect(linesOf('manifest')[0]).toMatch(/^manifest covers \d+ file\(s\) of session s-cohort-verify$/);
  });

  it('re-verifies the archived Deployment Evidence against the roots its peers pinned', () => {
    const approved = linesOf('evidence').filter((line) => /evidence [a-f0-9]{64} approved by/.test(line));
    expect(approved.length).toBeGreaterThanOrEqual(4);
    for (const line of approved) expect(line).toContain('hardware-bound');
    // Lab C is the one node nobody archived: its evidence is valid, fresh and hardware-bound for a
    // digest nobody approved, so the Clinic's verification refused it before there was anything to
    // file. A reader is told so rather than left to notice the absence.
    expect(report.notProven.join('\n')).toContain('lab-c: evidence/lab-c.bundle.json is not in the bundle');
  });

  it('reports the root-quote clauses an offline run cannot finish rather than passing them', () => {
    // A fixture root carries no embedded quote at all, which is a limit of this bundle and not a
    // refuted claim: the officer-signed pin-time verdict beside it is what admitted the root.
    expect(report.notProven.some((line) => /root quote for .*not re-checked/.test(line))).toBe(true);
    expect(report.failures.some((line) => line.includes('root quote'))).toBe(false);
  });

  it('shows each key binding attested by another node’s signed observation', () => {
    const attested = linesOf('identity').filter((line) => line.includes('attested by observation of'));
    expect(attested.length).toBeGreaterThanOrEqual(4);
    expect(attested.join('\n')).toContain('attested by observation of clinic');
  });

  it('verifies every span signature against the receipt key identity.json publishes', () => {
    const verified = linesOf('signatures').filter((line) => /span signature\(s\) verify with receipt key/.test(line));
    expect(verified).toHaveLength(ORGANIZATIONS.length);
    expect(stepOf('signatures')?.status).toBe('ok');
  });

  it('replays every Cedar decision from the archived request and entity set', () => {
    const replayed = linesOf('cedar').find((line) => line.startsWith('Cedar decisions replayed:'));
    expect(replayed).toMatch(/^Cedar decisions replayed: (\d+) of \1 reproduced/);
    // Including the counter-proposal search: each probe is a real evaluation with its own receipt
    // and its own exchange hash, so each has its own archived request (ADR-003 item 4).
    expect(linesOf('cedar').join('\n')).toContain('responder-probe');
    // Lab B's answer is the engine's own words, reproduced rather than quoted from the receipt.
    expect(linesOf('cedar').join('\n')).toContain('no permitting policy');
  });

  it('walks the passport chains and finds every link narrowing', () => {
    const chains = linesOf('passports').filter((line) => /link\(s\), depth \d+, scope/.test(line));
    expect(chains.length).toBeGreaterThan(0);
    for (const line of chains) expect(line).toContain('monotone');
    // The delegated leg: two links, reassembled from the tokens both sides archived, and checked
    // against the identity key the verifier resolved for each issuer out of the bundle itself.
    expect(chains.some((line) => /2 link\(s\), depth 1/.test(line))).toBe(true);
  });

  it('matches every egress receipt to a stored message that validates', () => {
    expect(linesOf('messages').join('\n')).toContain('CohortResult');
    expect(stepOf('messages')?.status).not.toBe('failed');
  });

  it('matches the PSI result hash to the CohortResult provenance', () => {
    expect(linesOf('psi').join('\n')).toContain('result hash matches the CohortResult provenance');
    expect(linesOf('psi').join('\n')).toContain('learning no result');
  });

  it('prints the model endpoint waiver rather than hiding it', () => {
    expect(report.notProven.join('\n')).toContain('model endpoint signer: not-hardware-bound');
  });

  it('accounts for all three laboratories with their reasons', () => {
    const outcomes = linesOf('laboratories').filter((line) => line.startsWith('clinic -> lab-'));
    expect(outcomes.find((line) => line.startsWith('clinic -> lab-a.'))).toContain('ADMITTED');
    expect(outcomes.find((line) => line.startsWith('clinic -> lab-b.'))).toContain('DECLINED');
    expect(outcomes.find((line) => line.startsWith('clinic -> lab-c.'))).toContain('BLOCKED');
    for (const line of outcomes) expect(line).toMatch(/ — .+$/);
  });

  /**
   * The anchor this run published, held to what a public repository may carry (SUP-1295, SUP-1296).
   *
   * The Clinic's deployed pack carries `credentials.modelApiKey` — the Router key, which travels in
   * the organization pack and nowhere else (architecture 1). The anchor reads the organization, the
   * officer key and the roots, so the section is not missed; what it would do is publish a live
   * credential. `trust.model` stays: the base path, the model name and the sampling settings are
   * the reproducibility claim, and they are published on purpose.
   */
  describe('the anchor it published', () => {
    it('carries no key material, from a deployed pack that does', async () => {
      // The stripping is load-bearing rather than decorative: this is the field it takes out.
      expect(keyMaterialIn(cohort.peer('clinic').packDocument)?.path).toBe('credentials');

      for (const organization of ORGANIZATIONS) {
        const published: unknown = JSON.parse(
          await readFile(join(anchor.directory, organization, 'pack.json'), 'utf8'),
        );
        expect(keyMaterialIn(published), organization).toBeUndefined();
      }
    });

    /**
     * The hole SUP-1296 closed, asserted where it was: the **bundle**, not the anchor.
     *
     * `SessionBundleService.recordTrust` copies the signed trust section into
     * `trust/<organization>.approved-digests.json` verbatim, and `verify` re-checks the officer's
     * signature over those bytes — so a credential inside the signed section is one nothing
     * downstream may strip. The Clinic is the organization that has a model dependency, so this is
     * the file that carried the live Router key before the key moved out of `trust`.
     */
    it('archives a trust section with no credential in it, for the one node that has a key', async () => {
      const archived: unknown = JSON.parse(
        await readFile(join(bundleDir, 'trust', 'clinic.approved-digests.json'), 'utf8'),
      );
      expect(keyMaterialIn(archived)).toBeUndefined();
      // It is the signed section and not an edited copy of it: the model dependency is still there,
      // which is what proves the key was taken out at the source rather than filtered on the way in.
      expect((archived as { trust: { model?: { name?: string } } }).trust.model?.name).toBe('deterministic/stand-in');

      // And nothing else in the bundle carries one either.
      for (const file of await jsonFilesIn(bundleDir)) {
        const found = keyMaterialIn(JSON.parse(await readFile(file, 'utf8')));
        expect(found?.path, `${file}: ${found?.what ?? ''}`).toBeUndefined();
      }
    });

    it('is still an anchor: every organization, its officer key and its roots', () => {
      expect([...anchor.organizations.keys()].sort()).toEqual([...ORGANIZATIONS].sort());
      for (const organization of ORGANIZATIONS) {
        expect(anchor.organizations.get(organization)?.officer.kid, organization).toBeTruthy();
      }
      expect(report.verdict).toBe('VERIFIED');
    });

    it('refuses to load once a pack is put back as deployed', async () => {
      const unstripped = await mkdtemp(join(tmpdir(), 'cohort-anchor-leak-'));
      await mkdir(join(unstripped, 'clinic'), { recursive: true });
      await writeFile(
        join(unstripped, 'clinic', 'pack.json'),
        JSON.stringify(cohort.peer('clinic').packDocument),
        'utf8',
      );

      await expect(loadTrustAnchor(unstripped)).rejects.toThrow(/carries credentials/);
      await rm(unstripped, { recursive: true, force: true });
    });
  });

  it('is refused by an anchor that published other roots', async () => {
    // The repository's own `policies/`: the same officer keys this run signed with — the harness
    // uses the committed demo keys — and none of the roots it pinned, because a pinned root enters
    // a pack at deploy time. So the officer line passes and the roots do not, which is the half of
    // the anchor a forger cannot get around by copying a public key.
    const committed = await loadTrustAnchor(join(repoRoot(), 'policies'));
    const held = await verifyBundle(bundleDir, { anchor: committed });

    expect(held.verdict).not.toBe('VERIFIED');
    expect([...held.missing, ...held.failures].join('\n')).toMatch(/pins no root for cloud|does not publish/);
  }, 60_000);

  /**
   * The edited bundles: the four of SUP-1250's acceptance criterion, and one more for the fold.
   *
   * Each is a copy of the verified bundle with one thing changed, and each produces its own failure
   * line: a tampered receipt is not reported as a broken manifest, and a widened token is not
   * reported as a boundary decision. The manifest is re-hashed over every edit on purpose —
   * catching a careless edit at step 1 would prove nothing about the signatures underneath it.
   */
  describe('a bundle that has been edited', () => {
    /**
     * The edits, each applied to its own copy of the verified bundle.
     *
     * Built once in `beforeAll` rather than inside the case that reads them, because every one of
     * these frames is filmed: the tamper scene of the storyboard is a `×` frame, and the budget
     * below is asserted over all of them rather than over the VERIFIED bundle alone (SUP-1289).
     */
    const EDITS = {
      'a tampered receipt': async (dir: string) => {
        const path = join(dir, 'spans', 'clinic.otlp.json');
        const spans = JSON.parse(await readFile(path, 'utf8')) as unknown;
        const outcome = findAttributeValue(spans, 'cohort.outcome');
        expect(outcome).toBeDefined();
        // A value the session never wrote, so the edit cannot accidentally be a no-op.
        (outcome as { stringValue: string }).stringValue = 'ADMITTED-BY-EDIT';
        await writeFile(path, `${JSON.stringify(spans, null, 2)}\n`, 'utf8');
      },
      'a swapped policy set': async (dir: string) => {
        // Lab C's set is the demonstration's permissive one; putting it where the Clinic's was is
        // the swap the storyboard warns about, and it moves the meaning hash.
        await rm(join(dir, 'policies', 'clinic'), { recursive: true, force: true });
        await cp(join(dir, 'policies', 'lab-c'), join(dir, 'policies', 'clinic'), { recursive: true });
      },
      'a widened token': async (dir: string) => {
        const names = (await readdir(join(dir, 'tokens'))).filter((name) => name.endsWith('.jwt')).sort();
        expect(names.length).toBeGreaterThan(0);
        const path = join(dir, 'tokens', names[0] as string);
        await writeFile(path, `${widenScope((await readFile(path, 'utf8')).trim())}\n`, 'utf8');
      },
      'a mismatched digest': async (dir: string) => {
        const path = join(dir, 'identity', 'lab-a.json');
        const document = JSON.parse(await readFile(path, 'utf8')) as { evidenceDigest: string };
        document.evidenceDigest = 'a'.repeat(64);
        await writeFile(path, `${JSON.stringify(document)}\n`, 'utf8');
      },
      // Lab C is the node step 2 folds: nothing admitted it, so nothing archived its evidence, and
      // step 3 is where that sentence is printed. Taking its identity document away is the bundle
      // that used to carry the fold's claim off the frame (SUP-1289, point 3).
      'a stripped identity document': async (dir: string) => {
        await rm(join(dir, 'identity', 'lab-c.json'));
      },
    } satisfies Record<string, (dir: string) => Promise<void>>;

    type Edit = keyof typeof EDITS;

    const reports = new Map<Edit, VerifyReport>();
    const edited = (name: Edit): VerifyReport => reports.get(name) as VerifyReport;

    beforeAll(async () => {
      for (const [name, edit] of Object.entries(EDITS) as Array<[Edit, (dir: string) => Promise<void>]>) {
        const copy = await mkdtemp(join(tmpdir(), 'cohort-verify-edited-'));
        await cp(bundleDir, copy, { recursive: true });
        await edit(copy);
        await rehash(copy);
        const result = await verifyBundle(copy, { anchor });
        // The edit must not be what step 1 notices, or the rest of the claim is untested.
        expect(result.steps.find((step) => step.id === 'manifest')?.status, renderText(result)).toBe('ok');
        reports.set(name, result);
      }
    }, 120_000);

    /**
     * The same frame budget, over the bundles that actually have `×` lines on them (SUP-1289).
     *
     * SUP-1287 measured the budget over the VERIFIED bundle, which has no failure on it at all — so
     * the one frame the storyboard's tamper scene is filmed off was the one frame nothing held to
     * 24 lines. These four are the frames a reader of a broken bundle gets, and the swapped policy
     * set is why the measurement was worth taking: eleven refused decisions used to print as twelve
     * `×` lines and spill the transcript to 36.
     */
    describe.each(Object.keys(EDITS) as Edit[])('%s, in the frame the tamper scene is filmed in', (name) => {
      const frame = () => renderText(edited(name), { columns: CAMERA_COLUMNS }).trimEnd().split('\n');

      it('fits 24 lines of 100 characters', () => {
        const lines = frame();
        const transcript = lines.join('\n');
        expect(lines.length, transcript).toBeLessThanOrEqual(CAMERA_LINES);
        for (const line of lines) expect(widthOf(line), line).toBeLessThanOrEqual(CAMERA_COLUMNS);
      });

      it('wraps nothing, so a line of the transcript is a line of the frame', () => {
        // The 100-character rule was already held by `wrap()`, which is why nothing enforced the
        // line count: a line over the width quietly became two, and two of those put the frame
        // over. A camera wording is built to the width instead, so the two counts agree.
        expect(frame()).toHaveLength(transcriptOf(edited(name)).length);
      });

      it('names every party the way the packs do, and every machine value short', () => {
        const checks = frame().filter((line) => /^[×!]/.test(line));
        expect(checks.length).toBeGreaterThan(0);
        for (const line of checks) {
          // No 20-character run of hex: no span id, digest, key id or exchange hash in full.
          expect(line, line).not.toMatch(/[0-9a-f]{20,}/);
          // And no node called by its bundle name where its pack approved a display name for it.
          for (const organization of ORGANIZATIONS) expect(line, line).not.toContain(`${organization}:`);
        }
        // Every full value is still one flag away.
        expect(renderText(edited(name), { verbose: true })).toMatch(/[0-9a-f]{20,}/);
      });

      /**
       * Every folded claim has the line that carries it on the frame.
       *
       * `brief: false` says "another finding's camera line says this" — and until SUP-1289 nothing
       * checked that the other finding existed. Step 2 folds a node's absent evidence bundle into
       * step 3's sentence about that node; on a bundle where step 3 never reached the node, the
       * claim left the frame with it. Both sides now name the same `fold`, and this is where that
       * is cashed in.
       */
      it('keeps the carrier of every folded claim on the frame', () => {
        expect(foldedClaimsCarried(edited(name))).toEqual([]);
      });

      /**
       * Every step that reached a verdict keeps at least one line on the frame (SUP-1290).
       *
       * The swapped-policy-set frame says `Clinic: no archived policy set of it travels in the
       * bundle` once for eleven refused decisions, and what carries the blast radius of that swap —
       * eleven of twenty-four decisions gone — is the Cedar aggregate line standing next to it. That
       * line is a pass, so the abridger is allowed to drop it; today it survives because step 5 runs
       * before step 10 and the cut landed further down. An accident of step order, which this turns
       * into a rule: a step whose whole contribution is one aggregate pass may not vanish off a
       * frame with nothing noticing.
       */
      it('keeps a line of every step that reached a verdict on the frame', () => {
        expect(stepsOffTheFrame(edited(name))).toEqual([]);
      });

      /**
       * What the frame gives up when it runs out, said rather than hidden.
       *
       * The passes are abridged and counted; a `×` and a `!` line are not abridged at all. This is
       * the half of that the budget could otherwise be met by cheating on — a transcript that fit
       * because it stopped printing failures would pass every assertion above it.
       */
      it('drops no failure and no unreached clause to fit', () => {
        const transcript = frame().join('\n');
        const claims = edited(name)
          .steps.flatMap((step) => step.findings)
          .filter((finding) => finding.status !== 'ok')
          .map((finding) => cameraTextOf(finding))
          .filter((text): text is string => text !== undefined);

        expect(claims).not.toEqual([]);
        for (const claim of claims) expect(transcript, claim).toContain(claim);
      });
    });

    it('reports a tampered receipt as a signature that does not verify', async () => {
      const result = edited('a tampered receipt');

      expect(result.verdict).toBe('FAILED');
      expect(result.failures.join('\n')).toMatch(/clinic: span [0-9a-f]+ \(handshake\.outcome\)/);
      expect(result.failures.join('\n')).not.toMatch(/manifest/);

      // The failure frame is the one the demo is about, so the dashboard reviews a real one too:
      // `COHORT_VERIFY_FAILED_LINES_OUT` writes it where `COHORT_VERIFY_LINES_OUT` writes the
      // verified one (SUP-1287, Design Engineer's review of PR #35).
      const lines = transcriptOf(result);
      expect(lines[0]).toEqual({ kind: 'headline', tone: 'fail', text: 'NOT VERIFIED' });
      const out = process.env.COHORT_VERIFY_FAILED_LINES_OUT;
      if (out !== undefined) await writeFile(out, `${JSON.stringify(lines, null, 2)}\n`, 'utf8');
    });

    it('reports a swapped policy set as one that does not answer to the hash the receipt names', () => {
      const result = edited('a swapped policy set');

      expect(result.verdict).toBe('FAILED');
      expect(result.failures.join('\n')).toMatch(
        /clinic: (the archived policy set does not load|.*archived set means)/,
      );
    });

    it('reports a widened token as a passport refusal, not as a boundary decision', () => {
      const result = edited('a widened token');

      expect(result.verdict).toBe('FAILED');
      expect(result.failures.join('\n')).toMatch(/passport\.(signature|scope-widened|malformed|key-mismatch)/);
      expect(result.failures.join('\n')).not.toMatch(/DECLINED/);
    });

    /**
     * The fold of step 2 into step 3, on a bundle where step 3 has nothing to read.
     *
     * Step 2 does not print "Lab C brought no evidence bundle" — it folds that into step 3's one
     * sentence about Lab C, because the absent evidence and the absent observation are one fact
     * (SUP-1287). Step 3 used to write that sentence only after `identity.json` verified, so a
     * bundle with no `identity/lab-c.json` printed neither half: step 2 was silent by design and
     * step 3 never got there. The carrier is now written for every node nothing was re-checked of,
     * whatever becomes of its document.
     */
    it('still says what was re-checked of a node whose identity document is gone', () => {
      const result = edited('a stripped identity document');
      const frame = renderText(result, { columns: CAMERA_COLUMNS });

      expect(frame).toContain('Lab C: its identity document is not in the bundle');
      expect(frame).toContain('Lab C: no archived evidence, no observed key binding');
      // And the claim step 2 folded is still a claim the report makes in full.
      expect(result.notProven.join('\n')).toContain('lab-c: evidence/lab-c.bundle.json is not in the bundle');
    });

    /**
     * The frame that showed four exchanges and no answers (SUP-1290).
     *
     * Cut from the end, the three lines the mismatched-digest frame gave up were `Lab A -> Clinic`,
     * `Lab B -> Clinic` and `Pharma -> Clinic` — all and only the inbound direction. What a sceptic
     * read off it was four exchanges, every one of them the Clinic sending and nobody answering, so
     * a partial enumeration read as a complete one. The seven now fold whole, to their own count,
     * and the count recovers six lines against the three the frame was short.
     */
    it('shows the mismatched-digest frame all seven exchanges, as one counted line', () => {
      const frame = renderText(edited('a mismatched digest'), { columns: CAMERA_COLUMNS }).trimEnd().split('\n');

      const exchanges = frame.filter((line) => line.includes(' -> '));
      expect(exchanges, frame.join('\n')).toHaveLength(0);
      const folded = frame.filter((line) => /exchanges replayed:/.test(line));
      expect(folded, frame.join('\n')).toHaveLength(1);
      expect(folded[0]).toMatch(/^✓ 7 exchanges replayed: \d+ ADMITTED, \d+ DECLINED, \d+ BLOCKED$/);
      // And nothing is standing in for a pass nobody can read: the fold recovered the room, so the
      // counted line of last resort is not on this frame at all.
      expect(frame.filter((line) => line.includes('more passing check'))).toEqual([]);
      // Every exchange is still checked and still printed in full, one flag away.
      const verbose = renderText(edited('a mismatched digest'), { verbose: true }).split('\n');
      expect(verbose.filter((line) => /clinic -> lab-a\.conf-apps/.test(line)).length).toBeGreaterThan(0);
      expect(verbose.filter((line) => /lab-a -> clinic\.conf-apps/.test(line)).length).toBeGreaterThan(0);
    });

    it('reports a mismatched digest where the digest is compared, not later', () => {
      const result = edited('a mismatched digest');

      expect(result.verdict).toBe('FAILED');
      expect(result.failures.join('\n')).toMatch(
        /lab-a: identity\/lab-a\.json does not verify|names digest a{64}|names another evidence digest/,
      );
    });
  });
});

/**
 * The folded claims whose carrier is **not** on the frame, which must be none of them.
 *
 * `brief: false` says "another finding's camera line says this", and until SUP-1289 nothing checked
 * that the other finding existed. Step 2 folds a node's absent evidence bundle into step 3's one
 * sentence about that node; on a bundle where step 3 never reached the node, the claim left the
 * frame with it. Both sides now name the same `Finding.fold`, and this is where that is cashed in
 * — a fold with no key, a key no printed finding declares, and a carrier the default form does not
 * print are all the same defect, so they come back as one list.
 */
function foldedClaimsCarried(report: VerifyReport): string[] {
  const findings = report.steps.flatMap((step) => step.findings);
  const onTheFrame = new Set(transcriptOf(report).map((line) => line.text));
  const folded = findings.filter((finding) => finding.brief === false);
  expect(folded.length, 'the bundle folds at least one claim').toBeGreaterThan(0);

  return folded
    .filter((claim) => {
      if (typeof claim.fold !== 'string') return true;
      return !findings.some(
        (carrier) =>
          carrier !== claim &&
          carrier.fold === claim.fold &&
          (cameraTextOf(carrier) ?? '') !== '' &&
          onTheFrame.has(cameraTextOf(carrier) as string),
      );
    })
    .map((claim) => claim.line);
}

/**
 * The steps that reached a verdict and have **no** line on the default frame, which must be none.
 *
 * A step's contribution to the frame is its findings' camera lines, plus the one line its
 * enumeration folds to where it declared one — a laboratories step whose seven pair lines folded is
 * still on the frame, as `7 exchanges replayed: …`. A step that printed nothing on the frame to
 * begin with is not counted: step 1 and step 7 are passes `--verbose` carries, and a frame was never
 * going to show them.
 *
 * What this rules out is the other case: a step that did have something to say about this bundle and
 * whose every word of it was abridged away, so the frame carries no trace that the category was run
 * (Design Engineer, review of PR #37).
 */
function stepsOffTheFrame(report: VerifyReport): StepId[] {
  const onTheFrame = new Set(transcriptOf(report).map((line) => line.text));
  return report.steps
    .filter((step) => {
      const said = step.findings
        .flatMap((finding) => [cameraTextOf(finding), finding.collapsed])
        .filter((text): text is string => text !== undefined && text.length > 0);
      return said.length > 0 && !said.some((text) => onTheFrame.has(text));
    })
    .map((step) => step.id);
}

/** The repository root, from `apps/verify/src/__tests__`. */
function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
}

/** Every `.json` under a directory, recursively — the recordings gate walks `recordings/` the same way. */
async function jsonFilesIn(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await jsonFilesIn(path)));
    else if (entry.name.endsWith('.json')) found.push(path);
  }
  return found.sort();
}

/** Reaches the gate of whichever peer serves a hostname, since `localhost` is not `clinic.…`. */
function gateFetcher(peers: readonly Peer[]): typeof fetch {
  return async (input, init) => {
    const requested = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const peer = peers.find((candidate) => candidate.hostname === requested.hostname);
    if (peer === undefined) throw new Error(`${requested.hostname} is not a node of this cohort`);
    return await fetch(`${peer.gateOrigin}${requested.pathname}${requested.search}`, init);
  };
}

/** Re-hash the whole directory into the manifest, so step 1 is not what notices an edit. */
async function rehash(dir: string): Promise<void> {
  const path = join(dir, MANIFEST_FILE);
  const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  manifest.files = await hashTree(dir);
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

/** The first OTLP attribute value with a given key, anywhere in an export request. */
function findAttributeValue(value: unknown, key: string): unknown {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findAttributeValue(item, key);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (value === null || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (record.key === key && record.value !== null && typeof record.value === 'object') return record.value;
  for (const nested of Object.values(record)) {
    const found = findAttributeValue(nested, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A passport with its `k` floor lowered, re-encoded and left with its original signature. */
function widenScope(token: string): string {
  const [header, payload, signature] = token.split('.');
  const claims = JSON.parse(Buffer.from(payload as string, 'base64url').toString('utf8')) as {
    scope: { kMin: number };
  };
  claims.scope.kMin = 1;
  return `${header}.${Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')}.${signature}`;
}
