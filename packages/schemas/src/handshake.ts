import { z } from 'zod';

import { exchangeProposalSchema, exchangeRequestSchema, exchangeResponseSchema } from './authzen.js';
import { evidenceDigestSchema, hostnameSchema, sha256Schema, tokenSchema } from './common.js';

/**
 * The node's half of the handshake (architecture 2.4).
 *
 * The wire messages themselves — `HandshakeHello`, `HandshakeChallenge`,
 * `HandshakeProve` — belong to the gate and are declared in
 * `apps/gate/src/handshake/handshake.contract.ts` (SUP-1242). What is here is
 * what the **node** decides and records: the outcome vocabulary, the decision the
 * node hands back to its gate, and the envelope the gate hands in.
 *
 * `HandshakeHello` carries only the *hash* of the exchange request and the body
 * travels with `HandshakeProve`, which is why BLOCKED means the request body was
 * never received, let alone evaluated (architecture 2.5).
 */

export const handshakeOutcomeSchema = z.enum(['ADMITTED', 'DECLINED', 'BLOCKED', 'ERROR']);

/**
 * Where a handshake stopped.
 *
 * `attestation.*` are the stages of the peer-attestation pipeline, named exactly
 * as `AttestationStage` names them (SUP-1242), so an outcome and the verdict
 * behind it cannot disagree about where it happened. `boundary.*` are the
 * engine's (ADR-003); `error.*` is never rendered as a decision.
 */
export const handshakeStageSchema = z.enum([
  'attestation.pre-check',
  'attestation.tls-pin',
  'attestation.evidence',
  'attestation.digest',
  'attestation.identity',
  'attestation.key-binding',
  'attestation.proof',
  'boundary.requester',
  'boundary.responder',
  'boundary.counter-proposal',
  'boundary.admitted',
  'error.pre-check',
  'error.engine',
  'error.protocol',
]);

/**
 * At most one counter-proposal, and only `minSampleSize` and `roundingWidth` may
 * move, only upward (ADR-003 item 4).
 */
export const counterProposalSchema = z
  .object({ minSampleSize: z.int().min(0), roundingWidth: z.int().min(0) })
  .strict();

/** Present only on ADMITTED. SUP-1247 replaces it with a real passport. */
export const passportStubSchema = z
  .object({
    jti: z.string(),
    exchangeHash: sha256Schema,
    issuedAt: z.iso.datetime(),
    scope: z.object({ kMin: z.int().min(0), kMax: z.int().min(0) }).strict(),
  })
  .strict();

export const handshakeDecisionSchema = z
  .object({
    outcome: handshakeOutcomeSchema,
    stage: handshakeStageSchema,
    reason: z.string(),
    exchangeHash: sha256Schema,
    /** The meaning hash of the policy set the deciding side evaluated with. */
    policyHash: sha256Schema.optional(),
    /** The engine's own answer, in AuthZEN shape, when the engine ran. */
    evaluation: exchangeResponseSchema.optional(),
    counterProposal: counterProposalSchema.optional(),
    passport: passportStubSchema.optional(),
    /** Present only on ADMITTED, set by the gate that admitted the session. */
    sessionId: z.string().optional(),
  })
  .strict();

/**
 * What the gate hands the node once a caller is attested
 * (`AdmittedCaller`, SUP-1242).
 *
 * Every field is a fact the gate established itself over the pinned channel. The
 * node validates it rather than trusting the shape, because this envelope is what
 * the principal check compares the request's subject against.
 */
export const admittedCallerSchema = z
  .object({
    hostname: hostnameSchema,
    keyId: z.string().min(1),
    evidenceDigest: evidenceDigestSchema,
    identityHash: sha256Schema,
    tlsFingerprint: sha256Schema,
    /** The SPIFFE id of the caller's identity document; carries the instance. */
    spiffeId: z.string().min(1),
    policyHash: z.string().min(1),
    policySigner: z.string().min(1),
    exchangeHash: sha256Schema,
    proofJws: z.string().min(1),
  })
  .strict();

/** The body of `POST /internal/exchange`, which only the gate can reach. */
export const internalExchangeSchema = z
  .object({
    caller: admittedCallerSchema,
    exchangeRequest: exchangeRequestSchema,
  })
  .strict();

/**
 * The body of `POST /internal/handshake/initiate` — the one way a handshake is
 * started from outside the node's own process.
 *
 * It is not an A2A message and never crosses an organization boundary: the node
 * listens on localhost, so only something inside the same Pod can post it. It
 * exists because the requester's half of the handshake has to be driven by
 * *something*, and until the local agent does it (SUP-1248) the something is an
 * operator or the demo dashboard. The peer is named by organization rather than
 * by hostname on purpose — where that organization is, and what to expect of it,
 * is the signed pack's answer and not the caller's.
 */
export const internalInitiateSchema = z
  .object({
    peerOrganization: tokenSchema,
    datasetId: tokenSchema,
    proposal: exchangeProposalSchema,
  })
  .strict();

/**
 * `/.well-known/cohort-agent/identity.json`, as the node builds it and the gate
 * publishes it. The builder and the verifier are
 * `@cohort-agent/peer-attestation` (SUP-1242); this schema is here so `verify`
 * and the tests can check a recorded document without importing the verifier.
 */
export const identityDocumentSchema = z
  .object({
    version: z.literal('1'),
    hostname: hostnameSchema,
    evidenceDigest: evidenceDigestSchema,
    spiffeId: z.string().min(1),
    issuedAt: z.iso.datetime(),
    keys: z
      .object({
        identity: z.object({ kid: tokenSchema, jwk: z.record(z.string(), z.unknown()) }).strict(),
        receipt: z.object({ kid: tokenSchema, jwk: z.record(z.string(), z.unknown()) }).strict(),
      })
      .strict(),
    signature: z.string().min(1),
  })
  .strict();

export type HandshakeDecision = z.infer<typeof handshakeDecisionSchema>;
export type HandshakeOutcome = z.infer<typeof handshakeOutcomeSchema>;
export type HandshakeStage = z.infer<typeof handshakeStageSchema>;
export type CounterProposal = z.infer<typeof counterProposalSchema>;
export type AdmittedCaller = z.infer<typeof admittedCallerSchema>;
export type InternalExchange = z.infer<typeof internalExchangeSchema>;
export type IdentityDocument = z.infer<typeof identityDocumentSchema>;
export type InternalInitiate = z.infer<typeof internalInitiateSchema>;
