import { readFileSync } from 'node:fs';

import type { CohortCriteria } from '@cohort-agent/schemas';

import { PHARMA_BRIEF } from './local-records.js';

/**
 * Pharma's committed brief as `CohortCriteria` — the criteria the recording uses.
 *
 * Read from `data/synthetic/pharma/study-brief.json` rather than written out here,
 * so a suite asserting "the same criteria lead to the same decision" is asserting
 * it about the criteria the stand will send.
 */
export function committedCriteria(exchangeHash = 'a'.repeat(64)): CohortCriteria {
  const brief = JSON.parse(readFileSync(PHARMA_BRIEF, 'utf8')) as {
    purpose: string;
    outputKind: 'aggregate' | 'range' | 'psi-cardinality';
    attributeClasses: string[];
    criteria: CohortCriteria['criteria'];
  };
  return {
    messageType: 'CohortCriteria',
    exchangeHash,
    purpose: brief.purpose,
    outputKind: brief.outputKind,
    attributeClasses: brief.attributeClasses,
    criteria: brief.criteria,
  };
}
