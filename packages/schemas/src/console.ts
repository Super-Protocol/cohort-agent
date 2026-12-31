import { z } from 'zod';

import { exchangeProposalSchema } from './authzen.js';
import {
  agentSpiffeIdSchema,
  evidenceDigestSchema,
  hostnameSchema,
  keyIdSchema,
  sha256Schema,
  tokenSchema,
} from './common.js';
import { guardrailsFactsSchema } from './guardrails.js';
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

/* ------------------------------------------------- console: identity and roles */

/**
 * The three roles, as the node reads them off a token and as the appendix of
 * ADR-010 names them in every `requiredRole`.
 *
 * A ladder and not three independent sets: an `operator` may everything a
 * `viewer` may and an `officer` everything an `operator` may (ADR-010 §1.4). The
 * order of the literals is the order of the ladder, and `CONSOLE_ROLES` is what
 * both the node's guard and the dashboard's rendering rank by, so that a
 * convenience on screen cannot disagree with the enforcement point about which
 * role outranks which.
 */
export const CONSOLE_ROLES = ['viewer', 'operator', 'officer'] as const;
export const consoleRoleSchema = z.enum(CONSOLE_ROLES);
export type ConsoleRole = z.infer<typeof consoleRoleSchema>;

/**
 * The identity provider an organization authorizes its changes through
 * (ADR-010 §1.3).
 *
 * **Signed state, not a form field.** Who may authorize a change to an
 * organization's boundary is a trust decision of the same class as which cloud
 * roots are pinned, so this document lives inside the pack's signed `trust`
 * section (`packages/schemas/src/policy-set.ts`) and nowhere else. The listing
 * gains no identity-provider parameter. The node serves it back unchanged at
 * `GET /internal/console/identity-provider`, which is the one console route that
 * needs no token: a sign-in page has to be drawable before anybody is signed in.
 *
 * The client **secret** is not here. It is a credential, so it travels in the
 * pack's unsigned `credentials` sibling, for the same reason the Router key does:
 * the signed trust section is archived verbatim into the published session bundle
 * (SUP-1296).
 */
export const identityProviderSchema = z
  .object({
    /**
     * The issuer, exactly as the provider spells it in its own tokens.
     *
     * Compared to `iss` by equality and never by prefix, and discovery is read
     * from `<issuer>/.well-known/openid-configuration`. Keycloak in development
     * mode derives `iss` from the request's `Host` header, which is why ADR-010
     * §6 requires the provider to run in production mode with `KC_HOSTNAME`
     * fixed: an issuer that moves with the request cannot be pinned.
     */
    issuer: z.url(),
    /** The confidential client the dashboard signs in as, and the token's `aud`. */
    clientId: z.string().min(1).max(200),
    /** What to call the provider on screen, as the officer named it. */
    displayName: z.string().min(1).max(40),
    /**
     * Where the roles are in the token, as an RFC 6901 JSON pointer.
     *
     * A pointer rather than a claim name because providers disagree about the
     * shape: Keycloak's realm roles are at `/realm_access/roles`, and the realms
     * SUP-1378 deployed map them to a flat `/roles` as well. Whatever it points
     * at must be an array of strings; anything else is a token with no role,
     * which is a 403 and not a crash.
     */
    roleClaim: z
      .string()
      .regex(/^(\/[^/]+)+$/, 'must be a JSON pointer like /realm_access/roles')
      .default('/realm_access/roles'),
    /**
     * Which name in that array means which role.
     *
     * Named here rather than assumed, because a realm that already has an
     * `officer` role for something else must be able to say so. Every other name
     * in the claim is ignored — Keycloak always ships `default-roles-<realm>`,
     * `offline_access` and `uma_authorization`, and a node that refused a token
     * carrying them would refuse every token.
     */
    roles: z
      .object({
        officer: z.string().min(1).max(200),
        operator: z.string().min(1).max(200),
        viewer: z.string().min(1).max(200),
      })
      .strict()
      .default({ officer: 'officer', operator: 'operator', viewer: 'viewer' }),
    /**
     * The claim the audience is read from.
     *
     * `aud` by default, which is what the realms SUP-1378 deployed set through an
     * audience mapper. `azp` is accepted only where the pack says so, for a
     * provider that cannot be made to put an audience on an access token at all
     * (ADR-010 §1.2).
     */
    audienceClaim: z.enum(['aud', 'azp']).default('aud'),
    /**
     * The provider's own Deployment Evidence, where the organization pins it
     * (ADR-010 §6).
     *
     * Optional, and its absence is a fact a reader is told rather than a default
     * that hides: a change authorized through an unpinned provider is recorded
     * with no `idp.evidence_digest`, and `verify` prints "identity provider: not
     * attested" in the section of things it could not prove. Checking it against
     * the running provider is SUP-1380's, with the applied receipts; this version
     * carries it and records it.
     */
    evidence: z
      .object({
        hostname: hostnameSchema,
        cloud: tokenSchema,
        cloudBuild: tokenSchema,
        digest: evidenceDigestSchema,
      })
      .strict()
      .optional(),
  })
  .strict();

