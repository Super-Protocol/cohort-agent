import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import type { ExchangeRequest, ExchangeResponse } from '@cohort-agent/schemas';

import { exchangeHash, MAPPING_VERSION, parseExchangeRequest, toCedarRequest } from './authzen.js';
import { type EntityStore, hasEntity } from './entities.js';
import { BoundaryError } from './errors.js';
import type { PolicySet } from './policy-set.js';
import type { PolicyReceipts } from './receipts.js';

export type BoundaryDecision = 'permit' | 'deny';

export interface BoundaryEvaluation {
  readonly decision: BoundaryDecision;
  /** The ids of the policies that determined the answer, from the signed set. */
  readonly determiningPolicies: readonly string[];
  readonly exchangeHash: string;
  readonly policyHash: string;
  /**
   * The key that signed the set this decision was taken under (ADR-010 §2.5).
   *
   * Beside the meaning hash because the two are one fact about one set — the
   * officer's key for generation 0, the organization signing key after an apply —
   * and because an apply can land between a decision and whatever states it on
   * the wire (§2.2). A caller that went back to the engine for the signer would
   * be reading the set in force rather than the one it decided under, which is a
   * guess that is wrong exactly when it matters.
   */
  readonly policySignerKid: string;
  readonly entitiesHash: string;
  readonly engineVersion: string;
  readonly langVersion: string;
  /** The AuthZEN response, which is what goes on the wire and into the bundle. */
  readonly authzen: ExchangeResponse;
}

/**
 * The boundary one evaluation was taken under: the meaning hash of the set and
 * the key that signed it (ADR-010 §2.5).
 *
 * One type because it is one fact, carried from an evaluation to everything that
 * states which boundary decided — a hello, a passport, a remembered agreement —
 * rather than read off the engine again at each of those moments. The two
 * readings differ for exactly the window §2.2 creates, and in it the engine's
 * answer is about a set the exchange was never decided under (SUP-1402).
 */
export interface EvaluatedBoundary {
  readonly hash: string;
  readonly signer: string;
}

/** The set an evaluation ran against, as the two facts that name it. */
export function evaluatedBoundaryOf(evaluation: BoundaryEvaluation): EvaluatedBoundary {
  return { hash: evaluation.policyHash, signer: evaluation.policySignerKid };
}

/**
 * Which side ran the evaluation, and whether it was a real decision.
 *
 * `responder-probe` is a responder asking its own boundary what it would require
 * — the counter-proposal search (ADR-003 item 4). Those evaluations carry a
 * widened passport scope, so `verify` has to be able to tell them from the
 * round-1 decision or it would read the widened ceiling as a claim about the
 * passport.
 */
export type EvaluationSide = 'requester' | 'responder' | 'responder-probe';

/**
 * One organization's boundary: its signed policy set, its entity store and the
 * Cedar engine (ADR-003).
 *
 * Cedar is not fail-closed in the way a reader might assume. A principal absent
 * from the entity store evaluates as an entity with no attributes, and these
 * policies never dereference `principal.*`, so such a request is **allowed**
 * (measured in SUP-1240). The pre-checks below are therefore not belt and
 * braces: without them an unknown caller would be admitted. After evaluation the
 * engine refuses any answer that came with diagnostics errors, because a policy
 * that errored was skipped and the decision was reached with part of the
 * boundary missing.
 *
 * Every one of those refusals is an ERROR outcome, never DECLINED. Only a
 * genuine Deny from the engine is DECLINED.
 */
export class BoundaryEngine {
  constructor(
    readonly policySet: PolicySet,
    readonly entityStore: EntityStore,
  ) {}

  get policyHash(): string {
    return this.policySet.hash;
  }

