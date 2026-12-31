import { z } from 'zod';

import { agentSpiffeIdSchema, evidenceDigestSchema, hostnameSchema, sha256Schema, tokenSchema } from './common.js';
import { handshakeOutcomeSchema } from './handshake.js';

/**
 * What a node says about its own session, for the demo dashboard (SUP-1249).
 *
 * Two documents, because the boundary applies to the screen as well:
 *
 * - {@link publicNodeStatusSchema} is what a node's gate serves to anybody. It
 *   carries the node's identity, its boundary in Cedar, and **the verdicts this
 *   node reached about its peers** — never anything derived from the records
 *   inside its perimeter.
 * - {@link nodeSessionSchema} is the public status plus the inside of the
 *   perimeter: what the local agent concluded, what stayed in, what crossed. It
 *   is served on localhost only, to the dashboard container of the same Pod.
 *
 * The split is what lets the filmed board show a card per organization without
 * any node self-reporting its own attestation: every attestation claim on screen
 * is some *other* node's verification of the node it describes, and the node's
 * own document carries only what it can answer for itself — the signed pack, its
 * policy set and its receipts.
 *
 * Every field names the receipt span or pack value it comes from. A field with
 * no source is a field the dashboard would be inventing, and `src/lib/session.ts`
 * in `apps/dashboard` says the same thing from the other side.
 */

/**
 * A hash of a payload, in either framing this repository writes.
 *
 * The handshake and policy documents use `sha256/<base64url>` (`sha256Schema`);
 * the egress gateway writes `message.hash` as bare lower-case hex, because that
 * is what `messageHash` produces and what the receipt carries. A view of the
 * receipts has to accept what the receipts say, so this accepts both and nothing
 * normalises one into the other — a hash rewritten for a screen is a hash that no
 * longer matches the span it came from.
 */
export const payloadHashSchema = z
  .string()
  .regex(/^(sha256\/[A-Za-z0-9_-]{43}|[0-9a-f]{64})$/, 'must be sha256/<base64url> or 64 lower-case hex digits');

/** One policy of a signed set, as its `@summary` annotation reads. */
export const cedarRuleViewSchema = z
  .object({
    /** The `@id("…")` annotation — what `cedar.diagnostics` names. */
    id: z.string().min(1),
    /** The `@summary("…")` annotation: the officer's own line, under the meaning hash. */
    text: z.string().min(1),
    effect: z.enum(['permit', 'forbid']),
  })
  .strict();

/** The boundary a node loaded, from `policy.loaded` and the signed set behind it. */
export const nodePolicyViewSchema = z
  .object({
    /** `policy.hash` — the meaning hash. */
    hash: sha256Schema,
    /** `policy.version`. */
    version: z.string().min(1),
    /** `policy.signer_kid` of the privacy officer whose signature verified. */
    signerKid: z.string().min(1),
    /** `approvedBy` of the signed manifest: the officer, as a human reads it. */
    approvedBy: z.string().min(1),
    cedarLangVersion: z.string().min(1),
    rules: z.array(cedarRuleViewSchema).min(1),
  })
  .strict();

/** Who the node is. Every value is from the officer-signed pack or the environment. */
export const nodeIdentityViewSchema = z
  .object({
    organization: tokenSchema,
    /** Display name of the organization, from the pack. Never a vendor or cloud name. */
    displayName: z.string().min(1),
    /** `trust.boundary.role`, which is the Cedar `Agent` attribute. */
    role: tokenSchema,
    /** `cohort.node.evidence_host` — the public hostname, which is also the trust domain. */
    hostname: hostnameSchema,
    /** `cohort.node.evidence_digest`, from the signed pack. */
    evidenceDigest: evidenceDigestSchema,
    /** `cohort.node.cloud_build`. Part of the digest's key, so it travels with it. */
    cloudBuild: tokenSchema,
    /** `cohort.node.spiffe_id`. */
    spiffeId: agentSpiffeIdSchema,
    /** The dataset this organization exchanges over; every dataset here is synthetic. */
    dataset: z
      .object({ id: tokenSchema, synthetic: z.literal(true) })
      .strict()
      .nullable(),
  })
  .strict();

