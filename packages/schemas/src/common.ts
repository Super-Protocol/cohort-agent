import { z } from 'zod';

import { OUTPUT_KINDS, TOKEN_PATTERN } from './types.js';

/**
 * Shared primitives of the documents this application signs and compares
 * (SUP-1243). The A2A message vocabulary itself is in `types.ts` (SUP-1244), and
 * the token pattern comes from there: there is one rule for what a string that
 * crosses a boundary may look like, not two.
 */

/**
 * Every string that crosses a boundary is either an enum member from the
 * policy's vocabulary or a token of this shape (architecture 5.2 rule 2). There
 * is no free-text field in any schema, which is what makes "no free text" a
 * structural property rather than a promise; the Cedar `forbid` on
 * `context.freeText` is defence in depth.
 */
export const tokenSchema = z.string().regex(TOKEN_PATTERN, 'must be a lower-case token of at most 64 characters');

/**
 * `sha256/<base64url>` — the framing the platform's evidence bundle uses for a
 * TLS fingerprint, and the one every hash in a handshake or platform-evidence
 * document is written in (`sha256Of` in `@cohort-agent/peer-attestation`).
 *
 * A2A messages and receipt attributes write the same 32 bytes as 64 lower-case
 * hex instead (`common.schema.json#/$defs/sha256`), and both framings stay: the
 * handshake proof the two sides compare is taken over documents in this one
 * (Q15, architecture 5.1). The **one** conversion point is `admittedSessionOf`
 * in `apps/node`, with `hexDigest`. A second converter is how two components
 * start comparing two spellings of one digest and read the mismatch as
 * tampering, so there is not one.
 */
export const sha256Schema = z.string().regex(/^sha256\/[A-Za-z0-9_-]{43}$/, 'must be sha256/<base64url>');

/** The output kinds the egress gateway can produce (SUP-1244's vocabulary). */
export const outputKindSchema = z.enum(OUTPUT_KINDS);

/**
 * A SPIFFE ID of a Cohort Agent node:
 * `spiffe://<trust-domain>/cohort-agent/<component>/<first 12 hex of the digest>`.
 *
 * This is the **stable** identity used as the Cedar principal: it is derivable
 * from the organization pack's trust domain and approved digest, so a principal
 * is always present in the pack-sourced entity store. The per-process instance
 * is carried as a property, never as part of the id (ADR-003 item 2).
 */
export const agentSpiffeIdSchema = z
  .string()
  .regex(
    /^spiffe:\/\/[a-z0-9.-]+\/cohort-agent\/[a-z0-9-]+\/[0-9a-f]{12}$/,
    'must be spiffe://<trust-domain>/cohort-agent/<component>/<digest12>',
  );

/**
 * The **per-instance** SPIFFE ID of one running workload: the stable id above
 * with the instance appended, which is what the agent passport puts in `iss`,
 * `sub` and `aud` and what a node's identity document derives from `spiffeId`
 * and `instance` (ADR-005 item 1).
 *
 * It is deliberately not the Cedar principal: a principal has to be derivable
 * from the pack, and the instance is random per process start.
 */
export const workloadSpiffeIdSchema = z
  .string()
  .regex(
    /^spiffe:\/\/[a-z0-9.-]+\/cohort-agent\/[a-z0-9-]+\/[0-9a-f]{12}\/[a-z0-9][a-z0-9._:-]{0,63}$/,
    'must be spiffe://<trust-domain>/cohort-agent/<component>/<digest12>/<instance>',
  );

/**
 * Why an exchange is being asked for. A closed list, because it travels in the
 * Cedar context and in the passport, and the two must mean the same thing.
 */
export const purposeSchema = z.enum(['cohort-feasibility', 'cohort-refinement']);

/** A hostname as it appears in a pack, an identity document or a handshake. */
export const hostnameSchema = z
  .string()
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/, 'must be a DNS hostname');

/**
 * A key id: the RFC 7638 JWK thumbprint a document labels a key with.
 *
 * Base64url, so it is **not** a boundary token — thumbprints are mixed case and the token
 * pattern is not. Nothing with a key id in it crosses an organization boundary as data; it
 * travels in documents a peer fetched and verified.
 */
export const keyIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,86}$/, 'must be a base64url key id');

/**
 * A session this node minted: `s-` and a ULID (ADR-010 §5.1).
 *
 * Crockford base32 and therefore no `I`, `L`, `O` or `U`, which is what keeps a
 * transcribed id unambiguous. The shape is load-bearing twice over: a responder
 * validates a **caller's** id against it before opening a receipt store named
 * after it, and the id is a directory name under the receipts root — so anything
 * that is not this pattern is refused before it reaches a path
 * (`ReceiptStore.open` holds it to one segment as well, which is the second
 * check and not the first).
 *
 * `COHORT_SESSION_ID` is deliberately **not** held to this: the listing sets it
 * to values like `s-clinic` and the recording sets one id across five
 * deployments, and this pattern is about ids a node mints.
 */
export const sessionIdSchema = z
  .string()
  .regex(/^s-[0-9A-HJKMNP-TV-Z]{26}$/, 'must be s- followed by a ULID in Crockford base32');

/** A bare hex digest, as a listing and an organization pack declare one. */
export const evidenceDigestSchema = z.string().regex(/^[0-9a-f]{64}$/, 'must be 64 lower-case hex digits');

export type Sha256 = z.infer<typeof sha256Schema>;
export type AgentSpiffeId = z.infer<typeof agentSpiffeIdSchema>;
export type WorkloadSpiffeId = z.infer<typeof workloadSpiffeIdSchema>;
export type KeyId = z.infer<typeof keyIdSchema>;
export type ExchangePurpose = z.infer<typeof purposeSchema>;
export type Hostname = z.infer<typeof hostnameSchema>;
export type EvidenceDigest = z.infer<typeof evidenceDigestSchema>;
