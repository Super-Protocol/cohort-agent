import type { BoundaryMessage, SchemaName } from '@cohort-agent/schemas';
import type { DraftCohortResult } from './draft.js';
import { normaliseCount } from './rules/counts.js';
import { normaliseShare } from './rules/shares.js';

export interface NormalisationPolicy {
  k: number;
  width: number;
  shareWidth: number;
}

/**
 * Rules 4 and 5 applied to whatever the node handed over: an exact count becomes a suppression
 * marker or a bucket, an exact share becomes a share range, and a value that is already in
 * boundary form is passed through for the enforcement step to check.
 */
export function normalise(name: SchemaName, payload: unknown, policy: NormalisationPolicy): BoundaryMessage {
  if (name !== 'CohortResult') return payload as BoundaryMessage;
  const draft = payload as DraftCohortResult;
  return {
    ...draft,
    cohortSize: normaliseCount(draft.cohortSize, policy),
    dropoutFactor: draft.dropoutFactor.map((entry) => ({
      criterionId: entry.criterionId,
      share: normaliseShare(entry.share, policy.shareWidth),
    })),
  } as BoundaryMessage;
}
