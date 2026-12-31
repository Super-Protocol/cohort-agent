import { type BoundaryMessage, inspectEnvelope, replaceSingleDataPart, sharedValidator } from '@cohort-agent/schemas';
import { remainingBudget } from './budget.js';
import { sharedDraftValidator } from './draft.js';
import { jcs, sha256Hex } from './hash.js';
import { normalise } from './normalise.js';
import { checkCount } from './rules/counts.js';
import { checkNoRecords } from './rules/no-records.js';
import { checkRequestBasis } from './rules/request-basis.js';
import { checkShare } from './rules/shares.js';
import { checkStringDiscipline, fieldPolicyFor } from './rules/string-discipline.js';
import { assertSealed, sealEnvelope } from './seal.js';
import {
  DEFAULT_LIMITS,
  DEFAULT_SHARE_ROUNDING_WIDTH,
  type EgressConfig,
  type EgressDecision,
  type EgressLimits,
  type EgressReceiptAttributes,
  type EgressRequest,
  type EgressRuleId,
  type SealedEnvelope,
} from './types.js';
import { toSets } from './vocabulary.js';

/**
 * The egress gateway: a deterministic function with no I/O, and the only path from `node` to the
 * network (architecture 5.2, ADR-004 decision 3).
 *
 * Rule order. ADR-004 lists the rules as schema -> strings -> records -> k -> rounding -> shares.
 * The pipeline below is that order with three refinements, all of which only ever reject more:
 *
 *  - the envelope check runs first, because DataPart discipline is a property of the envelope and
 *    not of any payload;
 *  - the request-basis check runs right after schema validation, because it needs typed fields and
 *    because a message that names no admitted exchange is not covered by any `k` at all;
 *  - normalisation (rules 4 and 5) runs before the string and record rules, so those rules see
 *    exactly the bytes that will cross, and the k, rounding and share rules then re-check the
 *    normalised value whatever produced it. Nothing is checked only in draft form, and the
 *    published schema is the last gate before the seal.
 *
 * Everything that returns, returns a receipt: a rejected message produces an `egress.message`
 * receipt naming the rule that fired, and a thrown error becomes an `internal-error` rejection
 * rather than an exception a caller might swallow.
 */
export function evaluateEgress(request: EgressRequest, config: EgressConfig): EgressDecision {
  try {
    return run(request, config);
  } catch (error) {
    // The error path must not throw in turn: a malformed session is exactly the case where a
    // caller most needs a decision back rather than an exception.
    const scope = request.session?.scope;
    return reject(request, 'internal-error', describeError(error), {
      k: scope?.minSampleSize ?? -1,
      width: scope?.roundingWidth ?? -1,
      suppressed: false,
      remaining: request.budget ? remainingBudget(request.budget) : -1,
    });
  }
}

interface ReceiptFacts {
  k: number;
  width: number;
  suppressed: boolean;
  remaining: number;
}

function run(request: EgressRequest, config: EgressConfig): EgressDecision {
  const { schema, session } = request;
  const limits: EgressLimits = { ...DEFAULT_LIMITS, ...config.limits };
  const k = session.scope.minSampleSize;
  const width = session.scope.roundingWidth;
  const shareWidth = session.scope.shareRoundingWidth ?? DEFAULT_SHARE_ROUNDING_WIDTH;
  const remaining = request.budget ? remainingBudget(request.budget) : -1;
  const facts: ReceiptFacts = { k, width, suppressed: false, remaining };

  // Rule 1a: DataPart only.
  const inspection = inspectEnvelope(request.envelope);
  if (!inspection.ok) {
    return reject(request, 'envelope-data-parts-only', inspection.reason ?? 'envelope rejected', facts);
  }
  if (inspection.dataParts.length !== 1) {
    return reject(
      request,
      'envelope-data-parts-only',
      `envelope carries ${inspection.dataParts.length} data parts, one is expected`,
      facts,
    );
  }
  const draftPayload = inspection.dataParts[0];

  // Rule 1b: the payload validates against the declared schema, in its draft form.
  const draftCheck = sharedDraftValidator().validate(schema, draftPayload);
  if (!draftCheck.valid) {
    return reject(request, 'schema-validation', draftCheck.errors.join('; '), facts);
  }

  // Rule 1c: the message references an admitted session.
  const basis = checkRequestBasis({
    schema,
    payload: draftPayload as BoundaryMessage,
    session,
    budget: request.budget,
    now: (config.now ?? Date.now)(),
  });
  if (!basis.ok) return reject(request, 'request-basis', basis.reason, facts);

  // Rule 1d: the boundary this session was admitted under is still in force.
  //
  // Before normalisation and before anything is sealed, because a message
  // refused for this reason must not have been rounded, suppressed or hashed:
  // what happened is that the officer moved the boundary, and the receipt says
  // exactly that and nothing about the content.
  if (config.policyHashInForce !== undefined && session.policyHash !== config.policyHashInForce) {
    return reject(request, 'boundary-in-force', BOUNDARY_CHANGED, facts);
  }

  // Rules 4 and 5: suppress, round, and turn shares into ranges.
  const payload = normalise(schema, draftPayload, { k, width, shareWidth });
  const canonical = jcs(payload);
  const hash = sha256Hex(canonical);
  if (payload.messageType === 'CohortResult') {
    facts.suppressed = payload.cohortSize.kind === 'suppressed';
  }

  // Rule 2: string discipline.
  const fieldPolicy = fieldPolicyFor(schema);
  const vocabulary = toSets(config.vocabulary);
  const strings = checkStringDiscipline(payload, fieldPolicy, vocabulary);
  if (!strings.ok) return reject(request, 'string-discipline', strings.reason, facts);

  // Rule 3: no records.
  const records = checkNoRecords(schema, payload, fieldPolicy, limits, Buffer.byteLength(canonical, 'utf8'));
  if (!records.ok) return reject(request, 'no-records', records.reason, facts);

  // Rules 4 and 5, enforced on the normalised value whatever produced it.
  if (payload.messageType === 'CohortResult') {
    const count = checkCount(payload.cohortSize, { k, width });
    if (!count.ok) return reject(request, count.rule, count.reason, facts);
    for (const entry of payload.dropoutFactor) {
      const share = checkShare(entry.share, shareWidth);
      if (!share.ok) {
        return reject(request, 'share-ranges', `${entry.criterionId}: ${share.reason}`, facts);
      }
    }
  }

  // Last gate: the published schema, over the bytes that will cross.
  const published = sharedValidator().validate(schema, payload);
  if (!published.valid) {
    return reject(request, 'output-schema', published.errors.join('; '), facts);
  }

  const sealed = sealEnvelope(replaceSingleDataPart(request.envelope, payload), hash, schema);
  return {
    decision: 'allow',
    sealed,
    payload,
    messageHash: hash,
    receipt: {
      'message.schema': schema,
      'message.hash': hash,
      'egress.k': k,
      'egress.width': width,
      'egress.suppressed': facts.suppressed,
      'budget.remaining': remaining < 0 ? remaining : remaining - 1,
      'egress.decision': 'allow',
    },
  };
}

