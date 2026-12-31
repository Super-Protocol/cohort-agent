import { column, type DisplayNames, exchangesLine, fit, plural, refusalWords, widthOf } from '../brief.js';
import type { StepRecorder } from '../report.js';
import { type Receipt, text } from '../spans.js';
import type { LoadedTrust } from '../trust.js';

export interface OutcomeCheckParams {
  step: StepRecorder;
  /** One name per party on screen (SUP-1287). */
  names: DisplayNames;
  receipts: readonly Receipt[];
  trusts: readonly LoadedTrust[];
  /** Node name to the hostname its part names, so an outcome can be attributed to a peer. */
  hosts: ReadonlyMap<string, string>;
}

/**
 * Step 10 — the outcome of every peer this session put a proposal to, with its reason.
 *
 * The storyboard's claim is three different answers to one proposal, each decided where the design
 * says it is decided: Lab A ADMITTED, Lab B DECLINED, Lab C BLOCKED. This step does not hard-code
 * those three names — it reads the peers out of each organization's own officer-signed pack and
 * asserts that every one of them is accounted for by a signed `handshake.outcome` span with a
 * stage and a reason.
 *
 * Which is the stronger assertion, and the one the last scene needs: a peer the pack approves and
 * the receipts say nothing about is a laboratory that was never asked, and a screen showing two
 * outcomes where the pack names three is the gap SUP-1282 closes. An outcome with no reason is a
 * failure rather than an absence — ADR-001 item 5 is that a refusal always says which step
 * refused it.
 */
export function checkOutcomes(params: OutcomeCheckParams): void {
  const { step } = params;
  const outcomes = params.receipts.filter((receipt) => receipt.name === 'handshake.outcome');
  if (outcomes.length === 0) {
    step.missing('the bundle carries no handshake.outcome span, so no peer verdict is recorded');
    return;
  }

  // One line per pair of parties on camera, not one per exchange.
  //
  // A session puts the same proposal through several rounds — a probe, a counter-proposal, the
  // answer — and each round is its own signed `handshake.outcome`. All of them are checked and all
  // of them are printed by `--verbose`; what the closing scene is about is how the pair ended up,
  // so the default form prints the last verdict once per (node, peer) and the receipts behind it
  // stay one flag away (SUP-1287).
  const exchanges = new Map<string, Receipt[]>();
  for (const outcome of outcomes) {
    const peer = text(outcome.attributes['peer.hostname']) ?? '<no peer>';
    const verdict = text(outcome.attributes.outcome) ?? '<no outcome>';
    const reason = text(outcome.attributes.reason);
    const stage = text(outcome.attributes.stage);
    const spoken = `${params.names.ofNode(outcome.node)} -> ${params.names.ofHost(peer)}`;
    if (reason === undefined || reason.length === 0) {
      step.fail(
        `${outcome.node} -> ${peer}: ${verdict} with no reason recorded`,
        undefined,
        fit(`${spoken}  ${verdict} — no reason recorded`),
      );
      continue;
    }
    if (stage === undefined || stage.length === 0) {
      step.fail(
        `${outcome.node} -> ${peer}: ${verdict} with no stage recorded`,
        undefined,
        fit(`${spoken}  ${verdict} — no stage recorded`),
      );
      continue;
    }
    const pair = `${outcome.node} -> ${peer}`;
    exchanges.set(pair, [...(exchanges.get(pair) ?? []), outcome]);
  }

  const pairWidth = Math.max(0, ...[...exchanges.keys()].map((pair) => widthOf(pairWords(params, pair))));
  const finals: string[] = [];
  for (const [pair, rounds] of exchanges) {
    const last = rounds[rounds.length - 1] as Receipt;
    const verdict = text(last.attributes.outcome) ?? '<no outcome>';
    finals.push(verdict);
    // Among the rounds of the refusal the pair ended on, the one that says so in the fewest words:
    // the same refusal is recorded once as the clause that refused it and once with the whole
    // comparison behind it, and a frame has room for the clause.
    //
    // Brevity picks between two spellings of ONE refusal, which is why the candidates are the last
    // round's own stage and not every round that came out the same way (SUP-1361). A session that
    // asked repeatedly — SUP-1285's retry against a gateway that intermittently failed the evidence
    // read — records a stage the pair did not end on, and `pin.transport` is shorter than
    // `digest.not-approved` without being what the pair was decided by. The verdict is read off the
    // last round, so the shortest reason across stages is a line that contradicts the verdict it
    // accompanies: `BLOCKED — pin transport` beside a refusal taken at `attestation.digest`.
    const stage = bareStage(text(last.attributes.stage));
    const briefest = rounds
      .filter(
        (round) =>
          text(round.attributes.outcome) === text(last.attributes.outcome) &&
          bareStage(text(round.attributes.stage)) === stage,
      )
      .reduce((shortest, round) =>
        widthOf(text(round.attributes.reason) ?? '') < widthOf(text(shortest.attributes.reason) ?? '')
          ? round
          : shortest,
      );

    for (const round of rounds) {
      const line = `${round.node} -> ${text(round.attributes['peer.hostname']) ?? '<no peer>'}: ${text(round.attributes.outcome)} at ${text(round.attributes.stage)} — ${text(round.attributes.reason)}`;
      if (round === briefest) {
        step.headline(line, undefined, cameraLine({ params, pair, pairWidth, verdict, round }), 'exchanges');
      } else {
        step.pass(line);
      }
    }
  }

  // And the one line the seven of them fold to, where a frame cannot hold seven.
  //
  // Written here rather than in the renderer, and written after the loop, because it is a claim
  // about the set: how the exchanges came out is not something the third one's line could say. The
  // exchanges are the first enumeration to fold, because they are the longest and because what a
  // reader needs off a frame too small for them is that all of them were replayed and how they came
  // out — not four of the seven, every one of them the Clinic sending (SUP-1290).
  if (finals.length > 0) step.collapse('exchanges', exchangesLine(finals));

  // Every peer each pack approves, against the peers that organization's receipts account for.
  //
  // One line per organization in `--verbose`, and one line for the lot on camera. A peer the pack
  // approves and this session never asked is not a defect of the bundle — it is a session that did
  // not contact it — and four lines saying so would bury the three outcomes that matter. What the
  // camera line keeps is the reason and the count, which is what makes a screen showing two
  // laboratories where the pack names three catchable.
  let notAsked = 0;
  let organizations = 0;
  for (const trust of params.trusts) {
    const own = params.hosts.get(trust.organization);
    const peers = trust.peers.filter((peer) => peer.hostname !== own);
    if (peers.length === 0) continue;

    const asked = peers.filter((peer) =>
      outcomes.some(
        (outcome) => outcome.node === trust.organization && text(outcome.attributes['peer.hostname']) === peer.hostname,
      ),
    );
    const missing = peers.filter((peer) => !asked.includes(peer));
    const line = `${trust.organization}: ${asked.length} of ${peers.length} approved peer(s) accounted for`;
    if (missing.length === 0) {
      step.pass(line);
    } else {
      notAsked += missing.length;
      organizations += 1;
      step.notProven(
        `${line} — ${missing.map((peer) => peer.displayName).join(', ')} were not asked in this session`,
        undefined,
        false,
        PEERS_NOT_ASKED,
      );
    }
  }
  if (notAsked > 0) {
    step.notProven(
      `${plural(notAsked, 'approved peer')} of ${plural(organizations, 'organization')} were not asked in this session`,
      { notAsked, organizations },
      undefined,
      PEERS_NOT_ASKED,
    );
  }
}

