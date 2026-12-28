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

import { loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import { CAMERA_COLUMNS, CAMERA_LINES, widthOf } from '../verify/brief.js';
import { assembleBundle } from '../verify/fetch.js';
import { renderText, linesOf as transcriptOf } from '../verify/render.js';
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
 * Two clauses cannot hold for a local run, and are expected to be reported rather than hidden: the
 * fixture roots carry no embedded TEE quote, and Pharma is attested by the Clinic's *gate*, which
 * keeps no receipt store, so nobody archives its evidence bundle. Both arrive as "not proven"
 * lines, which is the point of the distinction — the verdict is FAILED only for a check that ran
 * and came out wrong.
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
            apiKey: 'test-key',
            sampling: { temperature: 0, topP: 1, seed: 1, maxOutputTokens: 512 },
          },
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
      await writeFile(
        join(anchorDir, peer.organization, 'pack.json'),
        `${JSON.stringify(peer.packDocument, null, 2)}\n`,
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
   * The four edited bundles of the issue's acceptance criterion.
   *
   * Each is a copy of the verified bundle with one thing changed, and each produces its own failure
   * line: a tampered receipt is not reported as a broken manifest, and a widened token is not
   * reported as a boundary decision. The manifest is re-hashed over every edit on purpose —
   * catching a careless edit at step 1 would prove nothing about the signatures underneath it.
   */
  describe('a bundle that has been edited', () => {
    const edited = async (edit: (dir: string) => Promise<void>): Promise<VerifyReport> => {
      const copy = await mkdtemp(join(tmpdir(), 'cohort-verify-edited-'));
      await cp(bundleDir, copy, { recursive: true });
      await edit(copy);
      await rehash(copy);
      const edited = await verifyBundle(copy, { anchor });
      // The edit must not be what step 1 notices, or the rest of the claim is untested.
      expect(edited.steps.find((step) => step.id === 'manifest')?.status, renderText(edited)).toBe('ok');
      return edited;
    };

    it('reports a tampered receipt as a signature that does not verify', async () => {
      const result = await edited(async (dir) => {
        const path = join(dir, 'spans', 'clinic.otlp.json');
        const spans = JSON.parse(await readFile(path, 'utf8')) as unknown;
        const outcome = findAttributeValue(spans, 'cohort.outcome');
        expect(outcome).toBeDefined();
        // A value the session never wrote, so the edit cannot accidentally be a no-op.
        (outcome as { stringValue: string }).stringValue = 'ADMITTED-BY-EDIT';
        await writeFile(path, `${JSON.stringify(spans, null, 2)}\n`, 'utf8');
      });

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

    it('reports a swapped policy set as one that does not answer to the hash the receipt names', async () => {
      const result = await edited(async (dir) => {
        // Lab C's set is the demonstration's permissive one; putting it where the Clinic's was is
        // the swap the storyboard warns about, and it moves the meaning hash.
        await rm(join(dir, 'policies', 'clinic'), { recursive: true, force: true });
        await cp(join(dir, 'policies', 'lab-c'), join(dir, 'policies', 'clinic'), { recursive: true });
      });

      expect(result.verdict).toBe('FAILED');
      expect(result.failures.join('\n')).toMatch(
        /clinic: (the archived policy set does not load|.*archived set means)/,
      );
    });

    it('reports a widened token as a passport refusal, not as a boundary decision', async () => {
      const result = await edited(async (dir) => {
        const names = (await readdir(join(dir, 'tokens'))).filter((name) => name.endsWith('.jwt')).sort();
        expect(names.length).toBeGreaterThan(0);
        const path = join(dir, 'tokens', names[0] as string);
        await writeFile(path, `${widenScope((await readFile(path, 'utf8')).trim())}\n`, 'utf8');
      });

      expect(result.verdict).toBe('FAILED');
      expect(result.failures.join('\n')).toMatch(/passport\.(signature|scope-widened|malformed|key-mismatch)/);
      expect(result.failures.join('\n')).not.toMatch(/DECLINED/);
    });

    it('reports a mismatched digest where the digest is compared, not later', async () => {
      const result = await edited(async (dir) => {
        const path = join(dir, 'identity', 'lab-a.json');
        const document = JSON.parse(await readFile(path, 'utf8')) as { evidenceDigest: string };
        document.evidenceDigest = 'a'.repeat(64);
        await writeFile(path, `${JSON.stringify(document)}\n`, 'utf8');
      });

      expect(result.verdict).toBe('FAILED');
      expect(result.failures.join('\n')).toMatch(
        /lab-a: identity\/lab-a\.json does not verify|names digest a{64}|names another evidence digest/,
      );
    });
  });
});

/** The repository root, from `apps/verify/src/__tests__`. */
function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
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