function reject(request: EgressRequest, rule: EgressRuleId, reason: string, facts: ReceiptFacts): EgressDecision {
  return {
    decision: 'reject',
    rule,
    reason,
    receipt: {
      'message.schema': request.schema,
      // A rejected message is not stored: it may hold exactly the content that was refused, and
      // the bundle is publishable by construction. So `message.hash` names a message that
      // crossed, or nothing at all, which keeps ADR-006's verify step 7 literally true.
      'message.hash': '',
      'egress.k': facts.k,
      'egress.width': facts.width,
      'egress.suppressed': facts.suppressed,
      'budget.remaining': facts.remaining,
      'egress.decision': 'reject',
      'egress.rule': rule,
      'egress.reason': reason,
    },
  };
}

/**
 * The reason a message refused by `boundary-in-force` carries.
 *
 * A constant and not a sentence about the two hashes: the receipt is published,
 * the console reads the reason to say why a run stopped half-way, and the hashes
 * are already in the `handshake.policy.evaluate` and `policy.loaded` spans on
 * either side of it (ADR-010 §4.2, `session.closed`).
 */
export const BOUNDARY_CHANGED = 'boundary.changed';

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : 'non-error thrown';
}

/** What the gateway hands the pinned channel. The envelope is the sealed one, never the draft. */
export type PeerDispatch = (sealed: SealedEnvelope) => Promise<unknown>;

export interface EgressGateway {
  /**
   * Evaluate and, only if every rule allowed it, send. There is no overload that takes an
   * already-built envelope: a caller cannot reach the dispatch with anything the rules did not
   * produce, because the dispatch is not reachable from this object.
   */
  send(request: EgressRequest): Promise<EgressSendResult>;
}

export type EgressSendResult =
  | {
      decision: 'allow';
      messageHash: string;
      payload: BoundaryMessage;
      receipt: EgressReceiptAttributes;
      response: unknown;
    }
  | { decision: 'reject'; rule: EgressRuleId; reason: string; receipt: EgressReceiptAttributes };

export interface EgressGatewayOptions {
  dispatch: PeerDispatch;
  config: EgressConfig;
  /**
   * Called for every decision, allowed or rejected, before anything is dispatched. This is the
   * seam `apps/node` uses to open the `egress.message` span and to store the message that crossed;
   * the gateway stays free of OpenTelemetry and of the file system.
   */
  onDecision?: (decision: EgressDecision) => void | Promise<void>;
}

/**
 * Binds the rules to the one transport that may leave the perimeter. The dispatch is captured in
 * the closure and never handed back out, so this function is the chokepoint ADR-004 describes.
 */
export function createEgressGateway({ dispatch, config, onDecision }: EgressGatewayOptions): EgressGateway {
  return {
    async send(request: EgressRequest): Promise<EgressSendResult> {
      const decision = evaluateEgress(request, config);
      await onDecision?.(decision);
      if (decision.decision === 'reject') {
        return {
          decision: 'reject',
          rule: decision.rule,
          reason: decision.reason,
          receipt: decision.receipt,
        };
      }
      assertSealed(decision.sealed);
      const response = await dispatch(decision.sealed);
      return {
        decision: 'allow',
        messageHash: decision.messageHash,
        payload: decision.payload,
        receipt: decision.receipt,
        response,
      };
    },
  };
}
