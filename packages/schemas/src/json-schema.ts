import { z } from 'zod';

import { exchangeRequestSchema, exchangeResponseSchema } from './authzen.js';
import {
  admittedCallerSchema,
  handshakeDecisionSchema,
  identityDocumentSchema,
  internalExchangeSchema,
  internalInitiateSchema,
} from './handshake.js';
import { admittedPassportSchema, passportClaimsSchema } from './passport.js';
import { organizationPackSchema, policySetManifestSchema } from './policy-set.js';

/**
 * The **documents** this application signs, compares and records — the handshake
 * messages, the AuthZEN exchange request, the identity document, the policy-set
 * manifest and the organization pack — as JSON Schema 2020-12 with
 * `additionalProperties: false`, so a reviewer can check a recorded document
 * without running any of this code.
 *
 * The A2A *messages* that carry data across a boundary are a different list and
 * live in `a2a/` with their own registry (SUP-1244, architecture 5.1).
 *
 * They are generated from the same zod declarations the services validate with,
 * so a document that passes the published schema is a document the code accepts
 * — the two cannot drift.
 */
const DOCUMENT_SCHEMAS = {
  ExchangeRequest: exchangeRequestSchema,
  ExchangeResponse: exchangeResponseSchema,
  HandshakeDecision: handshakeDecisionSchema,
  AdmittedCaller: admittedCallerSchema,
  InternalExchange: internalExchangeSchema,
  InternalInitiate: internalInitiateSchema,
  IdentityDocument: identityDocumentSchema,
  Passport: passportClaimsSchema,
  AdmittedPassport: admittedPassportSchema,
  PolicySetManifest: policySetManifestSchema,
  OrganizationPack: organizationPackSchema,
} as const;

export type DocumentSchemaName = keyof typeof DOCUMENT_SCHEMAS;

export const DOCUMENT_SCHEMA_NAMES = Object.keys(DOCUMENT_SCHEMAS) as DocumentSchemaName[];

/** The JSON Schema of one published document shape. */
export function documentJsonSchema(name: DocumentSchemaName): Record<string, unknown> {
  return z.toJSONSchema(DOCUMENT_SCHEMAS[name], { target: 'draft-2020-12', io: 'input' }) as Record<string, unknown>;
}

/** Every published document shape, keyed by name. */
export function allDocumentJsonSchemas(): Record<DocumentSchemaName, Record<string, unknown>> {
  return Object.fromEntries(DOCUMENT_SCHEMA_NAMES.map((name) => [name, documentJsonSchema(name)])) as Record<
    DocumentSchemaName,
    Record<string, unknown>
  >;
}
