import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA_NAMES, type SchemaName } from './types.js';

const here = dirname(fileURLToPath(import.meta.url));

/** `dist/` sits one level below the package root, where `a2a/` lives. */
export const SCHEMA_DIR = join(here, '..', 'a2a');

const FILES: Record<SchemaName | 'common', string> = {
  common: 'common.schema.json',
  CohortCriteria: 'cohort-criteria.schema.json',
  LabRequest: 'lab-request.schema.json',
  PsiRound: 'psi-round.schema.json',
  CohortResult: 'cohort-result.schema.json',
};

export type JsonSchema = Record<string, unknown>;

function read(file: string): JsonSchema {
  return JSON.parse(readFileSync(join(SCHEMA_DIR, file), 'utf8')) as JsonSchema;
}

/** The shared `$defs` document every message schema references. */
export function commonSchema(): JsonSchema {
  return read(FILES.common);
}

export function messageSchema(name: SchemaName): JsonSchema {
  return read(FILES[name]);
}

export function allMessageSchemas(): Array<{ name: SchemaName; schema: JsonSchema }> {
  return SCHEMA_NAMES.map((name) => ({ name, schema: messageSchema(name) }));
}

export { FILES as SCHEMA_FILES };
