import { z } from 'zod';

import { exchangeProposalSchema } from './authzen.js';
import { evidenceDigestSchema, hostnameSchema, keyIdSchema, sha256Schema, tokenSchema } from './common.js';
import { handshakeOutcomeSchema } from './handshake.js';
import { nodePolicyViewSchema } from './session.js';

/**
 * What the product surface reads from, and writes to, its own node (SUP-1313).
 *
 * `session.ts` is the session as the audit board needed it. This file is what the
 * application designed in SUP-1309 needs on top of it: the receipt stream the
 * Session Room animates, the sessions list a person lands on, and the three
 * console pages — boundary, peer approvals, sessions — in both directions.
 *
 * One rule governs every document here, decided by the CTO on 2026-12-29:
 *
 * > **The node serves receipts; the glossary serves sentences.**
 *
 * So nothing below carries a sentence, a label, a rendered duration or a state
 * name a reader would read. Every field is a value the node holds — out of its
 * own receipts, out of the officer-signed pack, or out of the signed policy set —
 * and `apps/dashboard/src/copy/product.ts` is where it becomes English. Two
 * reasons it is that way round: the copy stays in the one file the Videographer
 * also works from (SUP-1310), and no English goes into the measured node image,
 * where a wording change would move the image digest and re-pin the listing
 * (SUP-1292).
 *
 * The second rule is the boundary's: everything here is served on the node's
 * loopback surface, to the dashboard container of the same Pod, and nothing here
 * crosses an organization boundary. The gate does not relay any of it.
 */

/* --------------------------------------------------------- the receipt stream */

/**
 * One receipt this node wrote, as the Session Room reads it.
 *
 * A pure projection: one entry per receipt, the span name verbatim, and only the
 * typed attributes a sentence template may interpolate. There is no `text` and no
 * `state` — the frontend folds consecutive entries of one name, maps the name to
 * a template and derives done / now / next from the act — and there is no entry
 * for anything that has not happened.
 *
 * `name` is a `SpanName` from `packages/receipts/src/attributes.ts`. It is typed
 * as a plain string because the reader does not require it to be one: a node that
 * starts writing a new span renders raw on an older frontend rather than needing a
 * frontend release before it can tell the truth.
 */
export const sessionReceiptSchema = z
  .object({
    /** The span id the receipt was written under — the id in the session bundle. */
    spanId: z.string().min(1),
    /** The span name, verbatim, e.g. `handshake.outcome`. */
    name: z.string().min(1),
    /** Receipt end time, ISO 8601 UTC. The node's clock, never the browser's. */
    at: z.iso.datetime(),
    /**
     * The display name the officer-signed pack gives `peer.hostname`.
     *
     * The display name rather than the hostname because the pack is where a peer's
     * name on screen comes from (`PackPeer.displayName`, SUP-1249) and identifiers
     * are secondary on this surface. Absent on a span that names no peer, and on a
     * peer the pack does not approve — a hostname this organization never approved
     * has no name here to give it.
     */
    peer: z.string().min(1).optional(),
    /** `outcome`, on `handshake.outcome` and on nothing else. */
    outcome: handshakeOutcomeSchema.optional(),
    /**
     * `stage`, on `handshake.outcome` — where the handshake stopped.
     *
     * Typed as a plain string and not as `handshakeStageSchema`, because the
     * attribute arrives in either spelling: the node's own outcome carries the
     * prefixed name (`attestation.digest`) and the peer verifier's refusal
     * carries the bare one (`digest`), and both are receipts this node wrote.
     * The reader normalises them; a schema that rejected one spelling would drop
     * half the refusals of a session.
     *
     * Served because an outcome without it cannot be read: a retried refusal and
     * a final one carry the same `BLOCKED`, and only the stage says that one
     * could not read the peer's evidence while the other read it and found a
     * version nobody approved (SUP-1363).
     */
    stage: z.string().min(1).optional(),
    /**
     * `message.schema`, on an `egress.message` whose decision was `allow`.
     *
     * Absent on a refused one: `egress.decision: reject` is a receipt of a message
     * that did **not** cross, it carries `message.hash: ''` by construction
     * (`packages/egress/src/gateway.ts`), and a schema here would let the rail say
     * it left the perimeter.
     */
    schema: z.string().min(1).optional(),
    /**
     * Which way the message went, from this node's point of view.
     *
     * Only ever `out` today, and that is a fact about the receipts rather than a
     * simplification: `egress.message` is written by the egress gateway, which runs
     * when something leaves. An arriving message is bounded by the *sender's*
     * gateway and reaches this node through its gate, which writes the inbound half
     * — so `in` is reserved for that receipt and is served the day the node sees it.
     */
    direction: z.enum(['in', 'out']).optional(),
  })
  .strict();

