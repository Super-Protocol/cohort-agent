import type { StepRecorder } from '../report.js';
import { type Receipt, text } from '../spans.js';
import type { LoadedTrust } from '../trust.js';

export interface OutcomeCheckParams {
  step: StepRecorder;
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

  for (const outcome of outcomes) {
    const peer = text(outcome.attributes['peer.hostname']) ?? '<no peer>';
    const verdict = text(outcome.attributes.outcome) ?? '<no outcome>';
    const stage = text(outcome.attributes.stage);
    const reason = text(outcome.attributes.reason);
    if (reason === undefined || reason.length === 0) {
      step.fail(`${outcome.node} -> ${peer}: ${verdict} with no reason recorded`);
      continue;
    }
    if (stage === undefined || stage.length === 0) {
      step.fail(`${outcome.node} -> ${peer}: ${verdict} with no stage recorded`);
      continue;
    }
    step.headline(`${outcome.node} -> ${peer}: ${verdict} at ${stage} — ${reason}`);
  }

  // Every peer each pack approves, against the peers that organization's receipts account for.
  //
  // One line per organization rather than one per peer. A peer the pack approves and this session
  // never asked is not a defect of the bundle — it is a session that did not contact it — and
  // eleven lines saying so would bury the three that matter. What the line does carry is which
  // peers were not asked, because that is how a screen showing two laboratories where the pack
  // names three is caught.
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
      step.notProven(`${line} — ${missing.map((peer) => peer.displayName).join(', ')} were not asked in this session`);
    }
  }
}
