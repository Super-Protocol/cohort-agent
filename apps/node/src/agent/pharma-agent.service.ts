import type { CohortCriteria, CohortResult, ExchangeProposal } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import type { FeasibilityVerdict } from './contracts.js';
import { loadStudyBrief, parseStudyBrief, type StudyBrief } from './study-brief.js';
import { CRITERION_VOCABULARY } from './vocabulary.js';

/**
 * Pharma's side: the agent that puts the question and reads the answer.
 *
 * Two methods, and neither of them calls a model. The criteria Pharma sends are
 * drawn from a closed vocabulary and its study brief is already typed, so there
 * is nothing here to read out of prose; the answer it gets back is a
 * `CohortResult`, which is a range, a share range and some hashes. Putting a
 * model on this side would add a source of non-determinism to a step that has no
 * ambiguity in it, and the recording's claim is that the same criteria lead to
 * the same decision across runs (docs/local-agent.md, "Why only one side reasons").
 *
 * What this side does do is refuse: a brief naming a criterion or a purpose
 * outside the vocabulary never becomes a message, and a result whose provenance
 * does not hold together never becomes a verdict.
 */
@Injectable()
export class PharmaAgentService {
  readonly #logger = new Logger(PharmaAgentService.name);
  #brief: StudyBrief | null = null;

  constructor(@Inject(NODE_CONFIG) private readonly config: NodeConfig) {}

  /**
   * Whether this deployment asks anything at all.
   *
   * Three of the five organizations do not: a laboratory answers and the Clinic answers, and only
   * the sponsor holds a brief. It is what the driver keys off, so it must not throw.
   */
  get hasBrief(): boolean {
    return this.config.study !== null || this.config.studyBriefFile !== null;
  }

  /**
   * The brief, from the signed pack.
   *
   * The pack is where everything organization-specific lives (ADR-007 item 6), and a brief is as
   * organization-specific as a dataset pointer: a chart value would be rendered into the manifest
   * and every role would then attest to a different digest. `COHORT_STUDY_BRIEF` stays as a file
   * override for development and for the suites, which run against the committed
   * `data/synthetic/pharma/study-brief.json` the pack is built from.
   */
  get brief(): StudyBrief {
    if (this.#brief === null) {
      if (this.config.study !== null) {
        this.#brief = parseStudyBrief(this.config.study, 'the pack’s study section');
      } else if (this.config.studyBriefFile !== null) {
        this.#brief = loadStudyBrief(this.config.studyBriefFile);
      } else {
        throw new Error('this deployment carries no study brief');
      }
    }
    return this.#brief;
  }

  /**
   * The exchange this brief proposes, as the handshake's context.
   *
   * `rawRecords` and `freeText` are false and are not the brief's to set: they are what the two
   * `forbid` policies read, and a requester that could declare them true would be proposing an
   * exchange no boundary in this application permits.
   */
  proposal(): ExchangeProposal {
    const brief = this.brief;
    return {
      outputKind: brief.outputKind,
      minSampleSize: brief.minSampleSize,
      roundingWidth: brief.roundingWidth,
      attributeClasses: [...brief.attributeClasses],
      rawRecords: false,
      freeText: false,
      purpose: brief.purpose,
    };
  }

  /** The typed question, ready for the egress gateway. */
  criteriaFor(exchangeHash: string): CohortCriteria {
    const brief = this.brief;

    if (!CRITERION_VOCABULARY.purposes.includes(brief.purpose as never)) {
      throw new Error(`the brief's purpose "${brief.purpose}" is not in the policy vocabulary`);
    }
    for (const criterion of brief.criteria) {
      if (!CRITERION_VOCABULARY.criterionIds.includes(criterion.id as never)) {
        throw new Error(`the brief names criterion "${criterion.id}", which is not in the policy vocabulary`);
      }
    }

    return {
      messageType: 'CohortCriteria',
      exchangeHash,
      purpose: brief.purpose,
      outputKind: brief.outputKind,
      attributeClasses: [...brief.attributeClasses],
      criteria: brief.criteria.map((criterion) => ({
        id: criterion.id,
        op: criterion.op,
        value: Array.isArray(criterion.value) ? [...criterion.value] : criterion.value,
      })),
    };
  }

  /**
   * What Pharma makes of the answer.
   *
   * `below-target` is a judgement about the study, not about the sender: a range
   * whose *upper* bound is under the brief's `minSampleSize` cannot contain a
   * usable cohort however the sender rounded it. A suppressed count is not a
   * refusal either — it is the sender saying the number is below its own `k`, and
   * the verdict records that rather than guessing a number.
   */
  consume(result: CohortResult): FeasibilityVerdict {
    const brief = this.brief;
    const dropout = result.dropoutFactor.map((entry) => ({
      criterionId: entry.criterionId,
      low: entry.share.low,
      high: entry.share.high,
    }));
    const provenance = {
      policyHash: result.provenance.policyHash,
      ...(result.provenance.psiResultHash === undefined ? {} : { psiResultHash: result.provenance.psiResultHash }),
    };

    if (result.cohortSize.kind === 'suppressed') {
      this.#logger.log(`${result.exchangeHash}: suppressed below k=${result.cohortSize.k}`);
      return {
        studyId: brief.studyId,
        exchangeHash: result.exchangeHash,
        verdict: 'suppressed',
        suppressedBelow: result.cohortSize.k,
        dropout,
        provenance,
      };
    }

    const { low, high, width } = result.cohortSize;
    const verdict = high < brief.minSampleSize ? 'below-target' : 'feasible';
    this.#logger.log(`${result.exchangeHash}: ${verdict}, cohort ${low}-${high}`);
    return {
      studyId: brief.studyId,
      exchangeHash: result.exchangeHash,
      verdict,
      cohortSize: { low, high, width },
      dropout,
      provenance,
    };
  }
}
