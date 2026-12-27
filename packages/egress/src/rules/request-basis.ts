import type { BoundaryMessage, SchemaName } from '@cohort-agent/schemas';
import { remainingBudget } from '../budget.js';
import type { AdmittedSession, BudgetState } from '../types.js';

export interface RequestBasisInput {
  schema: SchemaName;
  payload: BoundaryMessage;
  session: AdmittedSession;
  budget?: BudgetState | undefined;
  now: number;
}

/**
 * A message must reference an admitted session. Without this the gateway would bound the content
 * of a message nobody agreed to receive: the handshake is what fixes `k`, the width, the
 * attribute classes and the peer, and a message that names a different exchange is not covered by
 * any of it.
 *
 * This rule runs after schema validation because it reads typed fields, and before the value rules
 * because it is the cheapest way to fail closed.
 */
export function checkRequestBasis(input: RequestBasisInput): { ok: true } | { ok: false; reason: string } {
  const { payload, session, schema } = input;

  if (payload.messageType !== schema) {
    return {
      ok: false,
      reason: `payload declares ${payload.messageType}, caller declared ${schema}`,
    };
  }
  if (payload.exchangeHash !== session.exchangeHash) {
    return { ok: false, reason: 'exchangeHash does not name the admitted exchange' };
  }

  const notAfter = Date.parse(session.scope.notAfter);
  if (Number.isNaN(notAfter)) {
    return { ok: false, reason: 'the admitted session has no readable expiry' };
  }
  if (input.now > notAfter) {
    return { ok: false, reason: 'the admitted session has expired' };
  }

  if ('cohortHandle' in payload) {
    if (!session.cohortHandle) {
      return { ok: false, reason: 'the admitted session carries no cohort handle' };
    }
    if (payload.cohortHandle !== session.cohortHandle) {
      return { ok: false, reason: 'cohortHandle does not name the admitted session' };
    }
  }

  const allowedClasses = new Set(session.scope.attributeClasses);
  const allowedKinds = new Set<string>(session.scope.outputKinds);

  switch (payload.messageType) {
    case 'CohortCriteria': {
      if (!allowedKinds.has(payload.outputKind)) {
        return {
          ok: false,
          reason: `outputKind ${payload.outputKind} is outside the admitted scope`,
        };
      }
      const outside = payload.attributeClasses.filter((klass) => !allowedClasses.has(klass));
      if (outside.length > 0) {
        return {
          ok: false,
          reason: `${outside.length} attribute class(es) outside the admitted scope`,
        };
      }
      return { ok: true };
    }
    case 'LabRequest': {
      if (!allowedClasses.has(payload.attributeClass)) {
        return { ok: false, reason: 'attributeClass is outside the admitted scope' };
      }
      if (!allowedKinds.has(payload.psi.outputKind)) {
        return {
          ok: false,
          reason: `outputKind ${payload.psi.outputKind} is outside the admitted scope`,
        };
      }
      return checkPassportChain(payload.passportChain, session);
    }
    case 'PsiRound': {
      if (!allowedKinds.has('psi-cardinality')) {
        return { ok: false, reason: 'psi-cardinality is outside the admitted scope' };
      }
      return { ok: true };
    }
    case 'CohortResult': {
      if (!allowedKinds.has('aggregate') && !allowedKinds.has('range')) {
        return { ok: false, reason: 'no aggregate or range output is admitted for this session' };
      }
      if (payload.provenance.policyHash !== session.policyHash) {
        return { ok: false, reason: 'provenance names a policy the session did not load' };
      }
      if (!input.budget) {
        return { ok: false, reason: 'no session budget was presented for a CohortResult' };
      }
      if (remainingBudget(input.budget) <= 0) {
        return { ok: false, reason: 'the session budget for CohortResult messages is exhausted' };
      }
      return { ok: true };
    }
  }
}

function checkPassportChain(
  chain: readonly string[],
  session: AdmittedSession,
): { ok: true } | { ok: false; reason: string } {
  const admitted = session.passportChain;
  if (admitted.length === 0) {
    return { ok: false, reason: 'the admitted session carries no passport chain' };
  }
  if (chain.length !== admitted.length) {
    return { ok: false, reason: 'the passport chain is not the chain the handshake admitted' };
  }
  for (let index = 0; index < chain.length; index += 1) {
    if (chain[index] !== admitted[index]) {
      return { ok: false, reason: `passport chain link ${index} is not the admitted link` };
    }
  }
  return { ok: true };
}