  /**
   * Evaluate one exchange request against this organization's boundary.
   *
   * @throws {BoundaryError} on any pre-check or engine failure — an ERROR
   *   outcome, with the stage that failed.
   */
  async evaluate(args: {
    request: unknown;
    side: EvaluationSide;
    round: number;
    receipts?: PolicyReceipts;
    evaluationId?: string;
  }): Promise<BoundaryEvaluation> {
    const request = parseExchangeRequest(args.request);
    const cedarRequest = toCedarRequest(request);

    if (!hasEntity(this.entityStore, cedarRequest.principal)) {
      throw new BoundaryError(
        'principal-missing',
        `the principal ${cedarRequest.principal.type}::"${cedarRequest.principal.id}" is not in this organization's entity store`,
      );
    }
    if (!hasEntity(this.entityStore, cedarRequest.resource)) {
      throw new BoundaryError(
        'resource-missing',
        `the resource ${cedarRequest.resource.type}::"${cedarRequest.resource.id}" is not in this organization's entity store`,
      );
    }

    const evaluationId = args.evaluationId ?? `${this.policySet.organization}:${args.side}:${args.round}`;

    const answer = cedar.isAuthorized({
      principal: cedarRequest.principal,
      action: cedarRequest.action,
      resource: cedarRequest.resource,
      // The ten fields of ExchangeContext are exactly the schema's
      // ExchangeContext, and `validateRequest` below checks that against the
      // schema. Cedar's own `Context` type is a looser JSON shape, hence the cast.
      context: cedarRequest.context as unknown as cedar.Context,
      schema: this.policySet.schemaText,
      validateRequest: true,
      policies: { staticPolicies: { ...this.policySet.cedarPolicies } },
      entities: this.entityStore.entities,
    });

    if (answer.type === 'failure') {
      throw new BoundaryError(
        'engine',
        'Cedar refused the request',
        answer.errors.map((error) => error.message),
      );
    }
    if (answer.response.diagnostics.errors.length > 0) {
      throw new BoundaryError(
        'engine',
        'Cedar reported evaluation errors, so the decision was reached with part of the boundary missing',
        answer.response.diagnostics.errors.map((error) => `${error.policyId}: ${error.error.message}`),
      );
    }

    const determiningPolicies = [...answer.response.diagnostics.reason].sort();
    const evaluation: BoundaryEvaluation = {
      decision: answer.response.decision === 'allow' ? 'permit' : 'deny',
      determiningPolicies,
      exchangeHash: await exchangeHash(request),
      policyHash: this.policySet.hash,
      policySignerKid: this.policySet.signerKid,
      entitiesHash: this.entityStore.hash,
      engineVersion: cedar.getCedarVersion(),
      langVersion: this.policySet.cedarLangVersion,
      authzen: this.toAuthZen({ decision: answer.response.decision, determiningPolicies, evaluationId }),
    };

    args.receipts?.emit({
      name: 'handshake.policy.evaluate',
      attributes: {
        'exchange.hash': evaluation.exchangeHash,
        'policy.hash': evaluation.policyHash,
        'entities.hash': evaluation.entitiesHash,
        // Which action was decided, because one exchange is decided more than once: `Exchange` at
        // the handshake and `RunPsi` before a private set intersection runs on it (SUP-1274).
        // Without it a reader of the bundle sees two evaluations of one exchange and no way to
        // tell which crossing each permitted, and `verify` has no span to replay a run against.
        'cedar.action': cedarRequest.action.id,
        'cedar.decision': answer.response.decision,
        'cedar.diagnostics': determiningPolicies,
        'cedar.engine_version': evaluation.engineVersion,
        'cedar.lang_version': evaluation.langVersion,
        'cedar.mapping_version': MAPPING_VERSION,
        'evaluation.id': evaluationId,
        side: args.side,
        round: args.round,
        probe: args.side === 'responder-probe',
      },
    });

    return evaluation;
  }

  private toAuthZen(args: {
    decision: cedar.Decision;
    determiningPolicies: readonly string[];
    evaluationId: string;
  }): ExchangeResponse {
    const allowed = args.decision === 'allow';
    const matched = [...args.determiningPolicies];
    return {
      decision: allowed,
      context: {
        id: args.evaluationId,
        reason_admin: {
          cedar: {
            decision: args.decision,
            determining_policies: matched,
            engine_version: cedar.getCedarVersion(),
            lang_version: this.policySet.cedarLangVersion,
          },
          policyHash: this.policySet.hash,
          entitiesHash: this.entityStore.hash,
        },
        reason_user: {
          // The engine's own words. "No matching permit" is what Cedar means by
          // a deny with an empty reason set, and that is the line the storyboard
          // puts on screen for Lab B.
          en: allowed
            ? `Permitted by ${matched.join(', ')}.`
            : matched.length > 0
              ? `Forbidden by ${matched.join(', ')}.`
              : 'No boundary policy permits the proposed exchange.',
        },
      },
    };
  }
}

/**
 * A responder may return at most one counter-proposal, and only `minSampleSize`
 * and `roundingWidth` may move, only upward (ADR-003 item 4). Anything else is a
 * protocol violation, not a negotiation.
 */
export function applyCounterProposal(
  request: ExchangeRequest,
  counter: { minSampleSize: number; roundingWidth: number },
): ExchangeRequest {
  if (counter.minSampleSize < request.context.minSampleSize) {
    throw new BoundaryError(
      'request-mapping',
      `a counter-proposal may only raise minSampleSize: ${request.context.minSampleSize} -> ${counter.minSampleSize}`,
    );
  }
  if (counter.roundingWidth < request.context.roundingWidth) {
    throw new BoundaryError(
      'request-mapping',
      `a counter-proposal may only raise roundingWidth: ${request.context.roundingWidth} -> ${counter.roundingWidth}`,
    );
  }
  return {
    ...request,
    context: { ...request.context, minSampleSize: counter.minSampleSize, roundingWidth: counter.roundingWidth },
  };
}
