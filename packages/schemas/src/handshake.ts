import { z } from 'zod';

import { exchangeProposalSchema, exchangeRequestSchema, exchangeResponseSchema } from './authzen.js';
import {
  agentSpiffeIdSchema,
  evidenceDigestSchema,
  hostnameSchema,
  keyIdSchema,
  sessionIdSchema,
  sha256Schema,
  tokenSchema,
} from './common.js';
import { admittedPassportSchema, passportChainSchema } from './passport.js';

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
 * behind it cannot disagree about where it happened. `passport.*` are the steps
 * of the chain check and are named exactly as `PassportStage` names them
 * (SUP-1247). `boundary.*` are the engine's (ADR-003); `error.*` is never
 * rendered as a decision.
 */
export const handshakeStageSchema = z.enum([
  'attestation.pre-check',
  'attestation.tls-pin',
  'attestation.evidence',
  'attestation.digest',
  'attestation.identity',
  'attestation.key-binding',
  'attestation.proof',
  'passport.pre-check',
  'passport.decode',
  'passport.issuer',
  'passport.signature',
  'passport.claims',
  'passport.binding',
  'passport.narrowing',
  'passport.request',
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
    /**
     * The passport the session was admitted under, as the responder verified it
     * (ADR-005). Identifiers, hashes and bounds only: the caller issued the
     * token and holds it, so echoing it back would add a copy and no fact.
     */
    passport: admittedPassportSchema.optional(),
    /** Present only on ADMITTED, set by the gate that admitted the session. */
    sessionId: z.string().optional(),
  })
  .strict();

/**
 * `/.well-known/cohort-agent/identity.json`, as the node builds it and the gate
 * publishes it. The builder and the verifier are
 * `@cohort-agent/peer-attestation` (SUP-1242); this schema is here so `verify`
 * and the tests can check a recorded document without importing the verifier.
 *
 * `spiffeId` is the **stable** id, which is what the Cedar principal is, and
 * `instance` is the segment the per-instance SVID and the passport `sub` append
 * to it: the workload identity of ADR-005 item 1 is the pair, published by the
 * deployment whose evidence binds the keys below.
 */
/**
 * One list of per-process keys an earlier lifetime of a deployment published
 * (SUP-1430).
 *
 * `instance` and `retiredAt` are required of every entry: a reader resolves a
 * signature across these keys, and a key that named neither the lifetime it
 * belonged to nor when it was succeeded would be an unattributed key in a list a
 * deployment vouches for.
 */
const retiredProcessKeysSchema = z
  .array(
    z
      .object({
        kid: keyIdSchema,
        jwk: z.record(z.string(), z.unknown()),
        instance: tokenSchema,
        retiredAt: z.iso.datetime(),
      })
      .strict(),
  )
  .optional();