/**
 * What this node observed about one peer, in one direction.
 *
 * `outbound` is this node's own `PeerVerifier` run before it sends anything;
 * `inbound` is its gate's verification of a caller before anything reached the
 * node. Both are verifications *this* side performed, which is why they may be
 * published: they are statements about somebody else, made by the signer of the
 * receipt they come from.
 */
export const peerVerdictViewSchema = z
  .object({
    hostname: hostnameSchema,
    /** From the pack, when the peer is one this organization approved. */
    organization: tokenSchema.optional(),
    direction: z.enum(['outbound', 'inbound']),
    /**
     * The attestation half of the verdict.
     *
     * Absent while this side is still reaching one: a caller that verified and is
     * holding a challenge has no outcome span yet, and publishing an `ERROR` for
     * it would be a claim about a check that has not finished.
     */
    outcome: z.enum(['VERIFIED', 'BLOCKED', 'ERROR']).optional(),
    /** The stage a refusal was reached at; absent when it verified. */
    stage: z.string().min(1).optional(),
    /** The machine-readable reason, with the prose the verifier wrote for a human. */
    reason: z.string().min(1).optional(),
    detail: z.string().min(1).optional(),
    /** `peer.tls_fingerprint` of the channel this verification ran over. */
    tlsFingerprint: sha256Schema.optional(),
    /** `peer.observed_digest` — what the peer attested to. */
    observedDigest: evidenceDigestSchema.optional(),
    /** `peer.expected_digests` — what this organization's officer approved for it. */
    approvedDigests: z.array(evidenceDigestSchema).optional(),
    /** `peer.cloud_build`. */
    cloudBuild: tokenSchema.optional(),
    /** Parsed from `peer.signer_binding`: whether the evidence signer is hardware-bound. */
    signerHardwareBound: z.boolean().optional(),
    /** `peer.bundle_issued_at`, and whether it was inside `maxBundleAge` when checked. */
    bundleIssuedAt: z.iso.datetime().optional(),
    evidenceFresh: z.boolean().optional(),
    /** `peer.identity_hash` — the binding of the peer's keys to its evidence host. */
    identityHash: sha256Schema.optional(),
    /** The peer's own `policy.hash`, as its hello announced it. */
    policyHash: sha256Schema.optional(),
    /** True while a pinned channel to this peer exists. */
    channelEstablished: z.boolean(),
    /** When the verdict was reached. */
    at: z.iso.datetime(),
  })
  .strict();

/**
 * The Cedar half of a handshake, from `handshake.policy.evaluate`.
 *
 * There is no `reason` here: the engine's own line is `reason_user.en`, which
 * travels as the `reason` of the `handshake.outcome` span this evaluation
 * decided. One line, recorded once, rather than two spellings of it.
 */
export const cedarDecisionViewSchema = z
  .object({
    decision: z.enum(['permit', 'deny']),
    /** `cedar.diagnostics` — the determining policy ids; empty when nothing matched. */
    policyIds: z.array(z.string().min(1)),
    engineVersion: z.string().min(1),
    side: z.enum(['requester', 'responder', 'responder-probe']),
    round: z.int().min(0),
  })
  .strict();

/** One peer handshake of this session, as its receipts record it. */
export const handshakeViewSchema = z
  .object({
    peerHostname: hostnameSchema,
    direction: z.enum(['outbound', 'inbound']),
    /** `handshake.outcome.outcome`. ERROR is never rendered as a decision (ADR-001 item 5). */
    outcome: handshakeOutcomeSchema,
    /** `handshake.outcome.stage`. */
    stage: z.string().min(1),
    /** `handshake.outcome.reason`. */
    reason: z.string().min(1),
    /** `exchange.hash` of the request this outcome is about. */
    exchangeHash: sha256Schema,
    /** `handshake.outcome` span id, so a viewer can find it in the bundle. */
    spanId: z.string().min(1).optional(),
    cedar: cedarDecisionViewSchema.optional(),
    /** The single counter-proposal, when the responder made one. */
    counterProposal: z
      .object({ field: z.string().min(1), from: z.int(), to: z.int(), refusedBy: z.string().min(1) })
      .strict()
      .optional(),
    at: z.iso.datetime(),
  })
  .strict();

