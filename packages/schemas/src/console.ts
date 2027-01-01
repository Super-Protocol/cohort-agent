import { z } from 'zod';

import { exchangeProposalSchema } from './authzen.js';
import {
  agentSpiffeIdSchema,
  evidenceDigestSchema,
  hostnameSchema,
  keyIdSchema,
  sessionIdSchema,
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

/* ------------------------------------------------- console: roles */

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
    /**
     * The hash of the parameters this session was started with (ADR-010 §5.1).
     *
     * Present on a session an operator started from the console, which is the only
     * kind that has parameters of its own: the bootstrap act runs the signed brief,
     * and a session this node learned about from a caller's hello is the *caller's*
     * — its parameters are a document that node signed, not this one.
     */
    parametersHash: sha256Schema.optional(),
    /** When an operator stopped it. Absent on a session nobody stopped. */
    stoppedAt: z.iso.datetime().optional(),
    /**
     * What is open under this session right now — what a stop would close
     * (ADR-010 §5.1, SUP-1420).
     *
     * Served beside the row for the reason `ConsolePeer.open` is (appendix, #88):
     * the confirmation an operator reads before stopping says *this closes two
     * agreements and stops one run*, and the number has to come from the very
     * store the stop will empty, not from a screen's arithmetic over a list.
     *
     * `gateSessions` and not `sessions`, beside an `id` that means the other thing
     * entirely: an agreement binds a **gate** session on its first message, while
     * the id above is the cohort session a reader merges a bundle by
     * (`SessionStopped.closed` keeps the same pair under the same names). Zero on
     * a session this node admitted nothing under, which is a fact and not an
     * absence.
     */
    open: z.object({ agreements: z.int().min(0), gateSessions: z.int().min(0) }).strict(),
    /**
     * Whether a stop of this session is a stop the node would carry out
     * (ADR-010 §5.1, SUP-1420).
     *
     * `false` for exactly one row: the session this deployment falls back to
     * (`COHORT_SESSION_ID`), which cannot end while everything unbound keeps
     * filing into it — a start-up record, a malformed envelope's refusal, a
     * `0.1.8` caller's exchange. A stop of it is refused with 409
     * `bootstrap-session` whatever a screen offers, and this is the same answer
     * served **before** the control is drawn, for the reason `editableBy` is
     * served with the settings: a console that decided from its own copy of which
     * id that is would draw a button the enforcement point refuses. A stopped
     * session stays `true` — it was stoppable, and it was stopped; `stoppedAt` is
     * what says so.
     */
    stoppable: z.boolean(),
  })
  .strict();

/**
 * The sessions this node holds.
 *
 * Many rows since ADR-010 §5.1: an operator starts sessions from the console and
 * a responder files under the requester's id, so one node holds a receipt store
 * per session and each row is what *this* node knows about one of them — who took
 * part as far as it saw, how its own handshakes went, what crossed its own
 * boundary. A row about a session another organization started is this node's half
 * of it and says nothing about the other halves.
 *
 * Newest first, which is the order the receipts index serves them in.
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

/* ------------------------------------------- console: the applied boundary */

/**
 * The documents of an applied boundary change (ADR-010 §2, SUP-1380).
 *
 * The honesty rule of this file holds here too — the node serves values and the
 * glossary serves sentences — with one addition the published half of these
 * documents makes load-bearing: **nothing here names a person.** A change
 * receipt and the durable record it is filed under carry `sha256(iss + "|" + sub)`
 * and a role, and the display name beside them on the console's own history
 * screen comes from the node's private store and never from a published document
 * (§2.3, §3.3).
 */

/**
 * Who authorized a change, as every published record of it carries them.
 *
 * Read off the verified access token and from nowhere else. There is no
 * `requestedBy`: the actor is the token's subject, and a role a body named would
 * be ignored (§1.4).
 */
export const changeActorSchema = z
  .object({
    /** `sha256(iss + "|" + sub)` — the identity a published record names. */
    subjectHash: sha256Schema,
    role: consoleRoleSchema,
    /** `sha256(access token)`. The token itself stays in the private store. */
    tokenHash: sha256Schema,
    /** `jti`, which is also what a replayed apply is refused by. */
    tokenJti: z.string().min(1).max(200).optional(),
    authTime: z.iso.datetime().optional(),
    /**
     * `acr` and `amr`, when the token carries them.
     *
     * Recorded and **not** presented as evidence of a second factor: on
     * `organization-identity` 0.1.x `acr` is `"1"` after an OTP sign-in too and no
     * `amr` is emitted, because the realm maps no levels of authentication
     * (ADR-010 Q24). A console that read these as "signed in with a second
     * factor" would be reading a claim the provider does not make.
     */
    acr: z.string().min(1).max(200).optional(),
    amr: z.array(z.string().min(1).max(200)).max(16).optional(),
    /** The provider that authenticated them, and the JWKS key that verified it. */
    issuer: z.url(),
    idpKid: z.string().min(1).max(200).optional(),
    /** The provider's approved deployment digest, where the pack pins one (§6). */
    idpEvidenceDigest: evidenceDigestSchema.optional(),
  })
  .strict();

/**
 * The parts of this organization's settings a change names, one at a time
 * (ADR-010 §5.2–5.4).
 *
 * A section rather than a whole document, because the two halves of "what the
 * agent runs as" are authorized by different roles: where the model endpoint is
 * and which digest it is approved at is a trust decision an officer makes, while
 * the sampling numbers it is asked with are an operator's. One body carrying both
 * would be a body whose required role depends on which fields happen to differ
 * from what is in force — and the node would then be deciding authority from a
 * diff rather than from the request.
 *
 * The spelling is the receipt's: `settings.section` carries exactly these values
 * (ADR-010 §5.3 fixes `data.source`), so the dotted family reads the same in the
 * ledger, in the console and here.
 */
export const SETTINGS_SECTIONS = [
  'organization',
  'model.endpoint',
  'model.sampling',
  'data.source',
  'identity.provider',
] as const;
export const settingsSectionSchema = z.enum(SETTINGS_SECTIONS);
export type SettingsSection = z.infer<typeof settingsSectionSchema>;

/**
 * The deployment an imported generation came from (ADR-010 §3.7).
 *
 * On the record of a `set.imported` generation, so the chain says where the state
 * in force came back from rather than leaving a reader to infer it from a
 * generation whose set is signed by a key this node has only ever had as retired.
 *
 * `organization` is this organization — an import is a deployment of it reading
 * its own export — and `generation` is the last generation the archive carried,
 * which is the number the source deployment stopped at and the one an officer
 * lines this node's history up against. The host and the digest are the source's
 * own and are absent on an archive that named none: they identify a deployment and
 * are not what the import is anchored on, which is the officer key (§3.7).
 */
export const importedSourceSchema = z
  .object({
    organization: tokenSchema,
    generation: z.int().min(0),
    hostname: hostnameSchema.optional(),
    evidenceDigest: evidenceDigestSchema.optional(),
  })
  .strict();

/**
 * One generation's durable record — the signed half of a `*.applied` receipt.
 *
 * Signed by the organization signing key and kept in the node's sealed state,
 * which is what makes the chain `verify` step 5a walks checkable years later: a
 * `boundary.applied` span is signed by a receipt key that exists only in the
 * process that wrote it (ADR-006), while this key is persisted. The span itself
 * is kept too, on the state claim and across restarts (SUP-1431), and the span id
 * is named here so a reader can line the two up.
 *
 * `previousHash` is absent on generation 0 and present on every generation
 * after it, which is what makes the chain a chain.
 */
export const appliedRecordSchema = z
  .object({
    version: z.literal('1'),
    organization: tokenSchema,
    /** The span name this record is the durable half of, e.g. `boundary.applied`. */
    name: z.string().min(1).max(64),
    generation: z.int().min(0),
    at: z.iso.datetime(),
    /** The meaning hash of the set this generation put in force. */
    policyHash: sha256Schema,
    previousHash: sha256Schema.optional(),
    /** `policy-set.json`'s own `version` field for this generation. */
    policyVersion: z.string().min(1).max(120),
    /** The key that signed this generation's manifest: the officer's at 0. */
    signerKid: keyIdSchema,
    /** Absent on generation 0, which no console request produced. */
    actor: changeActorSchema.optional(),
    /** `sha256` over the reason the officer gave. The text is not published. */
    reasonHash: sha256Schema.optional(),
    /** The receipt this record was emitted as, in the session that applied it. */
    receiptSpanId: z.string().min(1).max(64).optional(),
    /**
     * Why generation 0 was rebuilt, on a `state.restored` record.
     *
     * `pack.superseded` is the out-of-band officer's emergency path: a pack
     * re-signed with another officer key or another origin set wins, the old
     * chain is archived, and this says so (§3.4). `state.absent` is a first
     * start, a listing version move or a VM boot — the claim was empty and the
     * node rebuilt generation 0 from the pack it was mounted with (§3.6).
     */
    reason: z.enum(['pack.superseded', 'state.absent']).optional(),
    /**
     * Which part of the settings a `settings.applied` generation moved
     * (ADR-010 §5.2-5.4).
     *
     * On the record and not only on the span, because the span is signed by a
     * receipt key that dies with its process: a reader of the chain years later
     * has to be able to tell a generation that moved the sampling numbers from
     * one that moved the identity provider, and the policy hash is unchanged
     * across both.
     *
     * The enum itself, so the one value a reader of the chain reads it as is the
     * one the console and the receipt use. It was a regex while
     * {@link settingsSectionSchema} was declared below this record, which left a
     * cast in `settingsHistory()` and a settings page that could 500 on a value
     * the pattern admitted and the enum did not.
     */
    settingsSection: settingsSectionSchema.optional(),
    /**
     * The signing key this generation retired, on a `key.rotated` record
     * (ADR-010 §5.5).
     *
     * The succession is the record: `signerKid` of the policy set does not move
     * on a rotation — nothing is re-signed — so without this nothing in the chain
     * would say which key was retired when, and `verify` resolving a signer
     * across retired keys would be resolving it against a list with no history.
     */
    previousKid: keyIdSchema.optional(),
    /** The deployment this generation was imported from, on a `set.imported` record. */
    importedFrom: importedSourceSchema.optional(),
  })
  .strict();

/**
 * A durable record with the signing key's signature over its canonical form.
 *
 * `previousSignature` is the second signature a `key.rotated` record carries: the
 * **retiring** key's own JWS over the same canonical record (ADR-010 §5.5). Two
 * signatures and not one because a succession has two things to prove — the new
 * key proves possession, the old key proves that whoever held it authorized being
 * succeeded — and a rotation signed only by the key that appeared is a rotation
 * an attacker who reached the state volume could have written.
 */
