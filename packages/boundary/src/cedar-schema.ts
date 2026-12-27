import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The canonical `Cohort` schema (architecture 4.1).
 *
 * It is a `.cedarschema` file rather than a string in TypeScript so that the
 * copy a privacy officer signs inside their policy set can be compared byte for
 * byte with the one the engine validates against — `assertCanonicalSchema`
 * below is what a policy set's load does, and a test keeps every committed copy
 * identical to this file.
 *
 * The path resolves the same from `src` and from `dist`, because the file sits
 * at the package root.
 */
export const CANONICAL_SCHEMA_PATH = fileURLToPath(new URL('../schema.cedarschema', import.meta.url));

let cached: string | undefined;

/** The canonical schema text, read once. */
export function canonicalSchemaText(): string {
  cached ??= readFileSync(CANONICAL_SCHEMA_PATH, 'utf8');
  return cached;
}

export const CEDAR_NAMESPACE = 'Cohort';

export const CEDAR_ENTITY_TYPES = {
  organization: `${CEDAR_NAMESPACE}::Organization`,
  agent: `${CEDAR_NAMESPACE}::Agent`,
  attributeClass: `${CEDAR_NAMESPACE}::AttributeClass`,
  dataset: `${CEDAR_NAMESPACE}::Dataset`,
} as const;