/**
 * The private set intersection, from what its receipts actually record.
 *
 * `psi.run` is written once, when a run is over (SUP-1246), so it describes a
 * finished run and nothing else; progress through the exchange is the
 * `PsiRound` messages that crossed the boundary, which have receipts of their
 * own. Those two are the whole of what a side can say in public.
 *
 * **The cardinality is not here.** The intersection size is the number the egress
 * gateway rounds and thresholds before it may leave, and `psi.run` deliberately
 * carries only its hash (architecture 5.4, ADR-008). It is session state inside
 * the perimeter — {@link perimeterViewSchema} — and a status page that published
 * it would be the one place in this application where a raw count crossed a
 * boundary without passing the gateway.
 */
export const psiViewSchema = z
  .object({
    /** `done` once the run wrote its receipt; `running` while only its rounds have crossed. */
    status: z.enum(['running', 'done']),
    /** `psi.protocol`, e.g. `ecdh-psi-p256`. Never the library's package name. */
    protocol: z.string().min(1),
    /** `psi.library_version` — which is the library's name, where it belongs. */
    libraryVersion: z.string().min(1).optional(),
    /** `psi.side`: which half of the two-message protocol this node ran. */
    side: z.enum(['client', 'server']).optional(),
    /**
     * Rounds of the protocol this node's receipts account for, and how many it
     * has. `total` comes from the PSI package the node runs, so the number is a
     * property of the attested code rather than of the screen.
     */
    rounds: z.object({ completed: z.int().min(0), total: z.int().min(1) }).strict(),
    /** `psi.input_size_self_bucket` — a bucket, never the exact size. */
    selfSizeBucket: z.string().min(1).optional(),
    /** `psi.result_hash`, in whichever framing the party writes it (SUP-1246). */
    resultHash: payloadHashSchema.optional(),
  })
  .strict();

/** `passport.issue` / `passport.verify` — the scope, and the parent it narrowed from. */
export const passportScopeViewSchema: z.ZodType<PassportScopeView> = z.lazy(() =>
  z
    .object({
      /** `token.depth`. */
      depth: z.int().min(0),
      maxDepth: z.int().min(0),
      issuer: z.string().min(1),
      audience: z.string().min(1),
      /** `token.jti`. */
      jti: z.string().min(1),
      expiresAt: z.iso.datetime(),
      scope: z
        .object({
          attributeClasses: z.array(tokenSchema),
          outputKinds: z.array(tokenSchema),
          kMin: z.int().min(0),
          kMax: z.int().min(0),
        })
        .strict(),
      /** The scope of `token.parent_jti`, so the narrowing is visible rather than asserted. */
      parentScope: z
        .object({
          attributeClasses: z.array(tokenSchema),
          outputKinds: z.array(tokenSchema),
          kMin: z.int().min(0),
          kMax: z.int().min(0),
        })
        .strict()
        .optional(),
    })
    .strict(),
);

/** One typed message that crossed this node's boundary, from `egress.message` or the gate. */
export const crossingViewSchema = z
  .object({
    direction: z.enum(['in', 'out']),
    /** `message.schema`. */
    schema: z.string().min(1),
    /** `message.hash`, as the egress receipt writes it. */
    hash: payloadHashSchema,
    /** `egress.k` and `egress.width` as admitted. Outbound only. */
    k: z.int().min(0).optional(),
    width: z.int().min(0).optional(),
    /** One line rendered by the producer from the message's own typed fields. */
    summary: z.string().min(1),
    at: z.iso.datetime(),
  })
  .strict();

/**
 * What the local agent concluded, as a typed document rather than as its line of prose
 * (SUP-1248).
 *
 * Inside the perimeter, all of it. `matchingCount` is the exact cohort size, which is the one
 * number the egress gateway rounds and thresholds before anything may carry it out, so it belongs
 * here for the same reason {@link perimeterViewSchema}'s `psiMatches` does: the node's own screen
 * may show it and no status page does. The counts beside it are what makes the number readable —
 * a cohort of 47 out of 120 notes read is a different statement from 47 out of 12.
 *
 * It is **session state and not a receipt**: `agent.conclusion` records a band, a decision and
 * hashes, never the count (ADR-006 decision 4). So the node tells its own dashboard what it
 * decided, and `verify` cannot and does not check this document.
 */