export const signedRecordSchema = z
  .object({
    record: appliedRecordSchema,
    signature: z.string().min(1),
    previousSignature: z.string().min(1).optional(),
  })
  .strict();

/**
 * `policies/<org>/provenance.json` — the chain a session bundle carries so it
 * stays self-contained (§3.8).
 *
 * Every record from generation 0 to the one in force, each signed. The keys the
 * signatures are checked against are **not** here: they are in
 * `identity/<org>.json`, the document that deployment publishes about itself and
 * that a peer is recorded observing served there — `identity/observed/` is where
 * the observation itself travels (SUP-1424). A chain that carried its own keys
 * would prove only that it agrees with itself.
 */
export const provenanceSchema = z
  .object({
    version: z.literal('1'),
    organization: tokenSchema,
    records: z.array(signedRecordSchema),
  })
  .strict();

/** One slot of the sentence that moved between two generations. */
export const boundaryDiffEntrySchema = z
  .object({
    /** The slot id, as `boundarySlotSchema` names it. */
    id: z.string().min(1),
    /** Absent where the slot was not in the previous set — a rule that was added. */
    from: z.string().min(1).optional(),
    /** Absent where the slot is not in this set — a rule that was dropped. */
    to: z.string().min(1).optional(),
  })
  .strict();

/**
 * One entry of the change history the console draws (§2.6).
 *
 * The line it renders is "<when> · <who> · <what moved: minimum 10 → 15> ·
 * meaning hash <old12> → <new12>", and every part of it is a value here: the
 * node writes no sentence. `appliedBy` is the display name out of the private
 * store and is the one field a published document does not carry — which is why
 * it is optional and why `actor.subjectHash` is beside it.
 */
export const boundaryChangeSchema = z
  .object({
    generation: z.int().min(0),
    at: z.iso.datetime(),
    policyHash: sha256Schema,
    previousHash: sha256Schema.optional(),
    signerKid: keyIdSchema,
    actor: changeActorSchema.optional(),
    /** The display name, from this node's private store. Never from a receipt. */
    appliedBy: z.string().min(1).max(200).optional(),
    reasonHash: sha256Schema.optional(),
    /** The reason the officer gave, from the private store. */
    reason: z.string().min(1).max(500).optional(),
    receiptSpanId: z.string().min(1).max(64).optional(),
    /** What moved, slot by slot. Empty on generation 0 and on a re-anchor. */
    diff: z.array(boundaryDiffEntrySchema),
  })
  .strict();

/**
 * `POST /internal/console/boundary/apply` — the officer's authorized change.
 *
 * The **whole** slot set, not a delta: `boundaryOf` writes a set and cannot take
 * one slot (§2.2). The summaries travel with it because `@summary` is inside the
 * hashed AST and is the officer's own reading of the rule — the node never
 * authors or rewrites one.
 *
 * `baseGeneration` is the compare-and-swap: the generation the officer's screen
 * was drawn from. A stale screen is a 409 with the generation and the hash in
 * force, never a change applied on top of somebody else's.
 *
 * The generation and not the meaning hash, which is what this carried until
 * SUP-1414. The `classes` slot of the sentence compiles into `entities.json` and
 * not into the policies, so an apply that only narrows the catalogue produces a
 * generation whose meaning hash equals the one before it — and a hash-keyed
 * compare-and-swap let a screen drawn before such an apply pass the guard and
 * revert it. The generation is what the officer's screen shows, and it is the
 * counter the settings and the peers applies already compare against (§3.3).
 */
export const boundaryApplySchema = z
  .object({
    slots: z.array(boundarySlotSchema).min(1).max(32),
    summaries: z.record(tokenSchema, z.string().min(1).max(400)),
    baseGeneration: z.int().min(0),
    reason: z.string().min(1).max(500),
  })
  .strict();

/** What an applied change answers with. */
export const boundaryAppliedSchema = z
  .object({
    generation: z.int().min(1),
    policyHash: sha256Schema,
    previousHash: sha256Schema,
    receiptSpanId: z.string().min(1).max(64),
    /** The agreements this apply closed, because they were admitted under the old hash. */
    closed: z.object({ agreements: z.int().min(0), sessions: z.int().min(0) }).strict(),
  })
  .strict();

/** The same body as an apply, with no reason: nothing is recorded by a preview. */
export const boundaryPreviewSchema = z
  .object({
    slots: z.array(boundarySlotSchema).min(1).max(32),
    summaries: z.record(tokenSchema, z.string().min(1).max(400)),
    baseGeneration: z.int().min(0),
  })
  .strict();

/**
 * What the review screen draws before the officer applies (SUP-1377 decision 3).
 *
 * The same compiler and the same hash `apply` uses, so what is shown is what
 * would be applied. Nothing is signed, nothing is written, and there is no
 * receipt — a preview is a question.
 */
export const boundaryPreviewedSchema = z
  .object({
    version: z.literal('1'),
    /** The compiled Cedar, line by line, as the diff pane renders it. */
    lines: z.array(z.string()),
    /** The meaning hash this set would have. */
    policyHash: sha256Schema,
    /** The generation this was drawn against — the compare-and-swap the request named. */
    baseGeneration: z.int().min(0),
    /** The meaning hash of the set in force at that generation, which the screen labels. */
    basePolicyHash: sha256Schema,
    /** What applying it would close (§4.2), so the confirmation can say so. */
    wouldClose: z.object({ agreements: z.int().min(0), sessions: z.int().min(0) }).strict(),
    /** What moved against the set in force. */
    diff: z.array(boundaryDiffEntrySchema),
  })
  .strict();

/**
 * `GET /internal/console/ledger` and `/.well-known/cohort-agent/ledger/`.
 *
 * The organization-level records, with their signatures. Published
 * unauthenticated because "every change is a receipt" is a claim a peer has to be
 * able to check (§3.8), and publishable because every field is a hash, an opaque
 * subject hash, a role or a timestamp.
 */
export const ledgerSchema = z
  .object({
    version: z.literal('1'),
    organization: tokenSchema,
    observedAt: z.iso.datetime(),
    /** The signing key in force, which is what `identity.json` publishes. */
    signingKid: keyIdSchema,
    /** Signing keys this node has retired; documents they signed still verify. */
    retiredSigningKids: z.array(keyIdSchema),
    /** The generation in force. */
    generation: z.int().min(0),
    records: z.array(signedRecordSchema),
    /**
     * The applied **trust** chain, which is its own chain (ADR-010 §3.3).
     *
     * Beside the boundary's rather than merged into it: the two are checked
     * against different documents — one against a policy set's meaning hash, the
     * other against the canonical form of a trust section — and a reader that
     * walked one list would have to decide per entry which. `verify` step 5a
     * reads `records` and this is not in `provenance.json` for that reason.
     *
     * Absent on a deployment that applies nothing, where there is no chain at all.
     */
    trustRecords: z.array(z.lazy(() => signedTrustRecordSchema)).optional(),
    /** The applied trust generation in force, which moves independently of the boundary's. */
    trustGeneration: z.int().min(0).optional(),
  })
  .strict();

export type ChangeActor = z.infer<typeof changeActorSchema>;
export type AppliedRecord = z.infer<typeof appliedRecordSchema>;
export type SignedRecord = z.infer<typeof signedRecordSchema>;
export type Provenance = z.infer<typeof provenanceSchema>;
export type BoundaryDiffEntry = z.infer<typeof boundaryDiffEntrySchema>;
export type BoundaryChange = z.infer<typeof boundaryChangeSchema>;
export type BoundaryApply = z.infer<typeof boundaryApplySchema>;
export type BoundaryApplied = z.infer<typeof boundaryAppliedSchema>;
export type BoundaryPreview = z.infer<typeof boundaryPreviewSchema>;
export type BoundaryPreviewed = z.infer<typeof boundaryPreviewedSchema>;
export type Ledger = z.infer<typeof ledgerSchema>;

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
    /**
     * The generation of the applied state this set is (ADR-010 §3).
     *
     * 0 is the pack's officer-signed set, which is every deployment before an
     * officer applies anything and every deployment whose pack names no identity
     * provider. Absent on a node with no applied state at all, which is what a
     * `0.1.x` node is.
     */
    generation: z.int().min(0).optional(),
    /** The key that signed the set in force: the officer's at generation 0. */
    signerKid: keyIdSchema.optional(),
    /**
     * Whether the console may edit this boundary at all (ADR-010 Q19).
     *
     * `false` for a set the compiler cannot reproduce — a boundary the officer
     * hand-wrote outside the shapes the sentence has slots for. The screen then
     * shows it read-only with "edit the files and re-sign" rather than offering an
     * edit that would silently rewrite a rule nobody asked it to touch.
     */
    editable: z.boolean().optional(),
    /** The display name of whoever applied the set in force, from the private store. */
    appliedBy: z.string().min(1).max(200).optional(),
    /** The change history, newest first. One entry per generation. */
    history: z.array(boundaryChangeSchema).optional(),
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
    /**
     * What is open with this peer right now — what a revoke would close
     * (ADR-010 appendix).
     *
     * Served beside the peer rather than computed on screen, because the
     * confirmation an officer reads before revoking says "this closes two
     * agreements and stops one run", and the number has to come from the very
     * store the revoke will empty. Zero on a peer this node has never admitted,
     * which is a fact and not an absence.
     */
    open: z.object({ agreements: z.int().min(0), sessions: z.int().min(0) }).strict(),
    /** Whether this peer is in the applied trust or only in the pack this node was mounted with. */
    source: z.enum(['pack', 'applied']),
    /** The display name of whoever applied the generation that approved it, from the private store. */
    approvedBy: z.string().min(1).max(200).optional(),
    approvedAt: z.iso.datetime().optional(),
    /** The `peers.applied` span that approved it, in the published ledger (SUP-1431). */
    receiptSpanId: z.string().min(1).max(64).optional(),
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
    /** The applied trust generation this page was drawn from, which an apply compares against. */
    generation: z.int().min(0),
    /**
     * Whether an officer of this organization can apply a change to it at all.
     *
     * `false` on a deployment whose pack names no identity provider: such a node
     * holds no signing key and no state, so the console records proposals and
     * applies nothing (ADR-010 §7.4). The same flag the boundary page carries,
     * for the same reason — a screen has to know whether to draw a form or a
     * sentence about signing out of band.
     */
    editable: z.boolean(),
    /** Every applied trust generation, newest first. Absent where nothing is applied. */
    history: z.array(z.lazy(() => trustChangeSchema)).optional(),
  })
  .strict();