/**
 * `GET /internal/console/whoami` — the token this request arrived with, as the
 * node read it.
 *
 * Everything on it is derived from the verified token and from the signed pack;
 * nothing is taken from the dashboard. It is what the console's role-aware
 * rendering is drawn from, which ADR-010 §1.2 is careful to call a convenience:
 * the node refuses the request either way, and a screen that drew a control this
 * answer says is out of reach would be drawing a control the node answers 403 to.
 *
 * `subjectHash` is what a receipt of this person's change carries —
 * `sha256(iss + "|" + sub)` — and the display name is served beside it precisely
 * so that a reader can see the published document holds the hash and not the
 * name.
 */
export const whoamiSchema = z
  .object({
    /** `sha256(iss + "|" + sub)`, in this repository's one hash framing. */
    subjectHash: sha256Schema,
    role: consoleRoleSchema,
    /**
     * The name the token carried — `name`, else `preferred_username`.
     *
     * Absent on a token that carries neither, which is a provider's choice and
     * not a fault: the subject hash is the identity this node acts on.
     */
    displayName: z.string().min(1).max(200).optional(),
    /** `auth_time`, ISO 8601 UTC. When this person last actually authenticated. */
    authTime: z.iso.datetime().optional(),
    /** `exp` of the access token, ISO 8601 UTC. */
    expiresAt: z.iso.datetime(),
    /** The provider that issued it, as the signed pack names it. */
    provider: z.string().min(1).max(40),
    issuer: z.url(),
  })
  .strict();

export type IdentityProvider = z.infer<typeof identityProviderSchema>;
export type WhoAmI = z.infer<typeof whoamiSchema>;

/* ------------------------------------------------------- console: node facts */

/**
 * The eight open standards this product is built on, by the id both halves of
 * the UI key off (ADR-010 §9, SUP-1387).
 *
 * The ids are the console's own (`apps/dashboard/src/copy/operator.ts`), so the
 * Overview row and the contextual chip read one definition and a standard cannot
 * be in the table and missing from the chips. ADR-010 §9's table wrote `oauth21`
 * for the id the merged console calls `oauth`; one spelling is the point, and
 * this is it.
 */
export const STANDARD_IDS = ['cedar', 'rats', 'oauth', 'otel', 'mcp', 'a2a', 'spiffe', 'guardrails'] as const;
export const standardIdSchema = z.enum(STANDARD_IDS);

/**
 * Cedar: the engine, the language, and the set this node is running.
 *
 * `engineVersion` is read from the manifest of the `@cedar-policy/cedar-wasm`
 * this process actually loaded and is absent where that read failed — a version
 * this node cannot establish is not served as a guess. `languageVersion` and
 * `policyHash` come off `policy.loaded`, the receipt the node writes before it
 * serves anything, so they are the set under which every later decision was made.
 */
export const cedarFactsSchema = z
  .object({
    engineVersion: z.string().min(1).optional(),
    /** Cedar language version, as the engine reported it when the set was loaded. */
    languageVersion: z.string().min(1),
    /** `policy.hash` — the meaning hash of the set in force. */
    policyHash: sha256Schema,
    /**
     * The generation of the applied boundary, where this node keeps generations.
     *
     * Absent until the sealed state of ADR-010 §3 exists (SUP-1380). A node that
     * served `0` for "no generations yet" would be claiming the pack's own set is
     * generation 0 of a history it does not keep.
     */
    generation: z.int().min(0).optional(),
  })
  .strict();

/**
 * IETF RATS: the evidence about this node, and who has checked it.
 *
 * Every field is the pack's or this node's own receipts, because **a node does
 * not attest itself** (ADR-009): the digest is what the officer signed, the cloud
 * and the build are what collects and serves the evidence, and the one thing that
 * says the evidence was actually checked is a peer that completed the two-way
 * handshake into this node — it verified this node's evidence over a pinned
 * channel before this node ever answered it.
 *
 * `attestationType` is deliberately not here. The challenge type lives in the
 * evidence document the cloud serves, which peers read and this process never
 * does; serving one from the chart or from a default would put a claim about
 * hardware on the one screen that may not carry an unverified one.
 */
export const ratsFactsSchema = z
  .object({
    /** `trust.boundary.evidenceDigest` — the version the officer approved. */
    evidenceDigest: evidenceDigestSchema,
    /** The cloud that collects this node's evidence, and the API build that does it. */
    cloud: tokenSchema,
    cloudBuild: tokenSchema,
    /** The last peer that attested this node and completed a handshake with it. */
    lastObservedBy: z.object({ hostname: hostnameSchema, at: z.iso.datetime() }).strict().optional(),
  })
  .strict();

