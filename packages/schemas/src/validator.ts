import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import { allMessageSchemas, commonSchema, messageSchema } from './registry.js';
import { type MessageOf, SCHEMA_NAMES, type SchemaName } from './types.js';

export interface ValidationFailure {
  valid: false;
  /** `instancePath keyword: message` per Ajv error, stable enough for a receipt attribute. */
  errors: string[];
}

export type ValidationResult<T> = { valid: true; value: T } | ValidationFailure;

function formatErrors(errors: ErrorObject[] | null | undefined): string[] {
  if (!errors) return ['validation failed with no diagnostics'];
  return errors.map((e) => `${e.instancePath || '/'} ${e.keyword}: ${e.message ?? ''}`.trim());
}

/**
 * Validator over the boundary schemas in `a2a/`. Compiled once and reused; `strict` is on so a
 * typo in a schema is a build-time failure rather than a silently permissive check.
 */
export class MessageValidator {
  readonly #validators = new Map<SchemaName, ValidateFunction>();

  constructor() {
    const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true });
    ajv.addSchema(commonSchema());
    for (const { name, schema } of allMessageSchemas()) {
      this.#validators.set(name, ajv.compile(schema));
    }
  }

  /** Validate a payload against one named schema. */
  validate<N extends SchemaName>(name: N, payload: unknown): ValidationResult<MessageOf<N>> {
    const validate = this.#validators.get(name);
    if (!validate) return { valid: false, errors: [`unknown schema ${name}`] };
    if (validate(payload)) return { valid: true, value: payload as MessageOf<N> };
    return { valid: false, errors: formatErrors(validate.errors) };
  }

  /**
   * Receive side: identify the payload by its own `messageType` and validate it. A payload that
   * does not name one of the advertised schemas is dropped without being matched against them,
   * so an unnamed payload can never pass by resembling a schema.
   */
  validateInbound(payload: unknown): ValidationResult<MessageOf<SchemaName>> & { name?: SchemaName } {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      return { valid: false, errors: ['payload is not an object'] };
    }
    const declared = (payload as Record<string, unknown>).messageType;
    if (typeof declared !== 'string') {
      return { valid: false, errors: ['payload does not declare messageType'] };
    }
    const name = SCHEMA_NAMES.find((candidate) => candidate === declared);
    if (!name) {
      return { valid: false, errors: [`messageType ${declared} is not an advertised schema`] };
    }
    const result = this.validate(name, payload);
    return result.valid ? { ...result, name } : result;
  }
}

let shared: MessageValidator | undefined;

/** The process-wide validator. Compiling the schema set costs milliseconds, so it is done once. */
export function sharedValidator(): MessageValidator {
  shared ??= new MessageValidator();
  return shared;
}

export { messageSchema };
