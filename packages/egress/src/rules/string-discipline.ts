import { TOKEN_PATTERN } from '@cohort-agent/schemas';
import type { VocabularySets } from '../vocabulary.js';
import type { SchemaFieldPolicy } from './field-policy.js';
import { FIELD_POLICY } from './field-policy.js';
import { walkPayload } from './walk.js';

export interface StringDisciplineFailure {
  ok: false;
  reason: string;
}

/**
 * Rule 2 (architecture 5.2): every string is either an enum member of the policy's vocabulary or
 * matches the boundary token shape. There is no free-text field in any schema, so this rule is
 * structural; it fires when a node tries to put prose into a field that is typed as a token.
 */
export function checkStringDiscipline(
  payload: unknown,
  policy: SchemaFieldPolicy,
  vocabulary: VocabularySets,
): { ok: true } | StringDisciplineFailure {
  for (const { path, value } of walkPayload(payload)) {
    if (typeof value !== 'string') continue;
    if (policy.fixed.includes(path) || policy.opaque.includes(path)) continue;

    if (!TOKEN_PATTERN.test(value)) {
      return {
        ok: false,
        reason: `${path || '/'} is not a boundary token: ${describe(value)}`,
      };
    }

    const set = policy.enumerated[path];
    if (set && !vocabulary[set].has(value)) {
      return {
        ok: false,
        reason: `${path} carries ${describe(value)}, which is not in the policy's ${set}`,
      };
    }
  }
  return { ok: true };
}

/**
 * A rejected value must not be copied verbatim into a receipt or a log — that is how free text
 * crosses a boundary through the diagnostics. Only its shape travels.
 */
function describe(value: string): string {
  return `a ${value.length}-character string`;
}

export function fieldPolicyFor(schema: keyof typeof FIELD_POLICY): SchemaFieldPolicy {
  return FIELD_POLICY[schema];
}
