import { z } from 'zod';

import { keyIdSchema, purposeSchema, sha256Schema, tokenSchema, workloadSpiffeIdSchema } from './common.js';
import { OUTPUT_KINDS } from './types.js';

/**
 * The agent passport (ADR-005, architecture section 6): a task-bound, key-bound,
 * audience-restricted JWT whose scope can only narrow as the task is delegated.
 *
 * Compatible with the IETF WIMSE draft — the Workload Identity Token of
 * `draft-ietf-wimse-workload-creds-02`, which with
 * `draft-ietf-wimse-http-signature-08` replaces the `draft-ietf-wimse-s2s-protocol-07`
 * ADR-005 was written against (versions as the IETF datatracker listed them on
 * 2026-12-27). Never "implements WIMSE": the draft has no delegation chain and
 * no identity server here issues the token — the attested workload issues its
 * own, which is the deliberate difference ADR-005 records.
 */

/** `typ` of every passport, so a JWS for one purpose cannot be read as another. */
export const PASSPORT_JWT_TYP = 'cohort-passport+jwt';

/**
 * The deepest a chain may go (ADR-005 item 3). The root a node issues for its
 * own originating request is depth 0, so a chain is at most three links; an
 * organization's pack may require less of its callers (`passportScope.depth`).
 */
export const MAX_PASSPORT_DEPTH = 2;

/** `exp - iat` ceiling: 15 minutes (ADR-005 item 2). */
export const PASSPORT_MAX_LIFETIME_SECONDS = 15 * 60;

/** A `jti` or a task id: 16 hex characters, which is what a receipt and the dashboard show. */
export const passportIdSchema = z.string().regex(/^[0-9a-f]{16}$/, 'must be 16 lower-case hex characters');

/**
 * What a passport permits. Every field is a bound, and `narrowingViolations` in
 * `@cohort-agent/passport` is the one place that says which direction each may
 * move on delegation.
 */
export const passportScopeSchema = z
  .object({
    /** The attribute classes the task may ask about. A child may only drop members. */
    attributeClasses: z.array(tokenSchema).min(1),
    /** The output shapes the task may produce. A child may only drop members. */
    outputKinds: z.array(z.enum(OUTPUT_KINDS)).min(1),
    /** Aggregation floor. A child may only raise it. */
    kMin: z.int().min(0),
    /** Aggregation ceiling — what `within-passport-ceiling` reads. A child may only lower it. */
    kMax: z.int().min(0),
    /** Smallest rounding width the result may use. A child may only raise it. */
    roundingWidthMin: z.int().min(0),
    /** The instant the scope stops being valid. A child's may only be earlier. */
    notAfter: z.iso.datetime(),
  })
  .strict();

/** The task a passport is bound to, and where in the delegation chain this link sits. */
export const passportTaskSchema = z
  .object({
    id: passportIdSchema,
    purpose: purposeSchema,
    /** 0 for the root the originating node issues; `parent.depth + 1` for a delegation. */
    depth: z.int().min(0).max(MAX_PASSPORT_DEPTH),
    /** The `jti` of the link this one narrows from. Absent on the root and only there. */
    parentJti: passportIdSchema.optional(),
  })
  .strict();

/**
 * The claims of one link (ADR-005 item 2).
 *
 * `iss` is the node that signed this link and `cnf.jkt` is the thumbprint of the
 * key it will prove possession of at the handshake, so a passport copied out of
 * a log is useless to its reader. `sub` is the node whose request the task is —
 * it is preserved along the whole chain — and `act.sub` names the node currently
 * acting on its behalf, in the RFC 8693 shape.
 */
export const passportClaimsSchema = z
  .object({
    iss: workloadSpiffeIdSchema,
    sub: workloadSpiffeIdSchema,
    /** The peer this link may be presented to, and no other. */
    aud: workloadSpiffeIdSchema,
    iat: z.int().min(0),
    exp: z.int().min(0),
    jti: passportIdSchema,
    /** Holder-of-key: the RFC 7638 thumbprint of the holder's identity key (RFC 7800). */
    cnf: z.object({ jkt: keyIdSchema }).strict(),
    task: passportTaskSchema,
    scope: passportScopeSchema,
    /** The meaning hash of the issuer's signed policy set, and the officer who signed it. */
    policy: z.object({ hash: sha256Schema, signer: z.string().min(1) }).strict(),
    /** The canonical AuthZEN exchange request this link was issued for (architecture 4.3). */
    exchange: z.object({ hash: sha256Schema }).strict(),
    /** RFC 8693 actor. Present on every delegated link and absent on the root. */
    act: z.object({ sub: workloadSpiffeIdSchema }).strict().optional(),
  })
  .strict();

/**
 * The chain as it travels: root first, the link being presented last.
 *
 * Deliberately unbounded here. "No passport at all" and "a chain longer than this organization
 * accepts" are refusals of a **caller** — BLOCKED, with a `passport.verify` receipt naming
 * which — and a schema that rejected them first would turn both into an envelope error that
 * says nothing about the caller. What the schema fixes is the shape: compact tokens, in order.
 */
export const passportChainSchema = z.array(z.string().min(1));

/**
 * What an ADMITTED decision says about the passport it was admitted under.
 *
 * Identifiers, hashes and bounds — never the token itself, which the caller
 * already holds and no third reader needs. `parentScope` is what the dashboard
 * renders the narrowing from (SUP-1245).
 */
export const admittedPassportSchema = z
  .object({
    jti: passportIdSchema,
    parentJti: passportIdSchema.optional(),
    /** The `jti` of the root — the chain a session budget counts against (Q13). */
    chainId: passportIdSchema,
    taskId: passportIdSchema,
    depth: z.int().min(0).max(MAX_PASSPORT_DEPTH),
    maxDepth: z.int().min(0).max(MAX_PASSPORT_DEPTH),
    issuer: workloadSpiffeIdSchema,
    audience: workloadSpiffeIdSchema,
    issuedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    exchangeHash: sha256Schema,
    /** SHA-256 over the canonical form of `scope`, as the receipts record it. */
    scopeHash: sha256Schema,
    scope: passportScopeSchema,
    parentScope: passportScopeSchema.optional(),
  })
  .strict();

export type PassportScope = z.infer<typeof passportScopeSchema>;
export type PassportTask = z.infer<typeof passportTaskSchema>;
export type PassportClaims = z.infer<typeof passportClaimsSchema>;
export type PassportChain = z.infer<typeof passportChainSchema>;
export type AdmittedPassport = z.infer<typeof admittedPassportSchema>;
