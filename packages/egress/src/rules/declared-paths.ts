import { commonSchema, type JsonSchema, messageSchema, type SchemaName } from '@cohort-agent/schemas';

const MAX_SCHEMA_DEPTH = 32;

/**
 * The set of normalised pointers a schema declares. Derived from the JSON Schema itself, so it
 * cannot drift from it, and used by `no-records` as a check that does not go through Ajv: if a
 * schema ever loses `additionalProperties: false`, this rule still refuses the undeclared key.
 */
export function declaredPaths(name: SchemaName): ReadonlySet<string> {
  const common = commonSchema();
  const root = messageSchema(name);
  const out = new Set<string>();

  const resolve = (ref: string): JsonSchema | undefined => {
    const hash = ref.indexOf('#');
    const document = hash === -1 ? ref : ref.slice(0, hash);
    const pointer = hash === -1 ? '' : ref.slice(hash + 1);
    let node: unknown;
    if (document === '') node = root;
    else if (document.endsWith('common.schema.json')) node = common;
    else return undefined;
    for (const segment of pointer.split('/').slice(1)) {
      if (typeof node !== 'object' || node === null) return undefined;
      node = (node as Record<string, unknown>)[segment.replace(/~1/g, '/').replace(/~0/g, '~')];
    }
    return node as JsonSchema | undefined;
  };

  const collect = (schema: JsonSchema | undefined, path: string, depth: number): void => {
    if (!schema) return;
    if (depth > MAX_SCHEMA_DEPTH) {
      throw new Error(`schema ${name} nests deeper than ${MAX_SCHEMA_DEPTH} at ${path || '/'}`);
    }
    out.add(path);

    if (typeof schema.$ref === 'string') {
      const target = resolve(schema.$ref);
      if (!target) throw new Error(`unresolvable $ref ${schema.$ref} at ${path || '/'}`);
      collect(target, path, depth + 1);
    }
    for (const branch of ['oneOf', 'anyOf', 'allOf'] as const) {
      const alternatives = schema[branch];
      if (Array.isArray(alternatives)) {
        for (const alternative of alternatives) {
          collect(alternative as JsonSchema, path, depth + 1);
        }
      }
    }
    const properties = schema.properties as Record<string, JsonSchema> | undefined;
    if (properties) {
      for (const [key, sub] of Object.entries(properties)) collect(sub, `${path}/${key}`, depth + 1);
    }
    const items = schema.items as JsonSchema | undefined;
    if (items) collect(items, `${path}/*`, depth + 1);
  };

  collect(root, '', 0);
  return out;
}
