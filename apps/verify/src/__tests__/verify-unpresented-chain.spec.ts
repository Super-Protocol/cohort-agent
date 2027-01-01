import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadTrustAnchor, type TrustAnchor } from '../verify/anchor.js';
import type { Finding, StepStatus } from '../verify/report.js';
import { verifyBundle } from '../verify/verify.js';
import { writeLateStopSession } from './fixtures/session-window.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
let anchor: TrustAnchor;

beforeAll(async () => {
  anchor = await loadTrustAnchor(join(repoRoot, 'policies'));
});

/**
 * The holder binding of a chain the bundle records no presentation of (SUP-1450, found on the 0.2.3
 * rollout).
 *
 * Step 6 held every chain to a stored `HandshakeProve` signed by the key its leaf is bound to. The
 * order of one leg makes that impossible for some of them: the requester mints the passport for the
 * round **before** the hello, `HandshakeHello` carries only the exchange hash, and the request body
 * travels with `HandshakeProve` — which is signed only once the callee has answered that hello with
 * a challenge. A leg turned away before the prove round therefore leaves the minted chain archived,
 * as a refusal a reader can replay must be, and no proof of it anywhere: not lost with a restart,
 * never signed. On the five-host assembly of `s-cohort` that was three of four chains, each
 * reported as a part the bundle has to carry and does not, and each making a complete assembly
 * INCOMPLETE.
 *
 * The line is drawn at **presented**, which `Clock.from` is the bundle's record of. An acceptance
 * and a refusal both say the chain reached the prove round — the callee writes its refusal
 * `passport.verify` after it has archived the caller's proof — so for either the proof belongs in
 * the bundle and its absence stays a missing part. A supersession and the window fallback say
 * nothing of the kind. Nothing else about the chain is relaxed: it is still verified, still held to
 * narrowing, and still judged at the instant the bundle names.
 */
describe('a passport chain with no record of being presented', () => {
  const findingsOf = async (dir: string): Promise<readonly Finding[]> => {
    const report = await verifyBundle(dir, { anchor });
    return report.steps.find((entry) => entry.id === 'passports')?.findings ?? [];
  };

  const linesOf = async (dir: string, status: StepStatus): Promise<string[]> =>
    (await findingsOf(dir)).filter((finding) => finding.status === status).map((finding) => finding.line);

  /** Every `missing` and `failed` line that is about the holder binding rather than about the rest. */
  const aboutTheProof = (lines: readonly string[]): string[] => lines.filter((line) => line.includes('HandshakeProve'));

  /** One chain, nothing in the bundle presenting it, and no proof of its holder key. */
  const unpresented = { stoppedAfterSeconds: 0, acceptanceReceipt: false, handshakeProof: false } as const;

  it('is not reported as a part the bundle has to carry', async () => {
    const session = await writeLateStopSession(unpresented);

    expect(aboutTheProof(await linesOf(session.dir, 'missing'))).toEqual([]);
    expect(await linesOf(session.dir, 'failed')).toEqual([]);
    const notProven = (await linesOf(session.dir, 'not-proven')).join('\n');
    expect(notProven).toContain('no stored HandshakeProve is signed by');
    // The SUP-1448 fallback line is untouched beside it: the two are separate claims about the
    // same chain, and a reader needs both.
    expect(notProven).toContain('carry no passport.verify receipt accepting them and nothing in the bundle ends');
    // And the chain itself still verifies and still narrows.
    expect((await linesOf(session.dir, 'ok')).join('\n')).toContain('1 link(s), depth 0');
  }, 30_000);

  it('counts them on one line, for a frame that holds no more', async () => {
    const session = await writeLateStopSession(unpresented);

    const findings = await findingsOf(session.dir);
    const carrier = findings.find((finding) => finding.line.includes('carry no HandshakeProve'));
    expect(carrier?.line).toContain('1 of 1 passport chain(s)');
    expect(carrier?.line).toContain('no record of them being presented either');
    // The per-chain line folds into it: the frame carries the count, `--verbose` the key and the
    // exchange. The fold is named from both sides, so the carrier is checked and not assumed.
    expect(typeof carrier?.brief).toBe('string');
    const folded = findings.filter((finding) => finding.brief === false && finding.fold === carrier?.fold);
    expect(folded).toHaveLength(1);
  }, 30_000);

  it('is still a part the bundle has to carry where a node accepted the chain', async () => {
    // The check stays load-bearing wherever it can be asked at all: the receiving node wrote its
    // `passport.verify` for this chain, so the chain was presented, so the proof it was presented
    // with belongs in the bundle. A fix that simply stopped asking would pass the cases above and
    // fail this one.
    const session = await writeLateStopSession({ handshakeProof: false, acceptedAfterSeconds: 60 });

    expect(aboutTheProof(await linesOf(session.dir, 'missing')).join('\n')).toContain(
      'no stored HandshakeProve is signed by',
    );
  }, 30_000);

  it('is still a part the bundle has to carry where a peer refused the chain', async () => {
    // A refusal is written at the prove round, after `inbound-handshake.service.ts` archived the
    // caller's proof — so the proof provably existed in two parts of the bundle and its absence is
    // a lost artefact, not a proof nobody signed. `refused` therefore stays on the strict side of
    // the line with `accepted` (SUP-1450 review).
    const session = await writeLateStopSession({
      acceptanceReceipt: false,
      refusedAfterSeconds: 60,
      handshakeProof: false,
    });

    expect(aboutTheProof(await linesOf(session.dir, 'missing')).join('\n')).toContain(
      'no stored HandshakeProve is signed by',
    );
    // And it is reported as a missing part rather than folded into the count.
    expect(aboutTheProof(await linesOf(session.dir, 'not-proven'))).toEqual([]);
  }, 30_000);

  it('tells the two apart inside one bundle', async () => {
    // Two chains for one exchange, as Pharma's passports on the stand are: the retry was accepted
    // and the chain it superseded never was. With the proof of that exchange left out of the
    // bundle the accepted chain is a missing part and the superseded one is not, which is the
    // whole of the rule in one assembly.
    const session = await writeLateStopSession({
      acceptanceReceipt: false,
      supersededAfterSeconds: 5 * 60,
      handshakeProof: false,
    });

    const missing = aboutTheProof(await linesOf(session.dir, 'missing'));
    expect(missing).toHaveLength(1);
    expect(missing[0]).toContain(`(${session.supersededByJti})`);
    expect((await linesOf(session.dir, 'not-proven')).join('\n')).toContain(
      '1 of 2 passport chain(s) carry no HandshakeProve',
    );
  }, 30_000);

  it('says nothing at all about a bundle that carries its proofs', async () => {
    const session = await writeLateStopSession({ acceptanceReceipt: false, supersededAfterSeconds: 5 * 60 });

    const complaints = (await findingsOf(session.dir))
      .filter((finding) => finding.status !== 'ok')
      .map((finding) => finding.line);
    expect(aboutTheProof(complaints)).toEqual([]);
    // What the step does say about the proof is that it verified against its own identity key.
    expect((await linesOf(session.dir, 'ok')).join('\n')).toContain('HandshakeProve signed by');
  }, 30_000);
});