/**
 * The stream: every receipt of this session, in one stable order.
 *
 * Ordered by receipt end time, then by span id, which is what makes it usable for
 * animation — two receipts written in the same millisecond keep one order across
 * every read, so a rail that re-reads the stream does not reshuffle rows under a
 * transition. `observedAt` is the node's clock when it answered, so the surface's
 * UTC time comes from a node and not from the machine the browser runs on.
 */
export const sessionReceiptStreamSchema = z
  .object({
    version: z.literal('1'),
    /** `cohort.session_id` — the session these receipts are filed under. */
    sessionId: z.string().min(1),
    observedAt: z.iso.datetime(),
    receipts: z.array(sessionReceiptSchema),
  })
  .strict();

/* ------------------------------------------------------------ the sessions list */

/**
 * One row of the sessions list — the page a person lands on (CEO, 2026-12-29).
 *
 * A session with three laboratories has three handshake outcomes and one result,
 * so there is no single "the outcome": `end` is what the session itself produced
 * and `outcomes` counts the decisions that got it there (CTO, 2026-12-29).
 *
 * `startedAt` and `durationMs` are values, not the rendered `startedAt` /
 * `duration` strings of `SessionSummary` in `apps/dashboard/src/lib/room.ts`: a
 * node does not format a duration for a reader, for the same reason it does not
 * write a sentence.
 */
export const sessionSummarySchema = z
  .object({
    /** `cohort.session_id`. */
    id: z.string().min(1),
    /** The organizations that took part, by display name, in pack order. */
    participants: z.array(z.string().min(1)),
    /**
     * What the session produced.
     *
     * `range` is a `CohortResult` that crossed with a band; `suppressed` is one the
     * egress gateway suppressed below the threshold; `none` is a session that has
     * produced no result — which is the state of every session until one does, and
     * is not an error.
     */
    end: z.enum(['range', 'suppressed', 'none']),
    /** How the handshakes of this session went. Every decision is in exactly one bucket. */
    outcomes: z
      .object({
        admitted: z.int().min(0),
        declined: z.int().min(0),
        blocked: z.int().min(0),
      })
      .strict(),
    startedAt: z.iso.datetime(),
    /**
     * When the session reached its end: the `at` of the `egress.message` receipt
     * that carried the result out.
     *
     * The one fact about the window only this node holds, and the reason it is here
     * rather than a duration: elapsed time is `observedAt - startedAt`, which the
     * reader of this document already has, while a `durationMs` computed from the
     * node's clock kept growing after the session had produced its answer — a row
     * reading a longer duration on every poll of a session that ended minutes ago.
     *
     * Absent on a session that has produced no result, and absent on the side that
     * **received** one: a receipt is written when something leaves, so the sponsor's
     * node times the arrival of nothing. Serving the sponsor its own last receipt
     * instead would be a window this node measured and did not observe.
     */
    endedAt: z.iso.datetime().optional(),
  })
  .strict();

/**
 * The sessions this node holds.
 *
 * One process is one session (`COHORT_SESSION_ID`), so this is a list of one
 * today and is a list anyway: the receipt store is keyed by session, the console
 * is a document rather than a live board, and a surface built around a single row
 * would have to be rebuilt the first time a node outlives a session.
 *
 * The `verdict` column of the sessions list is deliberately not here. A verdict is
 * what `verify` concluded over a bundle, and `verify` is a reader of the published
 * bundle — a node that reported its own session VERIFIED would be asserting the
 * one thing the whole proof surface exists not to take on trust.
 */
export const sessionListSchema = z
  .object({
    version: z.literal('1'),
    observedAt: z.iso.datetime(),
    sessions: z.array(sessionSummarySchema),
  })
  .strict();

/* -------------------------------------------------------------- console: boundary */

/**
 * One editable part of the boundary sentence in the Organization Console.
 *
 * The sentence **is** the policy: every slot is a value read out of the signed
 * Cedar set, and `source` names the `@id` of the rule it came out of so a reader
 * can line the sentence up with the text beside it.
 *
 * `value` is the Cedar value and never a noun for a reader. For `aggregate`,
 * `range` and `minimum` the two coincide; for the two `forbid` slots the value is
 * the context attribute the rule is keyed on (`rawRecords`, `freeText`) and the
 * console renders its own noun for those two ids out of `product.ts`. That is the
 * same split as everywhere else here, and the reason is the same: a noun in this
 * document would be English in the measured image.
 */
