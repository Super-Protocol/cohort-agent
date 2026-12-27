import {
  type CohortResult,
  commonSchema,
  type JsonSchema,
  messageSchema,
  SCHEMA_NAMES,
  type SchemaName,
} from '@cohort-agent/schemas';
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import type { ExactCount } from './rules/counts.js';
import type { ExactShare } from './rules/shares.js';

/**
 * The pre-boundary form of a `CohortResult`: the node may hand the gateway an exact count and
 * exact shares, and the gateway is what turns them into a suppression marker or a bucket. No
 * other schema has a draft form — nothing else carries a number that needs bounding.
 */
export type DraftCohortResult = Omit<CohortResult, 'cohortSize' | 'dropoutFactor'> & {
  cohortSize: CohortResult['cohortSize'] | ExactCount;
  dropoutFactor: Array<{
    criterionId: string;
    share: CohortResult['dropoutFactor'][number]['share'] | ExactShare;
  }>;
};

const EXACT_COUNT: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'n'],
  properties: { kind: { const: 'count' }, n: { type: 'integer', minimum: 0 } },
};

const EXACT_SHARE: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'value'],
  properties: { kind: { const: 'exact' }, value: { type: 'number', minimum: 0, maximum: 1 } },
};

/**
 * The published schema, widened exactly where the gateway itself is the narrowing step. Derived
 * from the published document rather than written out again, so the two cannot drift.
 */
export function draftSchemaFor(name: SchemaName): JsonSchema {
  const schema = structuredClone(messageSchema(name));
  if (name !== 'CohortResult') return schema;
  schema.$id = 'https://super-protocol.com/cohort-agent/a2a/cohort-result.draft.schema.json';
  const properties = schema.properties as Record<string, JsonSchema>;
  const cohortSize = properties.cohortSize as { oneOf: JsonSchema[] };
  cohortSize.oneOf = [...cohortSize.oneOf, EXACT_COUNT];
  const dropout = properties.dropoutFactor as { items: { properties: Record<string, JsonSchema> } };
  const share = dropout.items.properties.share as JsonSchema;
  dropout.items.properties.share = { oneOf: [share, EXACT_SHARE] };
  return schema;
}

export interface DraftValidationResult {
  valid: boolean;
  errors: string[];
}

/** Input gate of the pipeline: rule 2 over the draft form of the declared schema. */
export class DraftValidator {
  readonly #validators = new Map<SchemaName, ValidateFunction>();

  constructor() {
    const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true });
    ajv.addSchema(commonSchema());
    for (const name of SCHEMA_NAMES) {
      this.#validators.set(name, ajv.compile(draftSchemaFor(name)));
    }
  }

  validate(name: SchemaName, payload: unknown): DraftValidationResult {
    const validate = this.#validators.get(name);
    if (!validate) return { valid: false, errors: [`unknown schema ${name}`] };
    if (validate(payload)) return { valid: true, errors: [] };
    return { valid: false, errors: formatErrors(validate.errors) };
  }
}

function formatErrors(errors: ErrorObject[] | null | undefined): string[] {
  if (!errors) return ['validation failed with no diagnostics'];
  return errors.map((e) => `${e.instancePath || '/'} ${e.keyword}: ${e.message ?? ''}`.trim());
}

let shared: DraftValidator | undefined;

export function sharedDraftValidator(): DraftValidator {
  shared ??= new DraftValidator();
  return shared;
}
