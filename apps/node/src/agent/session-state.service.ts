import type { CohortResult } from '@cohort-agent/schemas';
import { Injectable, Logger } from '@nestjs/common';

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
  readonly #logger = new Logger(SessionStateService.name);
  readonly #assessments = new Map<string, CohortAssessment>();
  readonly #verdicts = new Map<string, FeasibilityVerdict>();
  /** The cohort result of each exchange, as it crossed, and which way it went. */
  readonly #results = new Map<string, CrossedCohortResult>();
  readonly #running = new Map<string, Promise<void>>();

  /**
   * Track an agent run that is happening off a request.
   *
   * A `CohortCriteria` is acknowledged before the agent reads anything, so the run is nobody's
   * awaited promise and a rejection would be an unhandled one. This is where it is awaited: the
   * failure is logged with the exchange it belongs to, and `settled` is what a suite — or a
   * dashboard asking "is it still thinking" — waits on instead of waiting on an acknowledgement
   * that said nothing about the outcome.
   */
  begin(exchangeHash: string, run: Promise<unknown>): void {
    const tracked = run.then(
      () => undefined,
      (cause: unknown) => {
        // The detail stays in this node's log: an error from inside the perimeter is the one
        // thing that could carry a note across it.
        this.#logger.error(
          `the local agent failed for ${exchangeHash}: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      },
    );
    this.#running.set(exchangeHash, tracked);
    void tracked.finally(() => {
      if (this.#running.get(exchangeHash) === tracked) this.#running.delete(exchangeHash);
    });
  }

  /** Resolves when the run for this exchange has finished, or at once when none is running. */
  async settled(exchangeHash: string): Promise<void> {
    await this.#running.get(exchangeHash);
  }

  /** Resolves when every run this node started has finished. */
  async quiet(): Promise<void> {
    while (this.#running.size > 0) {
      await Promise.all([...this.#running.values()]);
    }
  }

  get running(): readonly string[] {
    return [...this.#running.keys()];
  }

  recordAssessment(assessment: CohortAssessment): void {
    this.#assessments.set(assessment.exchangeHash, assessment);
  }

  recordVerdict(verdict: FeasibilityVerdict): void {
    this.#verdicts.set(verdict.exchangeHash, verdict);
  }

  /**
   * The cohort result of an exchange, as it crossed this node's boundary (SUP-1284).
   *
   * Recorded by the side that released it, from the message the egress gateway produced, and by
   * the side that received it, from the message its gate admitted. Not rounded here and not
   * re-derived: it is already a bucket of the admitted width or a suppression marker below the
   * admitted `k`, and it is kept so the node's own screen can show the answer the session
   * produced. It stays inside the perimeter, like everything else in this service.
   */
  recordCohortResult(direction: 'in' | 'out', result: CohortResult): void {
    this.#results.set(result.exchangeHash, { direction, result });
  }

  /**
   * The result of the most recent exchange that produced one.
   *
   * One exchange per session in the storyboard, like the assessment and the verdict beside it, so
   * the screen shows what most recently crossed rather than a list it would have to choose from.
   */
  latestCohortResult(): CrossedCohortResult | null {
    return [...this.#results.values()].at(-1) ?? null;
  }

  /**
   * Every result that crossed, in the order it crossed.
   *
   * Read by the sessions list, which since ADR-010 §5.1 reports a row per session
   * this node holds: which session a result belongs to is the session its
   * **exchange** belongs to (`SessionRecorders.forExchange`), so the caller joins
   * the two rather than this service keeping a second answer to it.
   */
  get results(): readonly CrossedCohortResult[] {
    return [...this.#results.values()];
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
   * The line for the most recent assessment of this session.
   *
   * What `SessionViewService` reads: one exchange per session in the storyboard, and the screen
   * shows what the node most recently decided rather than a list it would have to choose from.
   */
  latestConclusionLine(): string | null {
    const latest = this.#assessments.size === 0 ? undefined : [...this.#assessments.keys()].at(-1);
    return latest === undefined ? null : this.conclusionLine(latest);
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

/** A `CohortResult` of this session and the direction it crossed in. */
export interface CrossedCohortResult {
  readonly direction: 'in' | 'out';
  readonly result: CohortResult;
}
