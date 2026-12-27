import { z } from 'zod';

import { agentSpiffeIdSchema, outputKindSchema, sha256Schema, tokenSchema } from './common.js';

/**
 * The exchange request that travels at handshake time, in the shape of an
 * OpenID AuthZEN 1.0 Access Evaluation request (architecture 4.3, ADR-003
 * item 3).
 *
 * AuthZEN is the wire shape; Cedar is the engine shape. The translation between
 * them is a closed, versioned table in `@cohort-agent/boundary`, not a
 * transform, because `exchangeHash` is taken over *this* JSON: a slip in the
 * mapping would not move the hash the two sides compare.
 */

/** `context` of the request — the Cedar `ExchangeContext` of architecture 4.1. */
export const exchangeContextSchema = z
  .object({
    outputKind: outputKindSchema,
    minSampleSize: z.int().min(0),
    roundingWidth: z.int().min(0),
    attributeClasses: z.array(tokenSchema).min(1),
    rawRecords: z.boolean(),
    freeText: z.boolean(),
    purpose: z.enum(['cohort-feasibility', 'cohort-refinement']),
    passportDepth: z.int().min(0).max(8),
    passportKMin: z.int().min(0),
    passportKMax: z.int().min(0),
  })
  .strict();

/**
 * The same context without the three passport fields: what a requester may
 * propose (ADR-003 item 5). Derived from `exchangeContextSchema` rather than
 * written out again, so the two cannot drift — the scope fields are the only
 * difference and the omission says exactly that.
 */
export const exchangeProposalSchema = exchangeContextSchema.omit({
  passportDepth: true,
  passportKMin: true,
  passportKMax: true,
});

export const authZenSubjectSchema = z
  .object({
    type: z.literal('agent'),
    id: agentSpiffeIdSchema,
    properties: z.object({ instance: tokenSchema }).strict(),
  })
  .strict();

export const authZenResourceSchema = z
  .object({
    type: z.literal('dataset'),
    id: tokenSchema,
  })
  .strict();

export const authZenActionSchema = z
  .object({
    name: z.enum(['exchange', 'run-psi', 'delegate']),
  })
  .strict();

export const exchangeRequestSchema = z
  .object({
    subject: authZenSubjectSchema,
    action: authZenActionSchema,
    resource: authZenResourceSchema,
    context: exchangeContextSchema,
  })
  .strict();

/**
 * AuthZEN Access Evaluation response. `reason_admin` carries the engine's own
 * diagnostics — the ids of the policies that determined the answer, or an empty
 * list, which in Cedar means "no matching permit". Those ids come from the
 * signed policy sets, which is why the storyboard can put them on screen.
 */
export const exchangeResponseSchema = z
  .object({
    decision: z.boolean(),
    context: z
      .object({
        id: z.string(),
        reason_admin: z
          .object({
            cedar: z
              .object({
                decision: z.enum(['allow', 'deny']),
                determining_policies: z.array(z.string()),
                engine_version: z.string(),
                lang_version: z.string(),
              })
              .strict(),
            policyHash: sha256Schema,
            entitiesHash: sha256Schema,
          })
          .strict(),
        reason_user: z.object({ en: z.string() }).strict(),
      })
      .strict(),
  })
  .strict();

export type ExchangeContext = z.infer<typeof exchangeContextSchema>;

/**
 * What a requester proposes. The passport scope is not part of it: those three
 * fields come from the scope the node was delegated, never from whoever asked
 * (ADR-003 item 5).
 */
export type ExchangeProposal = Omit<ExchangeContext, 'passportDepth' | 'passportKMin' | 'passportKMax'>;
export type ExchangeRequest = z.infer<typeof exchangeRequestSchema>;
export type ExchangeResponse = z.infer<typeof exchangeResponseSchema>;