/* ---------------------------------------------------- console: peers applied (ADR-010 §4.4) */

/**
 * One peer of the trust in force, as the officer approved it.
 *
 * The same five fields `PackPeer` has in `@cohort-agent/peer-attestation`,
 * written here as a schema because an applied generation is a document this node
 * signs and parses on the way in and out — a trust section is no longer only
 * something the pack carried in.
 */
export const packPeerSchema = z
  .object({
    hostname: hostnameSchema,
    organization: tokenSchema,
    displayName: z.string().min(1).max(40),
    /**
     * The role this organization's officer gives the peer (SUP-1428).
     *
     * The `role` attribute of every `Cohort::Agent` the node derives for an
     * approved version of that host, and the word the Session Room names it by.
     * Optional for the reason it is optional in `PackPeer`: a pack signed before
     * it existed carries none, a stored `peers.applied` record written before it
     * existed carries none, and no policy dereferences `principal.role` — so its
     * absence is a label a screen renders as absent rather than a refusal.
     */
    role: tokenSchema.optional(),
    cloud: tokenSchema,
    cloudBuild: tokenSchema,
  })
  .strict();

/**
 * How long the certificate in a pinned-root document may be, in characters.
 *
 * What it has to hold is **one certificate with one quote and that quote's
 * collateral chain**. A Swarm cloud root is not a plain CA certificate: the TEE
 * quote is embedded in it, which is the whole reason `pin-root` exists, and for
 * `TEE_EVIDENCE_TYPE_INTEL_TDX_AZURE` that quote carries Intel's PCK certificate
 * chain with it. The roots of the recording clouds are 15,833 DER bytes — 14,680
 * of them that one extension — and 21,495 characters as PEM. This bound used to
 * be 20,000, a plain-CA number chosen with no such document in front of it, so
 * the one import path ADR-010 §4.4 gives an officer refused every file the tool
 * has ever written (SUP-1442).
 *
 * 64,000 is about three times the largest root any of our network types produces
 * today; SGX DCAP, SEV-SNP with its VCEK/ASK/ARK chain and Nitro attestation
 * documents are all smaller than the TDX-Azure one measured here. The headroom is
 * the point — a bound sized to today's 21,495 would be met again by the next
 * Intel collateral revision.
 *
 * It stays a bound rather than being removed: ADR-010 §3.7 item 4 is explicit
 * that a body parsed inside the enclave is an allocation the caller sizes, and
 * the route's 16 MB JSON limit is not a substitute for a per-field one. It is
 * hygiene and not a check — `RootsImportService#validate` parses the certificate
 * and matches its fingerprint before any other field of the document is read.
 */
export const ROOT_PEM_MAX_CHARS = 64_000;

/**
 * A cloud root a human pinned, as `cohort-agent policy pin-root` writes the file
 * (ADR-010 §4.4, ADR-001 item 4).
 *
 * The same shape `PinnedRoot` has in `@cohort-agent/peer-attestation`, written
 * here because `POST /internal/console/roots/import` takes one as a body and the
 * trust section it lands in is a document this node signs and parses on the way
 * in and out.
 *
 * **The node cannot re-verify the quote and this schema is why the document
 * exists.** The quote verifier is BUSL-1.1 code confined to `apps/verify`, so
 * pinning a root stays a command-line step taken on an operator's machine against
 * a live control plane; what arrives here is that run's verdict, and the node
 * checks the document's shape, that the recorded fingerprint is the fingerprint
 * of the certificate beside it, and that the verdict says `verified` on a
 * `trusted` network. The `root.imported` receipt therefore records
 * `quote.verified_by: cli` rather than claiming this enclave checked anything
 * about the quote.
 */
export const pinnedRootSchema = z
  .object({
    cloud: tokenSchema,
    /** The certificate's subject, as the tool read it off the root. */
    name: z.string().min(1).max(200),
    pem: z.string().min(1).max(ROOT_PEM_MAX_CHARS),
    /** `sha256/<base64url>` over the root certificate DER. */
    fingerprint: sha256Schema,
    quoteVerdict: z
      .object({
        verified: z.boolean(),
        kind: z.string().min(1).max(64),
        networkType: z.string().min(1).max(64),
        mrEnclave: z.string().min(1).max(128).optional(),
        /** Every policy clause `pin-root` evaluated, by name, as the officer signed it off. */
        checks: z.record(z.string().min(1).max(64), z.union([z.boolean(), z.literal('not-evaluated')])).optional(),
        /** `sha256/<base64url>` over the canonical form of the verifier's verdict at pin time. */
        verdictHash: sha256Schema.optional(),
      })
      .strict(),
    pinnedBy: z.string().min(1).max(200),
    pinnedAt: z.iso.datetime(),
  })
  .strict();

/**
 * `POST /internal/console/roots/import` — the pinned-root document, with the
 * generation it was read against and the officer's reason (ADR-010 §4.4).
 *
 * The document travels **verbatim**, as `policy pin-root` wrote the file, which
 * is the appendix's own contract for this route: a console that re-authored it
 * would be a console deciding something about a root, and the one thing this
 * route exists to say is that it decides nothing.
 *
 * `baseGeneration` and `reason` are around it rather than in it, and both are
 * there because this is a generation of the trust chain like any other. The
 * compare-and-swap is what stops two imports racing onto one generation; the
 * reason is what the chain's every other link carries, and a generation whose
 * record could not say why it exists would be the one link an auditor cannot
 * read.
 */
export const rootImportSchema = z
  .object({ root: pinnedRootSchema, baseGeneration: z.int().min(0), reason: z.string().min(1).max(500) })
  .strict();

/**
 * What importing a pinned root answers with.
 *
 * A generation of the trust chain like any other, because that is what it is: the
 * roots live in the same signed section the peers do, so a root arriving is a new
 * section, a new signature and a published receipt — not a side table.
 */
export const rootImportedSchema = z
  .object({
    generation: z.int().min(1),
    trustHash: sha256Schema,
    previousHash: sha256Schema,
    receiptSpanId: z.string().min(1).max(64),
    cloud: tokenSchema,
    fingerprint: sha256Schema,
  })
  .strict();

/** One version approved for one peer on one collecting-cloud API build (ADR-007 item 6). */
export const approvedDigestSchema = z
  .object({
    hostname: hostnameSchema,
    cloudBuild: tokenSchema,
    listingVersion: tokenSchema,
    digest: evidenceDigestSchema,
  })
  .strict();

/**
 * Withdrawing approval: one version of one peer, or every version of it.
 *
 * `digest` absent is "this peer may ask nothing of us until it is approved
 * again", and it is **not** the same as removing the peer from the list. The
 * entry stays, with no approved version against it, so the next handshake reaches
 * the digest stage and is BLOCKED there with the observed digest in its span —
 * "the organization revoked this peer" is an answer about the peer, and a peer
 * that had vanished from the list would be a configuration error instead
 * (`pack.no-approved-digests` is an ERROR at the pre-check, ADR-001 item 5).
 */
export const peerRevokeSchema = z
  .object({ hostname: hostnameSchema, digest: evidenceDigestSchema.optional() })
  .strict();

/**
 * `POST /internal/console/peers/apply` — the officer's authorized change to who
 * may ask, and under which version (ADR-010 §4.4).
 *
 * A delta rather than the whole list, which is the opposite of the boundary's
 * apply and is the right shape here: the trust section is a set of independent
 * approvals, not one sentence a compiler writes, so "approve this version" is a
 * complete description of what the officer did and "the whole list, with this one
 * added" is a description that also re-asserts every other approval they did not
 * look at.
 *
 * `baseGeneration` is the compare-and-swap. At least one of the three changes has
 * to be present: an apply that changes nothing would be a signed generation and a
 * published receipt for nothing having happened.
 *
 * **`add` is meant to travel with an `approve` for the same host.** A peer added
 * with no approved version is not a revoked peer — nobody withdrew anything — so
 * its first handshake meets the verifier's pre-check "the pack approves no digest
 * for this peer", which is an `ERROR` about a misconfigured deployment and not a
 * decision about the peer (ADR-001 item 5). That is the honest answer for a list
 * somebody half-filled, and it is why the console's own flow sends both in one
 * request: one apply, one generation, one receipt, and a peer that is either
 * askable or absent (ADR-010 §4a item 4).
 */
export const peersApplySchema = z
  .object({
    baseGeneration: z.int().min(0),
    add: packPeerSchema.optional(),
    approve: approvedDigestSchema.optional(),
    revoke: peerRevokeSchema.optional(),
    reason: z.string().min(1).max(500),
  })
  .strict()
  .refine(
    (change) => change.add !== undefined || change.approve !== undefined || change.revoke !== undefined,
    'name at least one of add, approve or revoke: an apply that changes nothing is not a change',
  );

/** What an applied peers change answers with. */
export const peersAppliedSchema = z
  .object({
    generation: z.int().min(1),
    trustHash: sha256Schema,
    previousHash: sha256Schema,
    receiptSpanId: z.string().min(1).max(64),
    /** The agreements the revoke closed, and how many runs they were being driven from. */
    closed: z.object({ agreements: z.int().min(0), sessions: z.int().min(0) }).strict(),
  })
  .strict();

/**
 * The root a `root.imported` generation pinned, named rather than repeated
 * (ADR-010 §4.4).
 *
 * The cloud, the subject and the fingerprint and **not** the PEM or the verdict:
 * the whole document is in the trust section this record's `trustHash` covers, so
 * a reader who wants the certificate reads it there. What a record is for is
 * saying what this generation changed, and for a root that is *which* root — the
 * fingerprint being the thing an auditor lines up with the pin-time report.
 */
export const importedRootSchema = z
  .object({ cloud: tokenSchema, name: z.string().min(1).max(200), fingerprint: sha256Schema })
  .strict();

/** What one applied trust generation changed, as the history screen reads it. */
export const trustChangeSchema = z
  .object({
    generation: z.int().min(0),
    at: z.iso.datetime(),
    trustHash: sha256Schema,
    previousHash: sha256Schema.optional(),
    signerKid: keyIdSchema,
    actor: changeActorSchema.optional(),
    /** The display name, from this node's private store. Never from a receipt. */
    appliedBy: z.string().min(1).max(200).optional(),
    reasonHash: sha256Schema.optional(),
    /** The reason the officer gave, from the private store. */
    reason: z.string().min(1).max(500).optional(),
    receiptSpanId: z.string().min(1).max(64).optional(),
    added: packPeerSchema.optional(),
    approved: approvedDigestSchema.optional(),
    revoked: peerRevokeSchema.optional(),
    /** The root this generation pinned, on a `root.imported` generation. */
    pinnedRoot: importedRootSchema.optional(),
  })
  .strict();