/**
 * The stage a round refused at, in one spelling.
 *
 * A stage travels in either of two: bare, as the verifier wrote it on its own span (`digest`), or
 * prefixed, as the node's outcome carries it (`attestation.digest`). They are the same stage — the
 * pair of rounds the brevity rule chooses between — and the dashboard normalises them the same way
 * for the same reason (`stepOfStage`, apps/dashboard/src/lib/board/compose.ts).
 */
function bareStage(stage: string | undefined): string {
  const name = stage ?? '';
  return name.startsWith(ATTESTATION) ? name.slice(ATTESTATION.length) : name;
}

const ATTESTATION = 'attestation.';

/** The fold the per-organization lines name, and the one line that carries their count. */
const PEERS_NOT_ASKED = 'peers-not-asked';

/** `Clinic -> Lab B`, in the names the packs approved. */
function pairWords(params: OutcomeCheckParams, pair: string): string {
  const [node, peer] = pair.split(' -> ');
  return `${params.names.ofNode(node ?? '')} -> ${params.names.ofHost(peer ?? '')}`;
}

/**
 * How a pair ended up, in a frame.
 *
 * ADR-008 is why BLOCKED carries "0 bytes of payload": a refusal at the attestation step happens
 * before any payload exists, and a reader of the frame has no other way to tell it apart from a
 * policy decision taken over a proposal that was actually read.
 */
function cameraLine(args: {
  params: OutcomeCheckParams;
  pair: string;
  pairWidth: number;
  verdict: string;
  round: Receipt;
}): string {
  const reason = refusalWords(text(args.round.attributes.reason) ?? '');
  const payload = args.verdict === 'BLOCKED' ? ', 0 bytes of payload' : '';
  const subject = `${column(pairWords(args.params, args.pair), args.pairWidth)}  ${args.verdict} — `;
  return `${subject}${fit(reason, 98 - widthOf(subject) - widthOf(payload))}${payload}`;
}