export const agentAssessmentViewSchema = z
  .object({
    /** The dataset the agent read, as the pack's pointer names it. */
    datasetId: tokenSchema,
    /** `agent.decision`: what the node concluded, computed from coverage and not written by a model. */
    decision: z.enum(['answerable', 'needs-lab', 'not-answerable']),
    /** Notes in the dataset, as the narrowing tool reported it. */
    notesConsidered: z.int().min(0),
    notesRead: z.int().min(0),
    /** Notes whose extraction the vocabulary refused; they never joined the cohort. */
    notesRefused: z.int().min(0),
    /** True when a tool answer was cut by its limit, which makes the run `not-answerable`. */
    truncated: z.boolean(),
    /** The exact count of notes satisfying every criterion. Bounded on egress, never published. */
    matchingCount: z.int().min(0),
    /** Requested attribute classes no note reports — why a laboratory is needed, when one is. */
    missingAttributeClasses: z.array(tokenSchema),
    /** The class a laboratory must supply; present exactly when the decision is `needs-lab`. */
    labRequest: z.object({ attributeClass: tokenSchema }).strict().optional(),
  })
  .strict();

/**
 * What the sponsor made of a `CohortResult` it received (SUP-1248).
 *
 * Derived from a message that already crossed a boundary and was already bounded by the sender's
 * gateway, so nothing here is a count: `cohortSize` is the bucket as it arrived, and a suppressed
 * answer stays suppressed rather than being given a number for the screen.
 */
export const feasibilityVerdictViewSchema = z
  .object({
    studyId: tokenSchema,
    verdict: z.enum(['feasible', 'suppressed', 'below-target']),
    /** The range as it arrived; absent when the sender suppressed the count. */
    cohortSize: z
      .object({ low: z.int().min(0), high: z.int().min(0), width: z.int().min(1) })
      .strict()
      .optional(),
    /** `k` the sender suppressed below, when it did. */
    suppressedBelow: z.int().min(0).optional(),
    dropout: z.array(z.object({ criterionId: tokenSchema, low: z.number(), high: z.number() }).strict()),
  })
  .strict();

/**
 * The bounded `CohortResult` of this session, as it crossed this node's boundary (SUP-1284).
 *
 * Not a count and not a receipt: it is the message the egress gateway produced — a bucket of the
 * admitted width, or a suppression marker below the admitted `k` — recorded by the side that
 * released it and by the side that received it. Both hold the same bytes, which is why one field
 * serves both and why neither side rounds anything: a second place that bounded a count would be
 * a second place that could get it wrong, and the gateway's receipt would then describe a number
 * it did not produce (ADR-004 rules 4 and 5).
 *
 * Inside the perimeter, because a result is a statement between the two organizations that agreed
 * the exchange. It crossed once, to the requester; a status page carrying it would hand it to
 * everybody else as well. The node's own screen may show it, which is the whole reason it is
 * recorded — the cohort size is the answer the session produces, and before this it had no path
 * onto any board.
 */
export const cohortResultViewSchema = z
  .object({
    /** `out` on the side that released it, `in` on the side that received it. */
    direction: z.enum(['in', 'out']),
    /** The `cohortSize` of the message exactly as it crossed. */
    cohortSize: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('range'), low: z.int().min(0), high: z.int().min(0), width: z.int().min(1) }).strict(),
      z.object({ kind: z.literal('suppressed'), k: z.int().min(1) }).strict(),
    ]),
    /** `dropoutFactor` as it crossed: shares are fractions of 1, bucketed by the gateway. */
    dropoutFactor: z.array(
      z
        .object({
          criterionId: tokenSchema,
          share: z
            .object({
              kind: z.literal('range'),
              low: z.number().min(0).max(1),
              high: z.number().min(0).max(1),
              width: z.number().gt(0).max(1),
            })
            .strict(),
        })
        .strict(),
    ),
    /**
     * `provenance` as it crossed.
     *
     * The hashes are bare hex in the message (`a2a/common.schema.json`), and
     * {@link payloadHashSchema} is what accepts a hash in the framing the thing that wrote it
     * wrote it in — nothing here re-spells one.
     */
    provenance: z
      .object({
        policyHash: payloadHashSchema,
        psiResultHash: payloadHashSchema.optional(),
        receiptSpanIds: z.array(z.string().min(1)).min(1),
      })
      .strict(),
  })
  .strict();