/**
 * One applied trust generation's durable record — the signed half of a
 * `peers.applied` receipt (ADR-010 §3.3).
 *
 * The trust chain's own record, and deliberately not an `appliedRecord` with the
 * policy fields left out: the two chains are checked against different documents
 * and a reader that could confuse them would be a reader that accepts a trust
 * generation as a link of the boundary chain `verify` step 5a walks.
 *
 * `trustHash` is `sha256/<base64url>` over the canonical form of the trust
 * section this generation put in force. `previousHash` is absent on generation 0,
 * which is the section the officer signed in the pack, and present on every
 * generation after it — which is what makes the chain a chain.
 */
export const trustRecordSchema = z
  .object({
    version: z.literal('1'),
    organization: tokenSchema,
    /** The span name this record is the durable half of, e.g. `peers.applied`. */
    name: z.string().min(1).max(64),
    generation: z.int().min(0),
    at: z.iso.datetime(),
    trustHash: sha256Schema,
    previousHash: sha256Schema.optional(),
    /** The key that signed the trust section: the officer's at generation 0. */
    signerKid: keyIdSchema,
    /** Absent on generation 0, which no console request produced. */
    actor: changeActorSchema.optional(),
    reasonHash: sha256Schema.optional(),
    receiptSpanId: z.string().min(1).max(64).optional(),
    /** What this generation changed. Absent on generation 0 and on a re-anchor. */
    added: packPeerSchema.optional(),
    approved: approvedDigestSchema.optional(),
    revoked: peerRevokeSchema.optional(),
    /**
     * The root this generation pinned (§4.4).
     *
     * A fourth thing a generation of this chain can change, beside the three a
     * peers apply names — the roots are in the same signed section the peers are,
     * so importing one is a generation of this very chain and a record that could
     * not say so would be a link in it that says nothing changed.
     */
    pinnedRoot: importedRootSchema.optional(),
    /** Why generation 0 was rebuilt, on a re-anchored chain (§3.4). */
    reason: z.enum(['pack.superseded', 'state.absent']).optional(),
    /**
     * The deployment this generation was imported from, on a `set.imported`
     * record (ADR-010 §3.7).
     *
     * Here as well as on the boundary chain's record, because the two chains are
     * read separately: a reader walking `trust-provenance.json` alone has to be
     * able to tell a peers list this node's officer applied from one that came
     * back out of an archive, and the two carry the same hostnames either way.
     */
    importedFrom: importedSourceSchema.optional(),
  })
  .strict();

/** A durable trust record with the signing key's signature over its canonical form. */
export const signedTrustRecordSchema = z.object({ record: trustRecordSchema, signature: z.string().min(1) }).strict();

/**
 * One agreement an applied generation closed, as the document the gate pulls
 * lists it (ADR-010 §4.2, §4.4).
 *
 * The gate drops the sessions named here on its next read; nothing is pushed to
 * it and it gains no route. `exchangeHash` is absent where the closure is about
 * the peer as a whole rather than about one agreement — the gate then drops every
 * session it holds for that hostname.
 */
export const closedAgreementSchema = z
  .object({
    hostname: hostnameSchema,
    /** 64 lower-case hex, as an A2A message and an admitted agreement write it. */
    exchangeHash: evidenceDigestSchema.optional(),
    /**
     * Why it closed — the same three `session.closed` carries.
     *
     * Only `approval.revoked` is ever published **here**, and that is §4.2's
     * decision rather than an omission: a boundary change drops the node's
     * agreements and deliberately leaves the gate's session standing, because a
     * message that then arrives meets the path that already exists for "no
     * agreement matching the message" and the peer re-handshakes. A revoke cannot
     * work that way — a revoked peer must not reach the node at all — so it is
     * the one cause whose closures the gate has to be told about. The other two
     * stay in the enum because this list and `session.closed` are one
     * vocabulary, and a reason invented at a call site is how they stop being one.
     */
    reason: z.enum(['boundary.changed', 'approval.revoked', 'operator.stopped']),
    /** The generation that closed it, so the gate can tell new closures from ones it has seen. */
    sinceGeneration: z.int().min(1),
  })
  .strict();

/**
 * The applied trust section itself, in the shape `TrustStore` loads.
 *
 * Loose for the reason the pack's own trust section is: a pinned root is an
 * opaque document whose fingerprint and quote verdict `TrustStore` re-checks at
 * load, and a second description of it here would be a second answer about what a
 * root is.
 *
 * Named rather than inlined because two documents carry the same section — what
 * the gate pulls ({@link appliedTrustSchema}) and what an export archive carries
 * per trust generation ({@link exportedTrustGenerationSchema}) — and two copies
 * of a loose shape are two shapes the moment one of them gains a field.
 */
export const appliedTrustSectionSchema = z.looseObject({
  version: z.literal('1'),
  organization: tokenSchema,
  roots: z.array(z.looseObject({})),
  peers: z.array(packPeerSchema),
  approvedDigests: z.array(approvedDigestSchema),
  /** Hostnames whose every approval an officer withdrew; the entries stay. */
  revoked: z.array(hostnameSchema).optional(),
});

/**
 * One generation's trust section, named by the hash that identifies it
 * (SUP-1458).
 *
 * The generation **number** identifies nothing across a re-anchoring: a re-signed
 * pack starts a new chain at generation 0, so `applied-trust-g1.json` of the
 * second lifetime and of the first are two different documents under one name —
 * and a session store that outlives a re-anchoring is append-only, so the first
 * write wins and the second is dropped. What identifies a generation is its
 * `trustHash`, which is why these travel inside the chain document that vouches
 * for them rather than as files named after a number.
 */
export const trustSectionOfGenerationSchema = z
  .object({
    generation: z.int().min(0),
    /** The section itself, in the shape `TrustStore` loads. */
    trust: appliedTrustSectionSchema,
    /** `sha256/<base64url>` over the canonical form of `trust`: the generation's identity. */
    trustHash: sha256Schema,
    /** The officer's own signature at generation 0, the signing key's after it. */
    signature: z.string().min(1),
    signerKid: keyIdSchema,
  })
  .strict();

/**
 * One chain this deployment ran under, with every section it put in force
 * (SUP-1458).
 *
 * A re-signed pack is a deliberate reset and wins: the old chain is archived
 * under `superseded/<stamp>/` and a new generation 0 is built from the new pack
 * (ADR-010 §3.4). The chain that ran before it is still what the node ran — the
 * receipts it took are published, and a session store re-opened at every start
 * holds the sections of the earlier lifetime beside the records of the later one.
 * So each chain is published whole, the way a retired receipt key is (SUP-1430):
 * nothing is re-signed, nothing is dropped, and the list grows once per
 * re-signing.
 */
export const trustEpochSchema = z
  .object({
    /**
     * The officer whose key signed this chain's generation 0.
     *
     * Published with the chain because the pack that carried it is gone: a
     * deployment re-signed with a new officer key cannot otherwise name the key
     * that anchored the chain it superseded. Absent on a chain archived before
     * this version, where the reader resolves the officer by `kid` against the
     * officer-signed section the bundle carries.
     */
    officer: z
      .object({ kid: keyIdSchema, jwk: z.record(z.string(), z.unknown()) })
      .strict()
      .optional(),
    records: z.array(signedTrustRecordSchema).min(1),
    /** Every generation's section, generation 0 — the officer's own — first. */
    sections: z.array(trustSectionOfGenerationSchema).min(1),
    /**
     * The start that observed the re-anchoring, not the moment it happened.
     *
     * The same honesty rule as `retiredAt` on a retired key (SUP-1430): a node
     * learns that its pack was re-signed when it next starts, and claiming the
     * instant of the re-signing would be claiming something it did not see.
     */
    supersededAt: z.iso.datetime(),
  })
  .strict();

/**
 * The applied **trust** chain, as the ledger publishes it and as every session
 * bundle carries it (ADR-010 §3.3, §4.4a item 1).
 *
 * The same shape as {@link provenanceSchema} with trust records in it, and a
 * document of its own for the reason the chains are two: a boundary record links
 * to the one before it by `policyHash` and a trust record by the hash of a trust
 * section's canonical form, so a reader walking one file never has to decide per
 * entry which document a link is about.
 *
 * In a session bundle it travels as `trust/<org>.provenance.json`, beside
 * `policies/<org>/provenance.json`, and it is what tells a reader that a
 * generation was in force at all: the applied section of generation N travels in
 * `trust/<org>.applied-trust-gN.json`, and without this file a bundle from which
 * that one is missing reads as a bundle from a deployment that applied nothing
 * (SUP-1452).
 *
 * **Since SUP-1458 it carries the whole history, not only the chain in force.**
 * `sections` is every generation of that chain, reachable by its `trustHash`, and
 * `superseded` is every chain a re-signed pack replaced, oldest first. The three
 * fields are optional because this document is also what an export archive
 * carries and what every recording made before that version holds: a reader that
 * finds only `records` reads it exactly as it always did.
 */
export const trustProvenanceSchema = z
  .object({
    version: z.literal('1'),
    organization: tokenSchema,
    records: z.array(signedTrustRecordSchema),
    /** The officer whose key signed generation 0 of the chain in force (SUP-1458). */
    officer: z
      .object({ kid: keyIdSchema, jwk: z.record(z.string(), z.unknown()) })
      .strict()
      .optional(),
    /** Every generation of the chain in force, generation 0 first (SUP-1458). */
    sections: z.array(trustSectionOfGenerationSchema).optional(),
    /** The chains a re-signed pack superseded, oldest first (SUP-1458). */
    superseded: z.array(trustEpochSchema).optional(),
  })
  .strict();

/**
 * `GET /internal/trust/applied` — what the gate reads instead of the mounted pack
 * (ADR-010 §4.4).
 *
 * The one document that crosses the loopback seam in this direction, and it is
 * **pulled**: the gate binds `0.0.0.0` as the Ingress target, so any route on it
 * is public and a "close these sessions" endpoint there would be a primitive for
 * dropping another peer's sessions. So the node serves and the gate asks, on every
 * hello and every `/a2a` request, cached for a second and revalidated by
 * `generation`.
 */