/**
 * OAuth 2.1 and the passport profile the node's own tokens follow (ADR-005).
 *
 * Two different token surfaces in one row, which is what the standard covers
 * here: the **passport** this node issues for a task, and the **person's** token
 * the console is read with. `profile` and `specification` are facts about the
 * code — a key-bound JWS-signed JWT whose subject is a SPIFFE ID — and `issuer`
 * and `clientId` are the signed pack's identity provider, absent on a deployment
 * that names none.
 */
export const oauthFactsSchema = z
  .object({
    /** The passport profile, as a token: `task-bound-jwt-holder-of-key`. */
    profile: tokenSchema,
    /** The IETF draft the passport is compatible with, verbatim. */
    specification: z.string().min(1),
    issuer: z.url().optional(),
    clientId: z.string().min(1).optional(),
  })
  .strict();

/** OpenTelemetry: the SDK the receipts are written with, the key that signs them, how many. */
export const otelFactsSchema = z
  .object({
    sdkVersion: z.string().min(1).optional(),
    /** The receipt key's `kid` — the key `identity.json` publishes for this session. */
    receiptKeyKid: keyIdSchema,
    /** Receipts this node has written in this session. */
    receipts: z.int().min(0),
  })
  .strict();

/** MCP: the records server of this Pod, as it answered over loopback. */
export const mcpFactsSchema = z
  .object({
    /** The server's own name from the initialize result, e.g. `cohort-agent-records`. */
    server: z.string().min(1),
    serverVersion: z.string().min(1).optional(),
    sdkVersion: z.string().min(1).optional(),
    /** The tools it advertises, in the order it lists them. */
    tools: z.array(z.string().min(1)),
  })
  .strict();

/** A2A: the SDK, the protocol version of the Agent Card, and the schemas it advertises. */
export const a2aFactsSchema = z
  .object({
    sdkVersion: z.string().min(1).optional(),
    protocolVersion: z.string().min(1),
    /** Where the card is: the gate serves it unauthenticated on this node's hostname. */
    agentCardUrl: z.url(),
    /** The message schemas this node accepts, which is what the card advertises. */
    schemas: z.array(z.string().min(1)),
  })
  .strict();

/** SPIFFE: the workload identity this node acts under (architecture 4.1). */
export const spiffeFactsSchema = z
  .object({
    /** The stable id, which is the Cedar principal. */
    spiffeId: agentSpiffeIdSchema,
    /** This process's own instance, the segment a passport's `sub` carries. */
    instance: z.string().min(1),
  })
  .strict();

/* NeMo Guardrails: `guardrailsFactsSchema` of `guardrails.ts`, which SUP-1394
   declared for this table and for `verify` — the version pinned in the sidecar
   image, the hash of the configuration inside the officer's signature, and what
   the last completion's rails did. This file had its own two-field copy of it
   while the rails were nobody's yet; one shape, served by the service that
   actually loads them (`GuardrailsService.facts`). */

/**
 * What this node is running of each standard — the Overview table's own document
 * (`GET /internal/console/facts`, ADR-010 §9).
 *
 * **`null` is an answer.** A deployment whose pack names no model has no
 * guardrails, a laboratory with no dataset has no records server, and a node that
 * has loaded no signed set has no Cedar facts. The screen draws those as "not in
 * this deployment" and shows nothing else; a table that filled them with a
 * default would be marketing on an evidence screen, which is the one kind of
 * screen this product cannot afford to put one on.
 *
 * Nothing here is a sentence, for the reason every document on this surface is
 * not: the node serves facts and the glossary serves words (CTO, 2026-12-29), so
 * `4 tools` and `last observed by …, 2 h ago` are composed by the dashboard out
 * of `copy/operator.ts` and no English enters the measured node image.
 */
export const nodeFactsSchema = z
  .object({
    version: z.literal('1'),
    observedAt: z.iso.datetime(),
    /** One entry per standard id, every id present, each one a fact or `null`. */
    standards: z
      .object({
        cedar: cedarFactsSchema.nullable(),
        rats: ratsFactsSchema.nullable(),
        oauth: oauthFactsSchema.nullable(),
        otel: otelFactsSchema.nullable(),
        mcp: mcpFactsSchema.nullable(),
        a2a: a2aFactsSchema.nullable(),
        spiffe: spiffeFactsSchema.nullable(),
        guardrails: guardrailsFactsSchema.nullable(),
      })
      .strict(),
  })
  .strict();

export type StandardId = z.infer<typeof standardIdSchema>;
export type CedarFacts = z.infer<typeof cedarFactsSchema>;
export type RatsFacts = z.infer<typeof ratsFactsSchema>;
export type OauthFacts = z.infer<typeof oauthFactsSchema>;
export type OtelFacts = z.infer<typeof otelFactsSchema>;
export type McpFacts = z.infer<typeof mcpFactsSchema>;
export type A2aFacts = z.infer<typeof a2aFactsSchema>;
export type SpiffeFacts = z.infer<typeof spiffeFactsSchema>;
export type NodeFacts = z.infer<typeof nodeFactsSchema>;
