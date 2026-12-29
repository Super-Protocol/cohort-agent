import { z } from 'zod';

import { hostnameSchema, sha256Schema, tokenSchema } from './common.js';
import { handshakeOutcomeSchema } from './handshake.js';

/**
 * What the product surface of SUP-1309 reads from a node, beyond the session
 * document in `session.ts`.
 *
 * One rule governs every document here, decided by the CTO on 2026-12-29:
 *
 * > **The node serves receipts; the glossary serves sentences.**
 *
 * So nothing below carries a sentence, a state name of the screen's or a
 * formatted number. A span name travels verbatim, a time travels as ISO 8601, a
 * duration travels in milliseconds, and an attribute travels as the label and
 * value the receipt itself carries. The frontend renders English out of
 * `apps/dashboard/src/copy/product.ts`, which is the one file the Videographer
 * also works from (SUP-1310) — and no English goes into the measured node image,
 * where a copy edit would change the image digest and re-pin the listing
 * (SUP-1292).
 *
 * The two exceptions are both deliberate, and both are somebody else's prose
 * rather than a sentence composed for a screen: `@summary` annotations of the
 * signed policy set, which the privacy officer wrote and signed, and the lines
 * of a `verify` transcript, which are the CLI's own output rendered verbatim in
 * the camera form (SUP-1287).
 *
 * `apps/node` serves these (SUP-1313) and `apps/dashboard/docs/node-contract.md`
 * lists the routes.
 */

/**
 * One receipt this node wrote, as the rail and the receipts view read it.
 *
 * A pure projection of the receipt store: one entry per receipt, ordered by
 * receipt end time then span id, with no entry for anything that has not
 * happened. `name` is a span name verbatim (`packages/receipts/src/attributes.ts`
 * and the peer verifier's own list) and is **not** constrained to that list here:
 * a node that starts writing a new span must be able to tell the truth without a
 * frontend release, and the frontend renders a name it has no sentence for raw.
 */
export const sessionReceiptViewSchema = z
  .object({
    /** The span id in the bundle, e.g. `handshake.outcome.span_id`. */
    spanId: z.string().min(1),
    /** The span name, verbatim. Never a name composed for the screen. */
    name: z.string().min(1),
    /** Receipt end time, ISO 8601 UTC. The order key, with `spanId` after it. */
    at: z.iso.datetime(),
    /**
     * How long the step took, from the span's own start and end times.
     *
     * Absent for a span with no meaningful duration, and the screen renders the
     * absence as an em dash rather than a zero — a receipt that was written as
     * one point in time did not take no time.
     */
    durationMs: z.number().min(0).optional(),
    /** `peer.hostname`'s display name from the pack, where the span names a peer. */
    peer: z.string().min(1).optional(),
    /** `outcome`, on `handshake.outcome`. */
    outcome: handshakeOutcomeSchema.optional(),
    /** `message.schema`, on `egress.message`. */
    schema: z.string().min(1).optional(),
    /** Which way an `egress.message` went, from this node's point of view. */
    direction: z.enum(['in', 'out']).optional(),
    /**
     * The receipt's own attributes, label and value as it carries them.
     *
     * The one place in the product where a raw attribute is the content rather
     * than a detail is the receipts view's third column, and this is what fills
     * it. Values are strings because that is what a reader checks them as; the
     * screen decides how to render each label, and the node does not.
     */
    attributes: z.array(z.object({ label: z.string().min(1), value: z.string() }).strict()).optional(),
  })
  .strict();

/** Every receipt of one session, in the order the node wrote them. */
export const sessionReceiptsSchema = z
  .object({
    version: z.literal('1'),
    /** `cohort.session_id` — the session these receipts belong to. */
    sessionId: z.string().min(1),
    receipts: z.array(sessionReceiptViewSchema),
  })
  .strict();

/**
 * One value in the boundary sentence the Organization Console renders.
 *
 * Every slot is a value out of the signed Cedar set, and `source` is the `@id`
 * of the rule it lives in, so a reader can line the sentence up with the text
 * beside it. The sentence is not a summary of the policy: it is the policy, read
 * out of it value by value.
 */
export const boundarySlotViewSchema = z
  .object({
    id: tokenSchema,
    value: z.string().min(1),
    effect: z.enum(['permit', 'forbid']),
    /** Cedar `@id` of the rule this value came out of. */
    source: z.string().min(1),
  })
  .strict();

/**
 * The boundary, twice over: as a sentence anybody can read and as the signed
 * Cedar the two engines evaluate, character for character.
 *
 * There is no write path here and the console does not draw one. A change to a
 * boundary is a newly signed policy set that the organization's privacy officer
 * produces and the node loads; a console that could edit the sentence would be
 * claiming an authority the signature is there to deny.
 */
export const consoleBoundarySchema = z
  .object({
    version: z.literal('1'),
    slots: z.array(boundarySlotViewSchema),
    /** The policy set as the engine sees it. The signature covers this text. */
    cedarSource: z.string().min(1),
    /** `policy.hash` of the set these slots were read out of. */
    policyHash: sha256Schema,
  })
  .strict();