export const appliedTrustSchema = z
  .object({
    version: z.literal('1'),
    organization: tokenSchema,
    generation: z.int().min(0),
    /** The trust section in force, in the shape `TrustStore` loads. */
    trust: appliedTrustSectionSchema,
    /** `sha256/<base64url>` over the canonical form of `trust`. */
    trustHash: sha256Schema,
    /**
     * Compact JWS over the canonical form of `trust`, by the organization signing
     * key at a generation above 0 and by the officer key at generation 0.
     *
     * The officer's own `trustSignature` at generation 0, verbatim: the pack is
     * the anchor and the node re-signs nothing it did not change.
     */
    signature: z.string().min(1),
    signerKid: keyIdSchema,
    /** Every record from generation 0 to this one, so the reader can walk the chain. */
    records: z.array(signedTrustRecordSchema),
    /** The agreements closed since the previous generation. */
    closed: z.array(closedAgreementSchema),
  })
  .strict();

/* ---------------------------------------------------- console: peer inspection */

/**
 * One of the four checks, and what this inspection concluded about it.
 *
 * The same four the Session Room draws and in the same order
 * (`CHECK_ORDER` in `apps/dashboard/src/lib/room.ts`), because an officer
 * inspecting a host and a reader watching a handshake are looking at one
 * vocabulary. `boundary` is always `pending` here and that is a property of what
 * an inspection is: a Cedar decision happens between two enclaves at a handshake
 * and cannot be taken by fetching anything. A check that never ran is neutral,
 * never red — and never green either.
 */
export const peerCheckSchema = z
  .object({
    id: z.enum(['evidence', 'chain', 'digest', 'boundary']),
    outcome: z.enum(['pass', 'fail', 'pending']),
    /** The stable `AttestationReason` behind a failure. Prose is the copy file's. */
    reason: z.string().min(1).max(64).optional(),
    detail: z.string().min(1).max(500).optional(),
  })
  .strict();

/**
 * `POST /internal/console/peers/inspect` — what a host is running, before
 * anything is approved (ADR-010 §4.4).
 *
 * The four checks over a pinned channel, the digest observed and the identity
 * document served on that same channel, with **nothing applied**. It is how an
 * officer sees a version they have not approved: the ordinary verification stops
 * at the digest stage and never fetches the document, so this one reports the
 * digest verdict and carries on — which is the one difference, and why it is a
 * separate entry point rather than a flag on the handshake's.
 *
 * `cloud` and `cloudBuild` are the applied trust's where it names this peer, and
 * the officer's where it does not: a host that is not yet a peer has no entry to
 * read them from, and they decide which pinned root the evidence is checked
 * against. A cloud this organization pins no root for is `chain: fail` with
 * `pack.no-root-for-cloud` — the honest answer, and the one that says a root has
 * to be imported first.
 */
export const peerInspectSchema = z
  .object({
    hostname: hostnameSchema,
    cloud: tokenSchema.optional(),
    cloudBuild: tokenSchema.optional(),
  })
  .strict();

export const peerInspectionSchema = z
  .object({
    version: z.literal('1'),
    observedAt: z.iso.datetime(),
    hostname: hostnameSchema,
    /**
     * The cloud and build the evidence was checked against: the peer entry's, or
     * the officer's where the trust in force names no entry.
     *
     * Absent where the inspection could establish neither — a host that is not a
     * peer and whose body named no cloud. That is an answer rather than a fault:
     * nothing pins a root for a cloud nobody named, so there was nothing to check
     * the evidence against, and the `chain` check says so.
     */
    cloud: tokenSchema.optional(),
    cloudBuild: tokenSchema.optional(),
    /** Whether this host is a peer of the trust in force at all. */
    approved: z.boolean(),
    /** The digests approved for it right now, which `version` is decided against. */
    approvedDigests: z.array(evidenceDigestSchema),
    checks: z.array(peerCheckSchema),
    /** What the host attested to, where the evidence verified. */
    observedDigest: evidenceDigestSchema.optional(),
    /** `sha256/<base64url>` of the TLS leaf the channel was pinned to. */
    tlsFingerprint: sha256Schema.optional(),
    rootName: z.string().min(1).max(200).optional(),
    rootFingerprint: sha256Schema.optional(),
    /** Whether the evidence signer is bound to measured hardware (ADR-001 item 1). */
    hardwareBound: z.boolean().optional(),
    bundleIssuedAt: z.iso.datetime().optional(),
    /** The identity document, exactly as it was served over the pinned channel. */
    identity: z.looseObject({}).optional(),
    /** The listing version the observed digest is approved as, where one is. */
    listingVersion: tokenSchema.optional(),
    /**
     * The step that stopped the inspection, where the platform's half verified
     * and the application's did not.
     *
     * The four checks are the Session Room's four and none of them is about
     * `identity.json` — it is this application's own document rather than
     * anything the platform vouches for. So an endpoint that verified and a
     * document that did not is reported here, beside three checks that say
     * truthfully what was observed and an `identity` that is absent. A screen
     * that had only the four would have had to colour one of them for a step it
     * is not about.
     */
    refusal: z
      .object({ reason: z.string().min(1).max(64), detail: z.string().min(1).max(500) })
      .strict()
      .optional(),
  })
  .strict();

/* --------------------------------------------------------------- console: sessions */

/**
 * One criterion of a session's question.
 *
 * The same shape the study brief carries, and deliberately the same declaration:
 * the criteria an operator starts a session with are the brief's criteria, edited
 * or not, and `CohortCriteria` is a rewriting of them (`study-brief.ts` parses a
 * brief with this schema). Two declarations of what a criterion is would be two
 * answers to what the closed vocabulary admits.
 */
export const sessionCriterionSchema = z
  .object({
    id: tokenSchema,
    op: z.enum(['eq', 'in', 'gte', 'lte', 'between']),
    value: z.union([
      tokenSchema,
      z.array(tokenSchema).min(1),
      z.object({ low: z.number(), high: z.number() }).strict(),
    ]),
  })
  .strict();

/**
 * The parameters a session is started with (ADR-010 §5.1).
 *
 * **A session is signed state, and this is the state.** The node mints
 * `s-<ulid>`, writes these parameters into `sessions/<id>.json` signed by the
 * organization signing key, records their hash on `session.started`, and runs the
 * opening act with *them* rather than with the brief verbatim — so a reader of the
 * bundle can see what was asked, and a second run of the same study is a second
 * session with parameters of its own.
 *
 * What is **not** here is as deliberate as what is: where a peer is, which digests
 * are approved for it, what may be asked at all, and the dataset the question is
 * about are the officer-signed pack's and the boundary's. Every parameter below is
 * checked against them before anything is minted, and one the signed set makes
 * uncheckable is a 422 naming the field — an attribute class the entity set does
 * not declare, an output kind no permit policy names, a peer the pack does not.
 *
 * `minSampleSize` and `roundingWidth` are the brief's and are not parameters
 * either: they are the floor the boundary tests and the width a result is rounded
 * to, and an operator who could lower either on the way in would be an operator
 * editing the boundary from the session screen.
 *
 * One `outputKind` and not a list, because one exchange proposes one
 * (`exchangeProposalSchema`): a session that asked for two kinds would be two
 * exchanges per peer, which is two sessions.
 */
export const sessionParametersSchema = z
  .object({
    /** Whom to ask, by the name the signed pack knows them under. */
    peerOrganizations: z.array(tokenSchema).min(1),
    /** The classes the question is about; every one of them declared in the signed entity set. */
    attributeClasses: z.array(tokenSchema).min(1),
    outputKind: z.enum(['aggregate', 'range', 'psi-cardinality']),
    criteria: z.array(sessionCriterionSchema).min(1),
  })
  .strict();

/**
 * What a start may be built out of (ADR-010 §5.1, SUP-1420).
 *
 * The four questions `POST /internal/console/sessions` checks, answered by the
 * documents it checks them against: the peers the officer-signed pack approves,
 * the attribute classes the signed entity set declares, the output kinds some
 * permit policy of the set in force names, and the criterion ids the published
 * vocabulary carries. Plus the brief's own parameters, which are what a start
 * that names none runs with and therefore what a form opens on.
 *
 * **Served by the node rather than composed by the console**, for the reason
 * `editableBy` is (§5.2): the node is the enforcement point, and a form built
 * from a catalogue a screen assembled itself would offer a value the node
 * answers 422 to — the person filling it in learning their own organization's
 * rule by being refused by it. Every field here is read off the same object
 * `ConsoleSessionsService.#check` reads, so an option offered is an option that
 * would be admitted.
 *
 * Two facts on it are **not** parameters and are served because the screen says
 * them rather than asks them: `minSampleSize` is the brief's floor, and
 * `passportScope` is the root passport this node may issue for a request of its
 * own. An operator who could move either from a session screen would be editing
 * the boundary from it, so the form states the bound and offers no field.
 */
export const consoleSessionTemplateSchema = z
  .object({
    version: z.literal('1'),
    observedAt: z.iso.datetime(),
    /**
     * The brief's own parameters — what a start that names none runs with.
     *
     * Absent on a deployment that carries no study brief, which is every
     * laboratory: such a node answers a start with `accepted: false` and
     * `no-study-brief`, and a form on it would be a form with nothing to ask.
     */
    parameters: sessionParametersSchema.optional(),
    /** The attribute classes the signed entity set declares (`attributeClassesOf`). */
    attributeClasses: z.array(z.string().min(1)),
    /** The output kinds the set in force permits for anybody, off Cedar's own JSON form. */
    outputKinds: z.array(tokenSchema),
    /** The peers the pack approves, by the token a parameter names them with. */
    peers: z.array(z.object({ organization: tokenSchema, displayName: z.string().min(1) }).strict()),
    /**
     * The criterion ids the published vocabulary carries, each with its closed
     * domain where this build declares one.
     *
     * `values` is empty for a criterion whose domain is open — the vocabulary
     * names the id and nothing constrains what it may be compared against — and a
     * screen draws such a criterion as the brief states it rather than as a list
     * of members it would have made up.
     */
    criteria: z.array(z.object({ id: tokenSchema, values: z.array(z.string().min(1)) }).strict()),
    /** The smallest sample the brief asks for. The floor the boundary tests, not a parameter. */
    minSampleSize: z.int().min(1).optional(),
    /** The root passport this node may issue: `k` is bounded by it (`passportScope`). */
    passportScope: z
      .object({ kMin: z.int().min(0), kMax: z.int().min(0) })
      .strict()
      .optional(),
  })
  .strict();