export const boundarySlotSchema = z
  .object({
    /** The slot in the sentence: `aggregate`, `range`, `classes`, `minimum`, `raw`, `free-text`. */
    id: z.string().min(1),
    /** The value out of the set. A list slot joins its members with `, `. */
    value: z.string().min(1),
    /** `permit` slots read as what is allowed, `forbid` slots as what never leaves. */
    effect: z.enum(['permit', 'forbid']),
    /** Cedar `@id` of the rule this value lives in. */
    source: z.string().min(1),
  })
  .strict();

/** One `.cedar` file of the signed set, as the officer wrote it. */
export const policySourceFileSchema = z
  .object({
    file: z.string().min(1),
    text: z.string().min(1),
  })
  .strict();

/**
 * A boundary change somebody asked for and nobody has signed.
 *
 * The only write the console has over a boundary, and it deliberately changes
 * nothing: the boundary is a Cedar set under a privacy officer's signature, the
 * node refuses to start on a set whose signature or meaning hash does not check
 * out, and a runtime mutation would be the one hole that makes every receipt
 * underneath it unverifiable. So a proposal is recorded, served back, and applied
 * by a human — the officer signs a new set and the deployment is rolled onto it.
 *
 * `basePolicyHash` is the meaning hash the proposal was composed against, so a
 * proposal cannot be presented as a change to a set that has since moved.
 */
export const boundaryProposalSchema = z
  .object({
    /** Stable within this process; the officer's own change record is the signed set. */
    id: z.string().min(1),
    /** The meaning hash this node was running when the change was asked for. */
    basePolicyHash: sha256Schema,
    requestedBy: z.string().min(1),
    requestedAt: z.iso.datetime(),
    note: z.string().min(1).optional(),
    /** What was asked for. Every field absent means "leave this as the set has it". */
    change: z
      .object({
        /** The smallest sample a release may be computed over. */
        minimum: z.int().min(1).optional(),
        /** The output kinds the boundary permits. */
        outputKinds: z.array(tokenSchema).optional(),
        /** The attribute classes a release may name. A subset of the signed set's own. */
        attributeClasses: z.array(z.string().min(1)).optional(),
      })
      .strict(),
    /** Always false. A proposal that applied itself would not be a proposal. */
    applied: z.literal(false),
    /** The officer whose signature turns this into a boundary. */
    signatureRequiredBy: keyIdSchema,
  })
  .strict();

/** What the console asks for when a reader changes a slot. */
export const boundaryChangeRequestSchema = z
  .object({
    requestedBy: z.string().min(1).max(200),
    note: z.string().min(1).max(500).optional(),
    minimum: z.int().min(1).max(100_000).optional(),
    outputKinds: z.array(tokenSchema).min(1).max(16).optional(),
    attributeClasses: z.array(z.string().min(1).max(120)).min(1).max(64).optional(),
  })
  .strict()
  .refine(
    (value) => value.minimum !== undefined || value.outputKinds !== undefined || value.attributeClasses !== undefined,
    { message: 'a proposal has to ask for a change to at least one of minimum, outputKinds, attributeClasses' },
  );

/**
 * The boundary page: the sentence, the Cedar beside it, and who approved both.
 *
 * `policy` is the same {@link nodePolicyViewSchema} the session document carries,
 * so the console and the board cannot disagree about which set is loaded.
 */
export const consoleBoundarySchema = z
  .object({
    version: z.literal('1'),
    observedAt: z.iso.datetime(),
    policy: nodePolicyViewSchema,
    slots: z.array(boundarySlotSchema),
    /** The whole signed set, file by file, in file-name order. */
    source: z.array(policySourceFileSchema),
    /** Changes asked for on this deployment and not yet signed, newest first. */
    proposals: z.array(boundaryProposalSchema),
  })
  .strict();

/* --------------------------------------------------------- console: peer approvals */

/**
 * One peer of the signed pack, and what this node knows about it.
 *
 * "Who may ask, and under which version" is the console's own heading, and both
 * halves are the pack's: a peer is in this list because the officer approved it,
 * and the versions beside it are the digests the officer approved for it. What the
 * session added — the decision its last request got, the digest it was observed
 * running, the request itself — is this node's own observation and is absent until
 * it has one.
 */
export const consolePeerSchema = z
  .object({
    organization: tokenSchema,
    displayName: z.string().min(1),
    hostname: hostnameSchema,
    cloud: tokenSchema,
    /** The API build of the cloud that collects this peer's evidence. */
    cloudBuild: tokenSchema,
    /** The digests the officer approved for this peer on that build. */
    approvedDigests: z.array(evidenceDigestSchema),
    /** What this node last observed the peer running, when it has verified one. */
    observedDigest: evidenceDigestSchema.optional(),
    /** The outcome of the last handshake between this node and the peer. */
    outcome: handshakeOutcomeSchema.optional(),
    /**
     * The proposal of this peer's last admitted request, as this node recorded it.
     *
     * Present only on the responder's side: it comes from what this node itself
     * admitted, never from a message. A requester's own outbound ask is on the
     * session document, so a peer this node only *asked* has none of these.
     *
     * It lasts as long as the session, not as long as the agreement the gate may
     * still forward traffic on — the console is read after the session is over
     * (SUP-1347).
     */
    lastRequest: exchangeProposalSchema.optional(),
  })
  .strict();

