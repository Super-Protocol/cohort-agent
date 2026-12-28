import type { ExchangeRequest } from '@cohort-agent/schemas';

import type { BoundaryEngine } from './engine.js';
import { applyCounterProposal } from './engine.js';
import type { PolicyReceipts } from './receipts.js';

/**
 * The round numbers a responder may offer back (ADR-003 item 4: only
 * `minSampleSize` and `roundingWidth`, only upward, and at most once).
 *
 * A fixed ladder rather than a search, for two reasons. A counter-proposal is a
 * number a human reads off a screen, so it should be one a human would have
 * written; and a ladder assumes nothing about the policy set — in particular not
 * that a policy is monotone in `minSampleSize`, which Cedar does not guarantee
 * and a privacy officer is free to break.
 */
export const COUNTER_PROPOSAL_LADDER = [10, 20, 25, 50, 100, 250, 500, 1000] as const;

export interface CounterProposal {
  readonly minSampleSize: number;
  readonly roundingWidth: number;
}

/**
 * The smallest proposal on the ladder that **this** organization's own boundary
 * permits, or `undefined` when nothing on it does.
 *
 * The probe widens the passport scope in the context it evaluates, because the
 * passport ceiling and floor are the *requester's* constraint on its own
 * delegation, not the responder's boundary: the question here is "what would my
 * policies require of this exchange", and the requester then answers "and is that
 * inside the scope I was delegated" by evaluating the counter-proposal under its
 * real scope. That second evaluation is the one that refuses Lab B's 50 in the
 * storyboard, through `within-passport-ceiling`, and it is a policy decision on
 * the requester's side rather than a guess on the responder's.
 *
 * Every probe is a real evaluation with its own receipt, its own evaluation id
 * and its own exchange hash, recorded as `side: 'responder-probe'` so that
 * `verify` replays it as the question it was and never reads the widened ceiling
 * as a claim about the passport.
 */
export async function proposeCounter(args: {
  engine: BoundaryEngine;
  request: ExchangeRequest;
  receipts?: PolicyReceipts;
  /**
   * Where each probe's canonical request goes, so `verify` can replay the question (ADR-006
   * decision 5). A probe whose request is not archived is a receipt a reader has to take on trust,
   * which is exactly what this bundle exists not to ask of anybody.
   */
  archive?: (probe: { exchangeHash: string; request: ExchangeRequest }) => Promise<void> | void;
}): Promise<CounterProposal | undefined> {
  const { engine, request, receipts } = args;
  const candidates = COUNTER_PROPOSAL_LADDER.filter((value) => value > request.context.minSampleSize);

  for (const [index, minSampleSize] of candidates.entries()) {
    const probe = withWidenedScope(
      applyCounterProposal(request, { minSampleSize, roundingWidth: request.context.roundingWidth }),
      minSampleSize,
    );
    const evaluation = await engine.evaluate({
      request: probe,
      side: 'responder-probe',
      round: 1,
      receipts,
      evaluationId: `${engine.policySet.organization}:responder-probe:${index}:k${minSampleSize}`,
    });
    await args.archive?.({ exchangeHash: evaluation.exchangeHash, request: probe });
    if (evaluation.decision === 'permit') {
      return { minSampleSize, roundingWidth: request.context.roundingWidth };
    }
  }
  return undefined;
}

function withWidenedScope(request: ExchangeRequest, minSampleSize: number): ExchangeRequest {
  return {
    ...request,
    context: {
      ...request.context,
      passportKMin: Math.min(request.context.passportKMin, minSampleSize),
      passportKMax: Math.max(request.context.passportKMax, minSampleSize),
    },
  };
}