/**
 * Start a session (ADR-010 §5.1).
 *
 * `parameters` is optional, and its absence means the brief's own: a deployment
 * whose console nobody has edited starts the session the signed brief describes,
 * which is the act the node runs at bootstrap. What it does not mean is "no
 * parameters" — the brief's are written into the signed document and hashed onto
 * the receipt either way, so every session says what it was run with.
 *
 * `requestedBy` is **optional**, and the operator console sends none (SUP-1420).
 * It is kept for the clients that already send it — the verify walkthrough and
 * the node's own suites — and it is not what the receipt records: who started a
 * session is the token's subject, as an opaque hash, and never a name a body
 * carried (§1.4, §2.3). A console that filled it in would be putting the one
 * field §2.3 keeps out of the record into the request that makes it, and a relay
 * that invented a value for it would be inventing an author.
 */
export const sessionStartRequestSchema = z
  .object({
    requestedBy: z.string().min(1).max(200).optional(),
    parameters: sessionParametersSchema.optional(),
  })
  .strict();

/**
 * A session as this node signed it: the state, and the signature over it.
 *
 * Written into the session's own bundle as `sessions/<id>.json`, where a reader
 * who fetched the bundle can check it against the signing key `identity.json`
 * publishes — the same shape, and the same verification routine, as the settings
 * document and the applied policy set beside it (§2.2).
 *
 * A deployment whose pack names no identity provider holds no signing key and so
 * writes no document: it applies nothing, and an unsigned file in that place would
 * be a claim with nothing behind it. The session still runs, still mints an id and
 * still records `session.started` with the parameters' hash, which is what keeps
 * the recording stand valid (§7.4).
 */
export const sessionDocumentSchema = z
  .object({
    version: z.literal('1'),
    /** `s-<ulid>`, minted by this node; also the receipt store this session files in. */
    sessionId: sessionIdSchema,
    organization: tokenSchema,
    startedAt: z.iso.datetime(),
    parameters: sessionParametersSchema,
    /** `sha256/<base64url>` over the canonical form of `parameters`, as `session.started` carries it. */
    parametersHash: sha256Schema,
    /** The meaning hash in force when the session started. */
    policyHash: sha256Schema,
    /** The generation of this organization's applied state at that moment. */
    generation: z.int().min(0),
    /**
     * Who started it, as `sha256(iss + "|" + sub)` and never a name (§2.3).
     *
     * Absent on a node with no identity provider, where there is nobody to
     * authenticate and the console enforces nothing.
     */
    startedBy: sha256Schema.optional(),
    /** The signing key this document is signed with. */
    signerKid: keyIdSchema,
  })
  .strict();

/** A session document with the signing key's signature over its canonical form. */
export const signedSessionSchema = z.object({ session: sessionDocumentSchema, signature: z.string().min(1) }).strict();

/**
 * What starting a session answers with.
 *
 * The act runs off the request, like an inbound `CohortCriteria` does: a handshake
 * with every addressed organization plus a model call per note is minutes of work,
 * and the console reads the result off the receipt stream rather than off this
 * response. `accepted: false` is this deployment having nothing to ask — a node
 * with no study brief is not a node that failed.
 *
 * `sessionId` is the id this start minted and the store its receipts are filed in.
 * On a refusal it is the bootstrap session's, because nothing was minted: a
 * response naming an id no store exists under would be an id a reader cannot
 * fetch.
 */
export const sessionStartSchema = z
  .object({
    accepted: z.boolean(),
    sessionId: z.string().min(1),
    /** The organizations this session asks, by display name. */
    asking: z.array(z.string().min(1)),
    /** The hash of the parameters this session was started with. Absent on a refusal. */
    parametersHash: sha256Schema.optional(),
    /** Why nothing was started. Absent when something was. */
    reason: z.enum(['no-study-brief', 'already-running']).optional(),
  })
  .strict();

/**
 * What stopping a session answers with (ADR-010 §5.1, §4.2).
 *
 * The agreements this node held for the session are gone by the time this answers
 * — not revoked, which is neither an outcome nor a stage: they stop existing, and
 * a message that arrives on one afterwards meets the path that already exists for
 * "no agreement matching the message", where the peer re-handshakes. Each one is a
 * `session.closed` receipt with `reason: operator.stopped`, and the session itself
 * is a `session.stopped`.
 *
 * A re-run is a new session with parameters of its own; nothing here reopens one.
 */