/** What the local agent did inside the perimeter, from this node's own spans. */
export const perimeterViewSchema = z
  .object({
    /**
     * What stayed inside this node's perimeter, by kind.
     *
     * May be **empty**, and that is a state the storyboard depends on rather than a degenerate
     * one: the sponsor reads no notes, calls no model and runs no round of the protocol, so
     * nothing of the data is ever inside its frame — while it still holds the verdict it reached
     * about the result that came back. Requiring an item here made a sponsor that had received a
     * `CohortResult` fail to compose its own session document at all, which the dashboard showed
     * as `Node unreachable` (SUP-1283). The screen renders absence as absence; the document has
     * to be able to say it.
     */
    inside: z.array(
      z
        .object({
          kind: z.enum(['note', 'model-call', 'candidate-table', 'psi-round']),
          label: z.string().min(1),
          count: z.int().min(0),
        })
        .strict(),
    ),
    /**
     * The agent's own conclusion, in its own words.
     *
     * Session state, not a receipt: `agent.model.call` carries `prompt.hash` and
     * `completion.hash` and no text, by design. It stays inside the perimeter —
     * it is in {@link nodeSessionSchema} and deliberately **not** in
     * {@link publicNodeStatusSchema}.
     */
    agentConclusion: z.string().min(1).optional(),
    /** `agent.model.call` — the model endpoint's signer is not hardware-bound, and says so. */
    modelCall: z
      .object({ calls: z.int().min(1), signerHardwareBound: z.literal(false) })
      .strict()
      .optional(),
    /**
     * The cardinality the private set intersection returned.
     *
     * Inside the perimeter for the same reason the conclusion is: `psi.run`
     * records the result's hash and not the number, because a receipt is
     * published and this number is the one the egress gateway rounds and
     * thresholds before anything may carry it out (architecture 5.4). The node's
     * own screen may show it; no status page does.
     */
    psiMatches: z.int().min(0).optional(),
    /**
     * The agent's conclusion as a typed document, and the sponsor's reading of a result it
     * received. Both are session state the node holds (`SessionStateService`, SUP-1248), which is
     * why they are here and not in {@link publicNodeStatusSchema}.
     */
    assessment: agentAssessmentViewSchema.optional(),
    feasibility: feasibilityVerdictViewSchema.optional(),
    /**
     * The cohort result of this session, as it crossed — released by the Clinic, received by the
     * sponsor. Present on both sides of one exchange and on neither before one has crossed.
     */
    cohortResult: cohortResultViewSchema.optional(),
  })
  .strict();

/**
 * One peer this organization's officer approved, as the signed pack and the
 * signed entity set describe it — and no further.
 *
 * It is what a node holds about a peer **before** it has spoken to it, which is
 * what lets a surface draw the peers a session is about to involve without
 * waiting for a handshake (SUP-1352). Everything in it is this organization's own
 * signed statement: the pack's display name, hostname and cloud build, and the
 * role its `entities.json` gives the peer's agent.
 *
 * Nothing a peer may only assert about itself is in it, and nothing observed is
 * either. An evidence digest, a signer binding, evidence freshness and a channel
 * are verifications, and they live on {@link peerVerdictViewSchema}, which is
 * what some node actually checked.
 */
export const approvedPeerSchema = z
  .object({
    organization: tokenSchema,
    displayName: z.string().min(1),
    hostname: hostnameSchema,
    cloudBuild: tokenSchema,
    /**
     * The role the officer's own entity set gives this peer's agent — the same
     * `Cohort::Agent` attribute a policy reads, and the same vocabulary
     * `identity.role` uses (`sponsor`, `clinic`, `laboratory`).
     *
     * Absent when the entity set names no agent of this trust domain: a role is
     * not a value to default, and a surface that needs one renders its absence.
     */
    role: tokenSchema.optional(),
  })
  .strict();

/**
 * The reduced document a gate may publish.
 *
 * Nothing here is derived from a record: the identity and the boundary are the
 * signed pack and the signed policy set, the verdicts are this node's own
 * verifications of other nodes, and the handshakes are the outcomes its receipts
 * already record. The sizes of sets, the contents of notes and the agent's
 * conclusion are not in it.
 */
