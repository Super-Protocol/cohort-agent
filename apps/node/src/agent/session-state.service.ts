import { Injectable } from '@nestjs/common';

import type { CohortAssessment, FeasibilityVerdict } from './contracts.js';

/**
 * What this node has concluded in the current session.
 *
 * It exists because `agent.model.call` records `prompt.hash` and
 * `completion.hash` and no text, by design, so the agent's conclusion is not
 * recoverable from the receipts — the node has to tell the dashboard what it
 * decided (`apps/dashboard/src/lib/session.ts`, `agentConclusion`). This is that
 * telling, and it is the honest version of it: typed state the node holds, not a
 * receipt, so `verify` cannot and does not check it.
 *
 * It stays inside the perimeter. The dashboard reads it over the node's localhost
 * surface; nothing here is a field of anything the egress gateway will accept.
 */
@Injectable()
export class SessionStateService {
  readonly #assessments = new Map<string, CohortAssessment>();
  readonly #verdicts = new Map<string, FeasibilityVerdict>();

  recordAssessment(assessment: CohortAssessment): void {
    this.#assessments.set(assessment.exchangeHash, assessment);
  }

  recordVerdict(verdict: FeasibilityVerdict): void {
    this.#verdicts.set(verdict.exchangeHash, verdict);
  }

  assessment(exchangeHash: string): CohortAssessment | null {
    return this.#assessments.get(exchangeHash) ?? null;
  }

  get assessments(): readonly CohortAssessment[] {
    return [...this.#assessments.values()];
  }

  get verdicts(): readonly FeasibilityVerdict[] {
    return [...this.#verdicts.values()];
  }

  /**
   * The line the dashboard shows inside the perimeter frame.
   *
   * Rendered from typed state rather than stored as a sentence: the node decided
   * a thing, and this is that thing written out, so it cannot say something the
   * assessment does not.
   */
  conclusionLine(exchangeHash: string): string | null {
    const assessment = this.#assessments.get(exchangeHash);
    if (assessment === undefined) return null;
    switch (assessment.decision) {
      case 'needs-lab':
        return `${assessment.labRequest?.attributeClass ?? 'an attribute class'} is not recorded in these notes; a laboratory is needed`;
      case 'answerable':
        return `every requested attribute class is recorded in these notes; no laboratory is needed`;
      case 'not-answerable':
        return `no note could be read for this request`;
    }
  }
}
