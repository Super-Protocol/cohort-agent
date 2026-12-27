/**
 * JSON Schemas and runtime validators shared by the node, the gate and `verify`:
 * the A2A data parts, the identity document, the policy-set manifest, the
 * approved-digest list and the receipt-bundle manifest.
 *
 * Each schema is declared once with zod and exported both as a parser (runtime
 * validation inside the services) and as a JSON Schema (published next to the
 * application so a reviewer can check a document without running the code).
 */
export const PACKAGE_NAME = '@cohort-agent/schemas';
