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
 * TLS fingerprint, and the one every hash in this repository is written in, so a
 * reader never has to guess the encoding and two components never compare two
 * spellings of the same digest (`sha256Of` in `@cohort-agent/peer-attestation`).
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

/** A hostname as it appears in a pack, an identity document or a handshake. */
export const hostnameSchema = z
  .string()
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/, 'must be a DNS hostname');

/** A bare hex digest, as a listing and an organization pack declare one. */
export const evidenceDigestSchema = z.string().regex(/^[0-9a-f]{64}$/, 'must be 64 lower-case hex digits');

/**
 * The two spellings of one digest, and how to get from either to the other.
 *
 * The handshake documents write a digest as `sha256/<base64url>` (ADR-001, the
 * framing the platform's evidence bundle uses) and the A2A messages write it as
 * 64 lower-case hex (`$defs/sha256` in `a2a/common.schema.json`). Both are the
 * same 32 bytes, and a node that carries an exchange hash from a handshake into a
 * `CohortCriteria` has to cross between them — so the crossing is one function
 * here rather than an inline `Buffer.from` wherever it comes up.
 *
 * Unifying the two spellings is a change to published schemas and to the
 * handshake proof those schemas are compared inside, so it is a follow-up rather
 * than something SUP-1248 does on the way past; until then this is the seam, and
 * it is lossless in both directions.
 */
export function boundaryHash(documentHashValue: string): string {
  const match = /^sha256\/([A-Za-z0-9_-]{43})$/.exec(documentHashValue);
  if (match?.[1] === undefined) {
    throw new TypeError(`${documentHashValue} is not a sha256/<base64url> digest`);
  }
  return Buffer.from(match[1], 'base64url').toString('hex');
}

/** The inverse of {@link boundaryHash}: 64 hex to `sha256/<base64url>`. */
export function documentHash(boundaryHashValue: string): string {
  if (!/^[a-f0-9]{64}$/.test(boundaryHashValue)) {
    throw new TypeError(`${boundaryHashValue} is not 64 lower-case hex digits`);
  }
  return `sha256/${Buffer.from(boundaryHashValue, 'hex').toString('base64url')}`;
}

export type Sha256 = z.infer<typeof sha256Schema>;
export type AgentSpiffeId = z.infer<typeof agentSpiffeIdSchema>;
export type Hostname = z.infer<typeof hostnameSchema>;
export type EvidenceDigest = z.infer<typeof evidenceDigestSchema>;