export const sessionStoppedSchema = z
  .object({
    sessionId: z.string().min(1),
    stoppedAt: z.iso.datetime(),
    /**
     * How many agreements this closed, and how many runs it stopped half-way.
     *
     * `gateSessions` and not `sessions`, beside a `sessionId` that means the other
     * thing entirely: an agreement binds a **gate** session on its first message
     * (`AdmittedSession`, 15 minutes), while the id above is the cohort session a
     * reader merges a bundle by. `BoundaryApplied.closed.sessions` counts the same
     * gate sessions under the shorter name and keeps it — nothing named `sessionId`
     * sits beside it there, and renaming a published field is a change of its own
     * (CTO review of SUP-1403).
     */
    closed: z.object({ agreements: z.int().min(0), gateSessions: z.int().min(0) }).strict(),
    /**
     * The `session.stopped` this call wrote.
     *
     * Absent on a second stop of the same session, which closes nothing and writes
     * nothing: the stop that happened is the one with the receipt, and a second
     * span would make the session's rail read as two ends to one session.
     */
    receiptSpanId: z.string().min(1).max(64).optional(),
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
export type SessionCriterion = z.infer<typeof sessionCriterionSchema>;
export type SessionParameters = z.infer<typeof sessionParametersSchema>;
export type ConsoleSessionTemplate = z.infer<typeof consoleSessionTemplateSchema>;
export type SessionDocument = z.infer<typeof sessionDocumentSchema>;
export type SignedSession = z.infer<typeof signedSessionSchema>;
export type ConsolePackPeer = z.infer<typeof packPeerSchema>;
export type ConsoleApprovedDigest = z.infer<typeof approvedDigestSchema>;
export type PeerRevoke = z.infer<typeof peerRevokeSchema>;
export type PeersApply = z.infer<typeof peersApplySchema>;
export type PeersApplied = z.infer<typeof peersAppliedSchema>;
export type ImportedRoot = z.infer<typeof importedRootSchema>;
export type PinnedRootDocument = z.infer<typeof pinnedRootSchema>;
export type RootImport = z.infer<typeof rootImportSchema>;
export type RootImported = z.infer<typeof rootImportedSchema>;
export type TrustChange = z.infer<typeof trustChangeSchema>;
export type TrustRecord = z.infer<typeof trustRecordSchema>;
export type SignedTrustRecord = z.infer<typeof signedTrustRecordSchema>;
export type TrustProvenance = z.infer<typeof trustProvenanceSchema>;
export type TrustSectionOfGeneration = z.infer<typeof trustSectionOfGenerationSchema>;
export type TrustEpoch = z.infer<typeof trustEpochSchema>;
/**
 * What a node hands its two publishers — the ledger and every session bundle —
 * about its applied trust (SUP-1458).
 *
 * Derived from {@link trustProvenanceSchema} rather than declared again, and with
 * the three fields it leaves optional **required** here: they are optional in the
 * document because every recording made before SUP-1458 and every export archive
 * holds one without them, and required here because a node that has them and
 * published only the records is the defect.
 */
export type PublishedTrustChain = Required<Pick<TrustProvenance, 'records' | 'officer' | 'sections' | 'superseded'>>;
export type ClosedAgreement = z.infer<typeof closedAgreementSchema>;
export type AppliedTrust = z.infer<typeof appliedTrustSchema>;
export type PeerCheck = z.infer<typeof peerCheckSchema>;
export type PeerInspect = z.infer<typeof peerInspectSchema>;
export type PeerInspection = z.infer<typeof peerInspectionSchema>;
export type SessionStartRequest = z.infer<typeof sessionStartRequestSchema>;
export type SessionStart = z.infer<typeof sessionStartSchema>;
export type SessionStopped = z.infer<typeof sessionStoppedSchema>;

/* ------------------------------------------------- console: identity and roles */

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
     * attested" in the section of things it could not prove.
     *
     * Where it **is** pinned, the node verifies it against the running provider
     * before it reads a single key from it, on a channel pinned to the leaf that
     * served it, against the cloud root the officer pinned — the `verifyHostname`
     * path a peer and the Router get (SUP-1422). So the digest here is what a
     * replaced Keycloak is refused against, and `idp.evidence_digest` on a
     * receipt is what the node observed rather than a copy of this field.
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
  .strict()
  /**
   * The evidence has to be the **issuer's own host** (ADR-010 §6).
   *
   * A pin on some other hostname is a pin that proves nothing about the
   * deployment the keys come from: the node would attest one host and then read
   * `/.well-known/openid-configuration` and the key set from another, and the
   * console would say a replaced provider is refused while the check was aimed
   * somewhere else. Refused here, at the one place both halves of the document
   * are in view, rather than discovered at the first sign-in.
   */
  .refine((provider) => provider.evidence === undefined || provider.evidence.hostname === hostOf(provider.issuer), {
    path: ['evidence', 'hostname'],
    error: 'must be the host of `issuer`: evidence pinned on another host says nothing about the keys this node reads',
  });

/** The host of a URL, or the string itself when it does not parse as one. */
function hostOf(issuer: string): string {
  try {
    return new URL(issuer).hostname;
  } catch {
    return issuer;
  }
}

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

/* --------------------------------------------------------- console: settings */

/**
 * One officer of this organization, as the organization settings list them.
 *
 * **Informational, and the field names say so.** Authority comes from the role
 * claim of a verified token and from nothing else (ADR-010 §1.4); this list is
 * what the console puts on the organization screen so a reader can tell whose
 * subject hashes appear in the ledger. An entry here grants nothing, and removing
 * one takes nothing away — that is the identity provider's realm, which is the
 * organization's own identity governance and outside this application (§6).
 */
export const organizationOfficerSchema = z
  .object({
    /** `sha256(iss + "|" + sub)`, the identity a published record names. */
    subjectHash: sha256Schema,
    /** What to call them on the organization screen. Never published. */
    displayName: z.string().min(1).max(200).optional(),
  })
  .strict();

/**
 * The scheduled export of §3.7, as a setting.
 *
 * A claim survives a Pod restart on the state volume and does **not** survive a
 * listing version move or a boot of the confidential VM, whose state disk the
 * platform wipes (§3.1). The export is the only durability across those two, so
 * when it happens is a setting and not a constant — and `includePrivate` is
 * beside it because an export that carries the private store carries access
 * tokens, which is a decision an organization makes once and not per download.
 */
export const exportScheduleSchema = z
  .object({
    schedule: z.enum(['off', 'daily', 'weekly']),
    includePrivate: z.boolean(),
  })
  .strict();

/** `settings.section: organization` — officer (ADR-010 §5.4). */
export const organizationSettingsSchema = z
  .object({
    displayName: z.string().min(1).max(40),
    officers: z.array(organizationOfficerSchema).max(32),
    export: exportScheduleSchema,
  })
  .strict();

/**
 * `settings.section: model.endpoint` — officer (ADR-010 §5.2).
 *
 * Where the Confidential Router is, which cloud collects its evidence, and what
 * to ask it for. A trust decision: the endpoint is verified over a pinned channel
 * against the roots the officer pinned and the digests the pack approves
 * (ADR-004 item 6), so moving it to a cloud with no pinned root or a hostname
 * with no approved digest is refused with the field rather than applied into a
 * deployment whose next model call would fail at `pin.root`.
 *
 * The API key is not here and cannot be: it is a credential, it lives in the
 * pack's unsigned `credentials` sibling, and a settings document is signed and
 * kept (SUP-1296).
 */
export const modelEndpointSettingsSchema = z
  .object({
    hostname: hostnameSchema,
    cloud: tokenSchema,
    cloudBuild: tokenSchema,
    /** The OpenAI-compatible base path on that host, e.g. `/v1`. */
    basePath: z.string().regex(/^\/[a-z0-9/_-]*$/, 'must be an absolute path'),
    /** The model to ask for, as the Router names it. */
    name: z.string().min(1).max(200),
  })
  .strict();

/**
 * `settings.section: model.sampling` — operator (ADR-010 §5.2).
 *
 * The four numbers `docs/local-agent.md` makes the determinism claim about, which
 * is why they are archived into the session bundle beside the policy set: "the
 * same criteria lead to the same decision across runs" is a claim about these as
 * much as about the prompts, and a bundle that did not carry them would be a
 * bundle the claim cannot be checked against.
 */
export const modelSamplingSettingsSchema = z
  .object({
    temperature: z.number().min(0).max(2),
    topP: z.number().min(0).max(1),
    seed: z.int(),
    maxOutputTokens: z.int().min(1),
  })
  .strict();

/**
 * `settings.section: data.source` — operator (ADR-010 §5.3).
 *
 * The **dataset**, never the server: `records-mcp` is a container of this Pod and
 * its URL is in the spec. What an operator binds is one of the datasets that
 * server lists, and only one the signed entity set declares as a
 * `Cohort::Dataset` — a dataset whose entity the set lacks cannot be bound, for
 * the same reason a proposal cannot name an attribute class the entity set lacks.
 * Widening the set to declare it is a boundary change, which is an officer's.
 *
 * `null` is a deployment that exchanges over no dataset, which is every
 * organization but the Clinic and the laboratories.
 */
export const dataSourceSettingsSchema = z.object({ datasetId: tokenSchema.nullable() }).strict();

/**
 * Four-eyes approval, as the settings document reports it (ADR-010 Q20).
 *
 * Served and not settable. A second officer per apply is designed as a setting
 * and deliberately not built in stage 2, and the honest shape of that is a field
 * that says `false` rather than a section missing from the document: a console
 * that showed no approvals row at all would leave a reader to conclude that one
 * officer is all this organization ever required, which is a claim nobody made.
 */
export const approvalsSettingsSchema = z
  .object({
    /** Always `false` until Q20 is answered; a change naming it is refused. */
    fourEyes: z.literal(false),
  })
  .strict();

/**
 * `settings/<generation>.json` — the settings in force at a generation, signed by
 * the organization signing key (ADR-010 §3.3).
 *
 * Whole at every generation and never a patch. A document that carried only the
 * section that moved would make "what was this session run under?" a fold over
 * the chain, and the settings archived into a session bundle have to be one
 * document a reader can check one signature over.
 *
 * `identityProvider` is absent on a deployment whose pack names none, which is
 * the whole of ADR-009's product: no token is required, nothing is applied and
 * there is no settings document at all.
 */
export const settingsDocumentSchema = z
  .object({
    version: z.literal('1'),
    organization: tokenSchema,
    /** The generation this document was applied at; 0 is the pack's own values. */
    generation: z.int().min(0),
    organizationSettings: organizationSettingsSchema,
    /** Absent in a deployment with no model dependency; the laboratories have none. */
    model: modelEndpointSettingsSchema.optional(),
    sampling: modelSamplingSettingsSchema.optional(),
    dataSource: dataSourceSettingsSchema,
    identityProvider: identityProviderSchema.optional(),
    approvals: approvalsSettingsSchema,
  })
  .strict();

/** A settings document with the signing key's signature over its canonical form. */
export const signedSettingsSchema = z
  .object({ settings: settingsDocumentSchema, signature: z.string().min(1) })
  .strict();

/**
 * One entry of the settings change history the console draws, newest first.
 *
 * The same split as the boundary's history: the published half comes from the
 * chain and the display name and the reason come from this node's private store,
 * which is served to the console and to nothing else.
 */
export const settingsChangeSchema = z
  .object({
    generation: z.int().min(1),
    section: settingsSectionSchema,
    at: z.iso.datetime(),
    actor: changeActorSchema.optional(),
    appliedBy: z.string().min(1).max(200).optional(),
    reasonHash: sha256Schema.optional(),
    reason: z.string().min(1).max(500).optional(),
    receiptSpanId: z.string().min(1).max(64).optional(),
  })
  .strict();

/**
 * `GET /internal/console/settings` — viewer (ADR-010 appendix).
 *
 * The document in force plus what the console needs to draw it: which role may
 * change each section, and what has been changed. `editableBy` is served rather
 * than written into the UI for the reason the standards table's facts are
 * (§9): the node is the enforcement point, and a screen that decided from its own
 * table which control to show would be a screen that can disagree with the 403.
 *
 * `editable` is `false` on a deployment whose pack names no identity provider.
 * Nothing there is settable by anybody — the console records proposals a human
 * applies out of band — and the screen says so rather than drawing controls that
 * answer 404.
 */
export const consoleSettingsSchema = z
  .object({
    version: z.literal('1'),
    observedAt: z.iso.datetime(),
    generation: z.int().min(0),
    editable: z.boolean(),
    editableBy: z.record(settingsSectionSchema, consoleRoleSchema),
    settings: settingsDocumentSchema,
    history: z.array(settingsChangeSchema),
  })
  .strict();

/**
 * `POST /internal/console/settings/apply` — one section, with the generation the
 * screen was drawn against.
 *
 * A discriminated union, so the body a section carries is parsed by that
 * section's own schema and a value from one section cannot be applied into
 * another. `baseGeneration` is the compare-and-swap: the generation counter is
 * one counter for the whole organization — a boundary apply, a peers apply and a
 * settings apply all move it (§3.3) — so a settings screen drawn before somebody
 * else's boundary change is refused with the generation in force, exactly as a
 * stale boundary screen is refused with the hash in force.
 */
export const settingsApplySchema = z.discriminatedUnion('section', [
  z
    .object({
      section: z.literal('organization'),
      value: organizationSettingsSchema,
      baseGeneration: z.int().min(0),
      reason: z.string().min(1).max(500),
    })
    .strict(),
  z
    .object({
      section: z.literal('model.endpoint'),
      value: modelEndpointSettingsSchema,
      baseGeneration: z.int().min(0),
      reason: z.string().min(1).max(500),
    })
    .strict(),
  z
    .object({
      section: z.literal('model.sampling'),
      value: modelSamplingSettingsSchema,
      baseGeneration: z.int().min(0),
      reason: z.string().min(1).max(500),
    })
    .strict(),
  z
    .object({
      section: z.literal('data.source'),
      value: dataSourceSettingsSchema,
      baseGeneration: z.int().min(0),
      reason: z.string().min(1).max(500),
    })
    .strict(),
  z
    .object({
      section: z.literal('identity.provider'),
      value: identityProviderSchema,
      baseGeneration: z.int().min(0),
      reason: z.string().min(1).max(500),
    })
    .strict(),
]);

/** What an applied settings change answers with. */
export const settingsAppliedSchema = z
  .object({
    generation: z.int().min(1),
    previousGeneration: z.int().min(0),
    section: settingsSectionSchema,
    receiptSpanId: z.string().min(1).max(64),
  })
  .strict();

/**
 * `GET /internal/console/data-sources` — operator (ADR-010 §5.3).
 *
 * What `records.listDatasets` answered over MCP, joined to what the signed entity
 * set declares. `declaredInBoundary` is the join and it is served per row rather
 * than filtered out: an operator who cannot find the dataset they were told to
 * bind is owed "this one exists and your boundary does not declare it, ask your
 * officer" and not an empty list.
 *
 * `attributeClasses` and `synthetic` come from the **signed entity set** where
 * the dataset is declared there, because those are the attributes Cedar decides
 * on; the server's own view of the same dataset is what `noteCount` is. A node
 * with no records server serves no datasets and says so with `available: false`,
 * which is the Pharma and laboratory deployments and not a fault.
 *
 * `noteCount` and `identifierCount` are the two readers a dataset can have, and a
 * row carries at most one of them. MCP serves notes; the PSI party reads a
 * laboratory's pseudonymous identifier set inside the perimeter and MCP never
 * lists it (SUP-1246). A row with neither is declared and held by nobody here —
 * which the node still **lets an operator bind**, because `declaredInBoundary` is
 * the whole of the apply's rule (SUP-1425): the console may not be stricter than
 * the enforcement point, or a binding a deployment shipped with becomes
 * unreachable from every screen.
 */
export const consoleDataSourcesSchema = z
  .object({
    version: z.literal('1'),
    observedAt: z.iso.datetime(),
    /** `false` where this deployment runs no records server to ask. */
    available: z.boolean(),
    /** The dataset bound right now, from the settings in force. */
    bound: tokenSchema.nullable(),
    datasets: z.array(
      z
        .object({
          datasetId: tokenSchema,
          declaredInBoundary: z.boolean(),
          /** The classes the signed `Cohort::Dataset` entity declares, where it is declared. */
          attributeClasses: z.array(z.string().min(1)),
          /** The signed entity's own `synthetic` attribute, else the server's. */
          synthetic: z.boolean(),
          /** Notes the records server holds for it, where it holds this dataset. */
          noteCount: z.int().min(0).optional(),
          /**
           * Pseudonyms this deployment's own identifier set holds, where this
           * dataset **is** that set.
           *
           * Present on one row at most and only on the deployment's own dataset
           * pointer: `node` loads the set at start-up and nothing else in the
           * cohort can be asked how large somebody else's is. The size is public
           * in every candidate PSI protocol (architecture 5.4), and the
           * identifiers themselves never reach a document this console reads.
           *
           * It is the fact that keeps every laboratory's row honest. Its dataset
           * is declared, its records server does not list it, and that is the
           * deployment working as designed rather than "declared, not served".
           */
          identifierCount: z.int().min(0).optional(),
        })
        .strict(),
    ),
  })
  .strict();

/** `POST /internal/console/keys/rotate` — officer (ADR-010 §5.5). */
export const keyRotationRequestSchema = z.object({ reason: z.string().min(1).max(500) }).strict();

/**
 * What a rotation answers with.
 *
 * Both key ids, because the point of the record is the succession: documents the
 * previous key signed keep verifying, `identity.json` lists it under
 * `keys.retiredSigning[]`, and `verify` resolves a signer by `kid` across current
 * and retired keys. Nothing is re-signed.
 */
export const keyRotatedSchema = z
  .object({
    kid: keyIdSchema,
    previousKid: keyIdSchema,
    generation: z.int().min(1),
    receiptSpanId: z.string().min(1).max(64),
  })
  .strict();

export type OrganizationOfficer = z.infer<typeof organizationOfficerSchema>;
export type ExportSchedule = z.infer<typeof exportScheduleSchema>;
export type OrganizationSettings = z.infer<typeof organizationSettingsSchema>;
export type ModelEndpointSettings = z.infer<typeof modelEndpointSettingsSchema>;
export type ModelSamplingSettings = z.infer<typeof modelSamplingSettingsSchema>;
export type DataSourceSettings = z.infer<typeof dataSourceSettingsSchema>;
export type ApprovalsSettings = z.infer<typeof approvalsSettingsSchema>;
export type SettingsDocument = z.infer<typeof settingsDocumentSchema>;
export type SignedSettings = z.infer<typeof signedSettingsSchema>;
export type SettingsChange = z.infer<typeof settingsChangeSchema>;
export type ConsoleSettings = z.infer<typeof consoleSettingsSchema>;
export type SettingsApply = z.infer<typeof settingsApplySchema>;
export type SettingsApplied = z.infer<typeof settingsAppliedSchema>;
export type ConsoleDataSources = z.infer<typeof consoleDataSourcesSchema>;
export type KeyRotationRequest = z.infer<typeof keyRotationRequestSchema>;
export type KeyRotated = z.infer<typeof keyRotatedSchema>;

/* ----------------------------------------------- console: export and import */

/**
 * One signing key as an archive carries it: the **public half only**.
 *
 * A retired key verifies what it signed and signs nothing ever again, so the
 * private half has no use on the far side of an import and would be signing
 * material in a file an officer downloads. ADR-010 §3.7 says "`keys.json` public
 * halves" and then, in a parenthesis, that the keys travel sealed under
 * `stateKey`; the first is what is built and the second is answered differently —
 * see §3.7a.
 *
 * `d` is refused rather than stripped. An archive that carries a private half is
 * an archive somebody built by hand out of a `keys.json`, and quietly accepting
 * it would make "no signing material crosses this surface" a claim with an
 * exception nobody can see.
 */
export const exportedSigningKeySchema = z
  .object({
    kid: keyIdSchema,
    publicJwk: z
      .looseObject({
        kty: z.literal('EC'),
        crv: z.literal('P-256'),
        x: z.string().min(1),
        y: z.string().min(1),
      })
      .refine((jwk) => !('d' in jwk), { message: 'carries a private half, which an archive never does' }),
    /** When it was retired. Absent on the key that was in force at export time. */
    retiredAt: z.iso.datetime().optional(),
  })
  .strict();

/**
 * One boundary generation, as the archive carries it.
 *
 * The same five fields the sealed `applied/<g>.json` slot holds, with the policy
 * set's own bytes base64 where that generation moved the boundary — so the
 * document the officer signed crosses verbatim and keeps verifying on the far
 * side, which is the whole of "documents the adopted keys signed still verify".
 *
 * `signedSettings` is the `settings/<g>.json` of the generations that moved the
 * settings, carried beside the document itself so a reader of the archive can
 * check one signature over it rather than taking the node's word for it.
 */
export const exportedGenerationSchema = z
  .object({
    generation: z.int().min(0),
    signed: signedRecordSchema,
    /** The policy set's files, base64. Absent where the generation moved no boundary. */
    files: z.record(z.string().min(1), z.string()).optional(),
    slots: z.array(boundarySlotSchema),
    summaries: z.record(z.string().min(1), z.string()),
    /** The settings in force at this generation, moved or carried forward. */
    settings: settingsDocumentSchema.optional(),
    /** The signed document of a generation that moved the settings. */
    signedSettings: signedSettingsSchema.optional(),
    /** The officer's own words. Present only in an archive that carries the private store. */
    reason: z.string().min(1).max(500).optional(),
  })
  .strict();

/** One applied **trust** generation, as the archive carries it. */
export const exportedTrustGenerationSchema = z
  .object({
    generation: z.int().min(0),
    trust: appliedTrustSectionSchema,
    trustHash: sha256Schema,
    signature: z.string().min(1),
    signerKid: keyIdSchema,
    signed: signedTrustRecordSchema,
    reason: z.string().min(1).max(500).optional(),
  })
  .strict();

/**
 * The private store, carried only with `?includePrivate=true` (ADR-010 §3.3,
 * §3.7).
 *
 * The access tokens that authorized each change and the display names behind the
 * subject hashes — the two things the node keeps for the organization's own
 * auditor and publishes nowhere. An archive without this section is the one an
 * officer can hand to anybody; an archive with it is a bearer-credential file,
 * which is why asking for it is a separate query parameter and a fresh
 * authentication.
 *
 * The tokens carry the generation they authorized beside them because the pairing
 * is what the store records — one access token authorizes every change an officer
 * makes inside its five minutes, so a token without its generation is a token an
 * import could not file back, and a store keyed on the `jti` alone could not hold
 * the second pairing at all (SUP-1445).
 */
export const exportedPrivateStoreSchema = z
  .object({
    actors: z.record(sha256Schema, z.object({ displayName: z.string().min(1).max(200) }).strict()),
    tokens: z.array(
      z
        .object({
          jti: z.string().min(1).max(200),
          generation: z.int().min(0),
          token: z.string().min(1),
        })
        .strict(),
    ),
    /** The tokens that authorized a **trust** change, which number their generations apart. */
    trustTokens: z.array(
      z
        .object({
          jti: z.string().min(1).max(200),
          generation: z.int().min(0),
          token: z.string().min(1),
        })
        .strict(),
    ),
  })
  .strict();

/**
 * `GET /internal/console/export` — the archive, and what `POST
 * /internal/console/import` takes back (ADR-010 §3.7).
 *
 * **One JSON document and not a zip** (§3.7a). Everything in it is already JSON
 * whose signatures are checked over canonical text, so a container would be a
 * wrapper around documents that are their own evidence; and an import has to
 * parse officer-supplied bytes *inside the enclave*, where `JSON.parse` behind a
 * Zod schema is a surface this repository already reasons about and an archive
 * extractor is not.
 *
 * What it holds is everything the claim does except the key material: the whole
 * boundary chain with each generation's signed set, the whole trust chain, the
 * public halves of every signing key the chain's signatures resolve against, the
 * two published provenance documents, the ledger bundle as served, and — only on
 * request — the private store.
 *
 * `source` is the deployment it came from, for the `set.imported` record. It is
 * **not** what an import is anchored on: the anchor is the officer key of the pack
 * the importing node runs with, which is checked against generation 0's own
 * signature, so an archive whose origin set another officer signed is refused
 * whatever this section claims.
 */
export const consoleExportSchema = z
  .object({
    version: z.literal('1'),
    organization: tokenSchema,
    exportedAt: z.iso.datetime(),
    /** The deployment this archive was taken from. */
    source: z
      .object({
        hostname: hostnameSchema,
        evidenceDigest: evidenceDigestSchema,
        /** The boundary generation in force at export time. */
        generation: z.int().min(0),
        /** The applied trust generation in force, which moves independently. */
        trustGeneration: z.int().min(0),
      })
      .strict(),
    /** The officer key of the pack that deployment ran with, for a reader's own check. */
    officerKid: keyIdSchema,
    keys: z
      .object({
        /** The key in force at export time. Absent on a deployment that holds none. */
        signing: exportedSigningKeySchema.optional(),
        retiredSigning: z.array(exportedSigningKeySchema),
      })
      .strict(),
    /** Generation 0 first, contiguous, as the chain is walked. */
    generations: z.array(exportedGenerationSchema).min(1),
    trust: z.array(exportedTrustGenerationSchema).min(1),
    /** The chain as the ledger and every session bundle publish it. */
    provenance: provenanceSchema,
    trustProvenance: trustProvenanceSchema,
    /** The published ledger bundle — `manifest.json`, `spans/`, `signatures/`, `identity/` — base64. */
    ledger: z.record(z.string().min(1), z.string()),
    /** `true` where {@link consoleExportSchema.shape.private} is present, said rather than inferred. */
    includesPrivate: z.boolean(),
    private: exportedPrivateStoreSchema.optional(),
  })
  .strict()
  .refine((archive) => archive.includesPrivate === (archive.private !== undefined), {
    message: 'includesPrivate does not describe whether the private store is here',
    path: ['includesPrivate'],
  });

/**
 * What an import answers with (ADR-010 §3.7).
 *
 * Both generations, because an import moves both chains and they number
 * independently; the keys it adopted, so an officer can line `identity.json`'s
 * `keys.retiredSigning[]` up with what came back; and the span, so the
 * `set.imported` receipt is findable in the published ledger.
 */
export const setImportedSchema = z
  .object({
    generation: z.int().min(1),
    previousGeneration: z.int().min(0),
    trustGeneration: z.int().min(1),
    previousTrustGeneration: z.int().min(0),
    policyHash: sha256Schema,
    previousHash: sha256Schema,
    source: importedSourceSchema,
    /** The signing keys this node adopted as retired, newest-known first. */
    adoptedKeys: z.array(keyIdSchema),
    receiptSpanId: z.string().min(1).max(64),
  })
  .strict();

export type ImportedSource = z.infer<typeof importedSourceSchema>;
export type ExportedSigningKey = z.infer<typeof exportedSigningKeySchema>;
export type ExportedGeneration = z.infer<typeof exportedGenerationSchema>;
export type ExportedTrustGeneration = z.infer<typeof exportedTrustGenerationSchema>;
export type ExportedPrivateStore = z.infer<typeof exportedPrivateStoreSchema>;
export type ConsoleExport = z.infer<typeof consoleExportSchema>;
export type SetImported = z.infer<typeof setImportedSchema>;
export type AppliedTrustSection = z.infer<typeof appliedTrustSectionSchema>;