export const identityDocumentSchema = z
  .object({
    version: z.literal('1'),
    hostname: hostnameSchema,
    evidenceDigest: evidenceDigestSchema,
    spiffeId: agentSpiffeIdSchema,
    /** Random per process start; never part of the stable id. */
    instance: tokenSchema,
    issuedAt: z.iso.datetime(),
    keys: z
      .object({
        identity: z.object({ kid: keyIdSchema, jwk: z.record(z.string(), z.unknown()) }).strict(),
        receipt: z.object({ kid: keyIdSchema, jwk: z.record(z.string(), z.unknown()) }).strict(),
        /**
         * The organization signing key, where the deployment has one
         * (ADR-010 §2.1).
         *
         * Optional, and absent on every node whose pack names no identity
         * provider: such a node applies nothing and signs nothing, so publishing
         * a key would imply otherwise. Declared here because this schema is what
         * the gate's admitted-caller envelope carries the caller's document in,
         * and a strict schema that did not know the field refused **every**
         * handshake whose caller holds a signing key — the whole document is
         * parsed, so one unrecognized key is an ERROR at the responder's
         * pre-check (found by SUP-1381's own suite, where the console-enabled
         * organization is the one that calls out).
         */
        signing: z
          .object({ kid: keyIdSchema, jwk: z.record(z.string(), z.unknown()) })
          .strict()
          .optional(),
        /** Signing keys this node has retired; documents they signed still verify. */
        retiredSigning: z
          .array(z.object({ kid: keyIdSchema, jwk: z.record(z.string(), z.unknown()) }).strict())
          .optional(),
        /**
         * The per-process keys of this deployment's earlier lifetimes
         * (SUP-1430).
         *
         * Both keys die with the process that generated them, which leaves a
         * **persistent** session store publishing the spans of every process
         * that ever wrote into it against the one receipt key the document
         * carries. So the public halves are kept on the sealed claim and
         * published here, each with the `instance` that served it and the
         * `retiredAt` of the start that found that process gone; `verify`
         * resolves a span's signer across the receipt keys and a proof's or a
         * passport's across the identity keys.
         *
         * Optional for the reason `signing` above is, and declared here for the
         * same one: this schema is what the gate's admitted-caller envelope
         * carries the caller's document in, and a strict schema that did not
         * know the field would refuse **every** handshake whose caller has
         * restarted once.
         */
        retiredIdentity: retiredProcessKeysSchema,
        retiredReceipt: retiredProcessKeysSchema,
      })
      .strict(),
    signature: z.string().min(1),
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
    /** The **stable** SPIFFE id from the caller's identity document, as the Cedar principal. */
    spiffeId: z.string().min(1),
    /** The per-process instance the same document publishes (ADR-005 item 1). */
    instance: tokenSchema,
    /**
     * The document itself, exactly as the gate fetched it over the pinned
     * channel. The node re-derives `identityHash` from it and reads the identity
     * key out of it to check the passport chain's last link, so the one fact the
     * gate cannot summarise into a field travels whole (ADR-005 item 4).
     */
    identity: identityDocumentSchema,
    /**
     * The caller's Deployment Evidence, byte for byte as the gate fetched it at
     * `/.well-known/swarm-evidence`, and the TLS leaf the channel it was fetched
     * over was pinned to (SUP-1453).
     *
     * Here for the same reason `identity` is: the gate summarises what it checked
     * into `evidenceDigest` and `tlsFingerprint`, and a digest is not a document a
     * sceptic can re-check. The node archives these two into the session's bundle
     * the moment an inbound verdict is reached, so a peer that only ever called
     * **in** during a session is still re-checkable offline — before SUP-1453 its
     * evidence was archived only where the node verified it on the way out, and an
     * arc cut short before the responder answered published a bundle that read
     * `INCOMPLETE` for a reason that had nothing to do with what went wrong.
     *
     * Required, unlike `requesterSessionId` below: this envelope never crosses an
     * organization boundary — the gate and the node are two containers of one
     * deployment, released together — so there is no older writer of it to stay
     * compatible with.
     */
    evidenceBundleJson: z.string().min(1),
    tlsLeafPem: z.string().min(1),
    policyHash: z.string().min(1),
    policySigner: z.string().min(1),
    exchangeHash: sha256Schema,
    proofJws: z.string().min(1),
    /**
     * The passport chain the caller presented with its `HandshakeProve`, root
     * first. The gate forwards it without reading it: what a scope permits is
     * the node's question, and the node is where the `passport.*` receipts are
     * written.
     */
    passportChain: passportChainSchema,
    /**
     * The **requester's** session id, where the hello carried one
     * (ADR-010 §5.1).
     *
     * Named apart from the gate-minted `sessionId` that
     * {@link handshakeDecisionSchema} already carries, because they are different
     * things: that one is this gate's handle on an admitted exchange, and this one
     * is the session the *caller* is running, which every participant files its
     * receipts under so `verify --from` merges them without five deployments
     * having been configured with one `COHORT_SESSION_ID`.
     *
     * Optional, and its absence is the compatibility case rather than a fault: a
     * `0.1.8` gate picks five named fields out of a hello and drops the rest, so a
     * caller that sends it reaches a responder that ignores it — and a caller that
     * sends none is a responder filing under its own `COHORT_SESSION_ID`, exactly
     * as before. It stays **outside** the `HandshakeProve` JWS, whose binding
     * covers `{nonce, calleeHost, callerHost, exchangeHash}`: adding it would
     * change the proof for every `0.1.8` responder, which is the protocol bump Q23
     * defers until all five organizations run `0.2.0`.
     */
    requesterSessionId: sessionIdSchema.optional(),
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
 * listens on localhost, so only something inside the same Pod can post it — and
 * on a published cluster space that is the *only* thing that can, measured
 * (architecture 2.7). It exists because the requester's half of the handshake
 * has to be driven by something, and that something is the local agent
 * (SUP-1248). The peer is named by organization rather than by hostname on
 * purpose — where that organization is, and what to expect of it, is the signed
 * pack's answer and not the caller's.
 */
export const internalInitiateSchema = z
  .object({
    peerOrganization: tokenSchema,
    datasetId: tokenSchema,
    proposal: exchangeProposalSchema,
    /**
     * The session this handshake is part of, where the caller is running one
     * (ADR-010 §5.1).
     *
     * The console-started act names it so the id reaches the responder in the
     * hello; the bootstrap act names none and the node files under
     * `COHORT_SESSION_ID`, which is what the listing constant remains for.
     */
    requesterSessionId: sessionIdSchema.optional(),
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