/**
 * A change to the approved peers that nobody has signed.
 *
 * The same shape and the same reason as {@link boundaryProposalSchema}: the peers
 * and the digests approved for them are the officer-signed `trust` section of the
 * organization pack, which the node verifies before it starts and archives
 * verbatim into every session bundle. A node that could add an approved digest at
 * runtime would be a node whose own evidence says nothing.
 */
export const peerApprovalProposalSchema = z
  .object({
    id: z.string().min(1),
    requestedBy: z.string().min(1),
    requestedAt: z.iso.datetime(),
    note: z.string().min(1).optional(),
    /** The peer this is about, by the organization the pack names. */
    organization: tokenSchema,
    /** What was asked for: approve a digest for this peer, or withdraw one. */
    change: z.enum(['approve', 'withdraw']),
    cloudBuild: tokenSchema,
    digest: evidenceDigestSchema,
    applied: z.literal(false),
    signatureRequiredBy: keyIdSchema,
  })
  .strict();

export const peerApprovalChangeRequestSchema = z
  .object({
    requestedBy: z.string().min(1).max(200),
    note: z.string().min(1).max(500).optional(),
    organization: tokenSchema,
    change: z.enum(['approve', 'withdraw']),
    cloudBuild: tokenSchema,
    digest: evidenceDigestSchema,
  })
  .strict();

export const consolePeersSchema = z
  .object({
    version: z.literal('1'),
    observedAt: z.iso.datetime(),
    /** The officer whose signature the pack carries. */
    officerKid: keyIdSchema,
    peers: z.array(consolePeerSchema),
    proposals: z.array(peerApprovalProposalSchema),
  })
  .strict();

/* --------------------------------------------------------------- console: sessions */

/**
 * Start a session: the one console write that changes something now.
 *
 * It is a write the node already had — the opening act of `CohortDriverService`,
 * which handshakes each organization the signed study brief addresses and sends it
 * the criteria. There is nothing to parameterise: whom to ask is the brief's, where
 * they are is the pack's, and what may be asked is the boundary's. A body that
 * named any of them would be a caller choosing what the officer signed.
 */
export const sessionStartRequestSchema = z
  .object({
    requestedBy: z.string().min(1).max(200),
  })
  .strict();

/**
 * What starting a session answers with.
 *
 * The act runs off the request, like an inbound `CohortCriteria` does: a handshake
 * with every addressed organization plus a model call per note is minutes of work,
 * and the console reads the result off the receipt stream rather than off this
 * response. `accepted: false` is this deployment having nothing to ask — a node
 * with no study brief is not a node that failed.
 */
export const sessionStartSchema = z
  .object({
    accepted: z.boolean(),
    sessionId: z.string().min(1),
    /** The organizations the brief addresses, by display name. */
    asking: z.array(z.string().min(1)),
    /** Why nothing was started. Absent when something was. */
    reason: z.enum(['no-study-brief', 'already-running']).optional(),
  })
  .strict();

export type SessionReceipt = z.infer<typeof sessionReceiptSchema>;
export type SessionReceiptStream = z.infer<typeof sessionReceiptStreamSchema>;
export type SessionSummary = z.infer<typeof sessionSummarySchema>;
export type SessionList = z.infer<typeof sessionListSchema>;
export type BoundarySlot = z.infer<typeof boundarySlotSchema>;
export type PolicySourceFile = z.infer<typeof policySourceFileSchema>;
export type BoundaryProposal = z.infer<typeof boundaryProposalSchema>;
export type BoundaryChangeRequest = z.infer<typeof boundaryChangeRequestSchema>;
export type ConsoleBoundary = z.infer<typeof consoleBoundarySchema>;
export type ConsolePeer = z.infer<typeof consolePeerSchema>;
export type PeerApprovalProposal = z.infer<typeof peerApprovalProposalSchema>;
export type PeerApprovalChangeRequest = z.infer<typeof peerApprovalChangeRequestSchema>;
export type ConsolePeers = z.infer<typeof consolePeersSchema>;
export type SessionStartRequest = z.infer<typeof sessionStartRequestSchema>;
export type SessionStart = z.infer<typeof sessionStartSchema>;