/**
 * One row of the sessions list — the page a person lands on (CEO, 2026-12-29).
 *
 * A session with three laboratories has three handshake outcomes and one
 * result, so there is no single "the outcome": `end` is what the session itself
 * produced and `outcomes` counts the decisions that got it there. Both come from
 * the session bundle's manifest, and the times are ISO 8601 because a duration a
 * person reads is this frontend's rendering of them.
 */
export const sessionSummaryViewSchema = z
  .object({
    id: z.string().min(1),
    /** Display names of the organizations that took part, in pack order. */
    participants: z.array(z.string().min(1)),
    /** What the session produced: a band, a suppression, or nothing at all. */
    end: z.enum(['range', 'suppressed', 'none']),
    outcomes: z.object({ admitted: z.int().min(0), declined: z.int().min(0), blocked: z.int().min(0) }).strict(),
    /** The verdict of the last `verify` over this session, when one has run. */
    verdict: z.enum(['VERIFIED', 'INCOMPLETE', 'NOT VERIFIED']).optional(),
    startedAt: z.iso.datetime(),
    /** Absent while the session is still open; there is no duration to render yet. */
    endedAt: z.iso.datetime().optional(),
  })
  .strict();

export const consoleSessionsSchema = z
  .object({
    version: z.literal('1'),
    sessions: z.array(sessionSummaryViewSchema),
  })
  .strict();

/** One of the steps `verify` runs, by the CLI's own step id. */
export const verifyCheckViewSchema = z
  .object({
    /** The CLI's step id, so the screen and the transcript line up. */
    id: tokenSchema,
    /** `unproven` is a claim that could not be checked either way, not a failure. */
    state: z.enum(['pass', 'fail', 'unproven', 'pending']),
  })
  .strict();

/**
 * One line of `verify`'s transcript, as the CLI printed it.
 *
 * The CLI's own words, verbatim: the camera form of SUP-1287 is a rendering
 * decision the CLI already made, and a screen that re-wrote the lines would be
 * showing a transcript that is not the transcript.
 */
export const verifyLineViewSchema = z
  .object({
    kind: z.enum(['ok', 'warn', 'fail', 'dim', 'headline']),
    text: z.string(),
    /** Only a verdict carries one: it is not a check, so it has no mark. */
    tone: z.enum(['ok', 'warn', 'fail']).optional(),
  })
  .strict();

/**
 * The last `verify` run over this session, as the Receipts view reads it.
 *
 * Absent entirely (404) until one has run: a proof surface that drew a verdict
 * nobody produced would be the one screen in this application that asserted
 * something no receipt backs.
 */
export const verifyRunSchema = z
  .object({
    version: z.literal('1'),
    sessionId: z.string().min(1),
    verdict: z.enum(['VERIFIED', 'INCOMPLETE', 'NOT VERIFIED']),
    /** When the run finished, ISO 8601 UTC. */
    ranAt: z.iso.datetime(),
    /**
     * The anchor the bundle was checked against, and when it was pinned.
     *
     * `digest` is spelled the way `verify --trust` spells it, because it is that
     * run's own identification of what it trusted; nothing re-frames it for the
     * screen, which would make it a value the transcript beside it disagrees with.
     */
    anchor: z.object({ digest: z.string().min(1), pinnedAt: z.iso.datetime().optional() }).strict(),
    /** What the bundle holds, for the line under the title. */
    counts: z.object({ receipts: z.int().min(0), nodes: z.int().min(0) }).strict(),
    /**
     * The bundle the run was given, as the command named it.
     *
     * It is in the transcript's prompt, so it is the run's own string rather
     * than a path this screen composes: a prompt showing a directory the command
     * did not read would be a transcript of something else.
     */
    bundlePath: z.string().min(1),
    checks: z.array(verifyCheckViewSchema),
    /** The transcript, in the camera form the CLI prints (SUP-1287). */
    transcript: z.array(verifyLineViewSchema),
    /** The hosts whose receipts are in the bundle, for the anchor line. */
    nodes: z.array(hostnameSchema).optional(),
  })
  .strict();

export type SessionReceiptView = z.infer<typeof sessionReceiptViewSchema>;
export type SessionReceipts = z.infer<typeof sessionReceiptsSchema>;
export type BoundarySlotView = z.infer<typeof boundarySlotViewSchema>;
export type ConsoleBoundary = z.infer<typeof consoleBoundarySchema>;
export type SessionSummaryView = z.infer<typeof sessionSummaryViewSchema>;
export type ConsoleSessions = z.infer<typeof consoleSessionsSchema>;
export type VerifyCheckView = z.infer<typeof verifyCheckViewSchema>;
export type VerifyLineView = z.infer<typeof verifyLineViewSchema>;
export type VerifyRun = z.infer<typeof verifyRunSchema>;
