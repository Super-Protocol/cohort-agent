import { ExchangeContext, ExchangeRequest, exchangeRequestSchema, sha256Schema } from '@cohort-agent/schemas';

import { CEDAR_ENTITY_TYPES, CEDAR_NAMESPACE } from './cedar-schema.js';
import { BoundaryError } from './errors.js';
import { type JsonValue, sha256OfJson } from './hash.js';

/**
 * AuthZEN is the wire shape, Cedar is the engine shape, and the whole of the
 * translation is the two closed tables below (architecture 4.3, ADR-003 item 3).
 *
 * It is a table and not a case transform on purpose: `exchangeHash` is taken
 * over the AuthZEN JSON, so a mapping that silently coerced `run-psi` into
 * `RunPsi` by rule would not move the hash the two sides compare, and a change
 * in the mapping would go unnoticed. An unknown name is an error.
 *
 * The table is versioned: `MAPPING_VERSION` is recorded in every policy set's
 * signed manifest and in every `handshake.policy.evaluate` receipt, so a change
 * to it is visible to the privacy officer who signs and to `verify`, which
 * replays with it. It is deliberately *not* folded into the meaning hash, whose
 * inputs ADR-003 fixes as the policy AST, the schema JSON and the Cedar
 * language version.
 */
export const MAPPING_VERSION = 1;

const ACTION_BY_NAME: Readonly<Record<string, string>> = Object.freeze({
  exchange: 'Exchange',
  'run-psi': 'RunPsi',
  delegate: 'Delegate',
});

const ENTITY_TYPE_BY_NAME: Readonly<Record<string, string>> = Object.freeze({
  agent: CEDAR_ENTITY_TYPES.agent,
  dataset: CEDAR_ENTITY_TYPES.dataset,
});

/** Cedar's plain entity uid shape, without the `__entity` escape. */
export interface CedarEntityUid {
  readonly type: string;
  readonly id: string;
}

export interface CedarAuthorizationRequest {
  readonly principal: CedarEntityUid;
  readonly action: CedarEntityUid;
  readonly resource: CedarEntityUid;
  readonly context: ExchangeContext;
}

/**
 * The hash that appears in the handshake proof, the passport and the receipts.
 *
 * Taken over the canonical AuthZEN JSON — the document both sides agreed on —
 * never over the Cedar request derived from it, and with the same function the
 * gate uses to check that the body of a `HandshakeProve` is the request its
 * `HandshakeHello` announced (SUP-1242).
 */
export function exchangeHash(request: ExchangeRequest): Promise<string> {
  return sha256OfJson(request as unknown as JsonValue);
}

/**
 * Validate an exchange request against the published schema.
 *
 * A request the schema does not describe is an ERROR, never a Deny: a silently
 * denied handshake is indistinguishable from a correctly denied one, and only
 * one of the two is a privacy decision (ADR-003 item 4).
 */
export function parseExchangeRequest(value: unknown): ExchangeRequest {
  const parsed = exchangeRequestSchema.safeParse(value);
  if (!parsed.success) {
    throw new BoundaryError(
      'request-schema',
      'the exchange request does not match the published schema',
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    );
  }
  return parsed.data;
}

/** Map a validated AuthZEN request onto the arguments of a Cedar request. */
export function toCedarRequest(request: ExchangeRequest): CedarAuthorizationRequest {
  const action = ACTION_BY_NAME[request.action.name];
  if (action === undefined) {
    throw new BoundaryError('request-mapping', `unknown action name "${request.action.name}"`);
  }
  const principalType = ENTITY_TYPE_BY_NAME[request.subject.type];
  if (principalType === undefined) {
    throw new BoundaryError('request-mapping', `unknown subject type "${request.subject.type}"`);
  }
  const resourceType = ENTITY_TYPE_BY_NAME[request.resource.type];
  if (resourceType === undefined) {
    throw new BoundaryError('request-mapping', `unknown resource type "${request.resource.type}"`);
  }
  return {
    principal: { type: principalType, id: request.subject.id },
    action: { type: `${CEDAR_NAMESPACE}::Action`, id: action },
    resource: { type: resourceType, id: request.resource.id },
    // The context goes across unchanged: the schema's ExchangeContext and the
    // AuthZEN context are the same ten fields by design, and Cedar validates
    // them against the schema when `validateRequest` is on.
    context: { ...request.context },
  };
}

/** Narrow a value to the digest form the handshake carries. */
export function assertSha256(value: string, what: string): string {
  const parsed = sha256Schema.safeParse(value);
  if (!parsed.success) throw new BoundaryError('request-mapping', `${what} is not a sha256 digest`);
  return parsed.data;
}
