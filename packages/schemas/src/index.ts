/**
 * Two families of document, one package.
 *
 * The **messages** that carry data across an organization boundary — the JSON
 * Schemas in `a2a/`, their TypeScript shapes, the validators and the A2A DataPart
 * discipline — are ADR-004 and architecture 5.1, owned by SUP-1244.
 *
 * The **documents** the handshake and the boundary are built from — the AuthZEN
 * exchange request, the node's handshake decision, the admitted-caller envelope,
 * the identity document, the policy-set manifest and the organization pack — are
 * ADR-001 and ADR-003, owned by SUP-1243. They are declared with zod and
 * exported both as parsers and as JSON Schema, so a document that passes the
 * published schema is a document the code accepts.
 */

// SUP-1243 — the handshake and boundary documents.
export * from './authzen.js';
export * from './common.js';
// SUP-1313 — the receipt stream and the console documents of the product surface.
export * from './console.js';
// SUP-1244 — the A2A messages.
export * from './envelope.js';
// SUP-1394 — the rails sidecar, the node's model relay and the guardrails facts.
export * from './guardrails.js';
export * from './handshake.js';
export * from './json-schema.js';
// SUP-1247 — the agent passport.
export * from './passport.js';
export * from './policy-set.js';
export {
  allMessageSchemas,
  commonSchema,
  type JsonSchema,
  messageSchema,
  SCHEMA_DIR,
  SCHEMA_FILES,
} from './registry.js';
// SUP-1249 — what a node says about its own session, for the dashboard.
export * from './session.js';
export * from './types.js';
export * from './validator.js';