export const publicNodeStatusSchema = z
  .object({
    version: z.literal('1'),
    /**
     * `cohort.session_id` — the session **in force**, which this whole document is
     * about (ADR-010 §5.1).
     *
     * One node now holds several sessions, and this is one document: a board draws
     * a card per organization, not per session. The one in force is the newest
     * session this node has written a receipt in — the session its operator just
     * started, or the one whose hello most recently arrived — and on a deployment
     * whose console nobody has touched it is the bootstrap session, which is the
     * only store there is. Which sessions there are at all is `sessions` below.
     */
    sessionId: z.string().min(1),
    /** Session start, from the receipt store of the session in force. */
    startedAt: z.iso.datetime(),
    /**
     * Every session this node currently holds a receipt store for, newest first
     * (ADR-010 §5.1).
     *
     * A node outlives a session since an operator can start one from the console
     * and a responder files under the requester's id, so the two fields above are
     * the session in force and this is every one of them. It carries ids and
     * windows and nothing else: which organizations a session reached and what it
     * produced are on the fields above for this node's own, and a peer reads the
     * rest of a session out of the published bundle.
     *
     * Optional, so a `0.1.8` reader of this document is unaffected and a node that
     * holds only its bootstrap session may leave it off.
     */
    sessions: z
      .array(
        z
          .object({
            id: z.string().min(1),
            startedAt: z.iso.datetime(),
            /** When an operator stopped it; absent while it is open. */
            stoppedAt: z.iso.datetime().optional(),
          })
          .strict(),
      )
      .optional(),
    /** The node's clock when it answered, so the board's UTC time comes from a node. */
    observedAt: z.iso.datetime(),
    identity: nodeIdentityViewSchema,
    /** Absent until a signed policy set is loaded; a node serves nothing before that. */
    policy: nodePolicyViewSchema.optional(),
    /** The peers this organization's officer approved, from the pack. */
    approvedPeers: z.array(approvedPeerSchema).min(0),
    peerVerdicts: z.array(peerVerdictViewSchema),
    handshakes: z.array(handshakeViewSchema),
    /** Outbound and inbound typed messages, by schema and hash. No payload. */
    crossings: z.array(crossingViewSchema),
    psi: psiViewSchema.optional(),
    passport: passportScopeViewSchema.optional(),
  })
  .strict();

/**
 * The whole session state of one node, served on localhost to its own dashboard.
 *
 * The public document plus the inside of the perimeter. A dashboard composes one
 * of these with the public status of the other organizations; it never reads
 * another organization's perimeter, because nothing publishes one.
 */
export const nodeSessionSchema = publicNodeStatusSchema
  .extend({
    perimeter: perimeterViewSchema.optional(),
  })
  .strict();

export interface PassportScopeViewScope {
  attributeClasses: string[];
  outputKinds: string[];
  kMin: number;
  kMax: number;
}

export interface PassportScopeView {
  depth: number;
  maxDepth: number;
  issuer: string;
  audience: string;
  jti: string;
  expiresAt: string;
  scope: PassportScopeViewScope;
  parentScope?: PassportScopeViewScope;
}

export type AgentAssessmentView = z.infer<typeof agentAssessmentViewSchema>;
export type CohortResultView = z.infer<typeof cohortResultViewSchema>;
export type FeasibilityVerdictView = z.infer<typeof feasibilityVerdictViewSchema>;
export type PayloadHash = z.infer<typeof payloadHashSchema>;
export type CedarRuleView = z.infer<typeof cedarRuleViewSchema>;
export type NodePolicyView = z.infer<typeof nodePolicyViewSchema>;
export type NodeIdentityView = z.infer<typeof nodeIdentityViewSchema>;
export type PeerVerdictView = z.infer<typeof peerVerdictViewSchema>;
export type CedarDecisionView = z.infer<typeof cedarDecisionViewSchema>;
export type HandshakeView = z.infer<typeof handshakeViewSchema>;
export type PsiView = z.infer<typeof psiViewSchema>;
export type CrossingView = z.infer<typeof crossingViewSchema>;
export type PerimeterNodeView = z.infer<typeof perimeterViewSchema>;
export type ApprovedPeer = z.infer<typeof approvedPeerSchema>;
export type PublicNodeStatus = z.infer<typeof publicNodeStatusSchema>;
export type NodeSessionState = z.infer<typeof nodeSessionSchema>;
