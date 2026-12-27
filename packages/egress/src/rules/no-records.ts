import type { SchemaName } from '@cohort-agent/schemas';
import type { EgressLimits } from '../types.js';
import { declaredPaths } from './declared-paths.js';
import type { SchemaFieldPolicy } from './field-policy.js';
import { walkPayload } from './walk.js';

const cache = new Map<SchemaName, ReadonlySet<string>>();

function pathsFor(name: SchemaName): ReadonlySet<string> {
  let paths = cache.get(name);
  if (!paths) {
    paths = declaredPaths(name);
    cache.set(name, paths);
  }
  return paths;
}

/**
 * Rule 3 (architecture 5.2): no message carries a record. The schemas have no place for one, so
 * the rule is the structural statement of that: every path in the payload is a path the schema
 * declares, the payload stays within the size and depth an aggregate needs, and an opaque
 * protocol field stays within its declared budget.
 */
export function checkNoRecords(
  name: SchemaName,
  payload: unknown,
  policy: SchemaFieldPolicy,
  limits: EgressLimits,
  canonicalBytes: number,
): { ok: true } | { ok: false; reason: string } {
  const declared = pathsFor(name);
  let opaqueChars = 0;

  for (const { path, value, depth } of walkPayload(payload)) {
    if (!declared.has(path)) {
      return { ok: false, reason: `${path || '/'} is not declared by ${name}` };
    }
    if (depth > limits.maxDepth) {
      return { ok: false, reason: `${path} nests deeper than ${limits.maxDepth}` };
    }
    if (typeof value === 'string' && policy.opaque.includes(path)) {
      opaqueChars += value.length;
      const bytes = Math.floor((value.length * 3) / 4);
      if (bytes > limits.maxOpaqueBytes) {
        return {
          ok: false,
          reason: `${path} carries ${bytes} opaque bytes, over the ${limits.maxOpaqueBytes} budget`,
        };
      }
    }
  }

  const applicationBytes = canonicalBytes - opaqueChars;
  if (applicationBytes > limits.maxPayloadBytes) {
    return {
      ok: false,
      reason: `payload carries ${applicationBytes} application bytes, over the ${limits.maxPayloadBytes} budget`,
    };
  }
  return { ok: true };
}
