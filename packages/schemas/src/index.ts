/**
 * The typed messages that cross an organization boundary (ADR-004, architecture 5.1): the JSON
 * Schemas in `a2a/`, the TypeScript shapes that go with them, the validators the node and the gate
 * use on send and on receive, and the A2A DataPart discipline.
 *
 * Owned by SUP-1244.
 */
export * from './envelope.js';
export {
  allMessageSchemas,
  commonSchema,
  type JsonSchema,
  messageSchema,
  SCHEMA_DIR,
  SCHEMA_FILES,
} from './registry.js';
export * from './types.js';
export * from './validator.js';
