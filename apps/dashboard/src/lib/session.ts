/**
 * The shape of the live node state the dashboard renders.
 *
 * This file is the hand-off contract for SUP-1249: every field here is something a
 * node already knows — a receipt attribute (architecture section 7), a value from
 * the organization pack, or a field of an A2A message. Nothing on this screen is
 * computed for the camera, so if a field cannot be filled from live state, the
 * component renders its absence (see the `*Unavailable` states in the stories)
 * rather than a placeholder.
 *
 * Receipt span each field comes from is named in the comment next to it.
 */

/** The four outcomes of the protocol. ERROR is never rendered as a decision. */
export type Outcome = 'ADMITTED' | 'DECLINED' | 'BLOCKED' | 'ERROR';

export type StepState = 'pending' | 'active' | 'pass' | 'fail' | 'skipped';

export type HandshakeStepId = 'evidence' | 'chain' | 'digest' | 'boundary';

export interface HandshakeStep {
  id: HandshakeStepId;
  state: StepState;
  /** One short line, shown only for `fail`. From `handshake.outcome.reason`. */
  detail?: string;
}

export interface CedarRule {
  /** Cedar `@id` annotation, e.g. `clinic-aggregates`. */
  id: string;
  /** The rule as a human reads it. Authored next to the policy, not generated. */
  text: string;
  effect: 'permit' | 'forbid';
}

export interface NodeSummary {
  /** Display name: `Pharma`, `Clinic`, `Lab A`. Never a vendor or cloud name. */
  name: string;
  /** `pharma` | `clinic` | `lab` — from the organization pack. */
  role: string;
  /** Public hostname, which is also the trust domain. Shown in full, never shortened. */
  hostname: string;
  /** `cohort.node.evidence_digest` (resource attribute on every span). */
  evidenceDigest: string;
  /** `cohort.node.cloud_build`. Part of the digest's key, so it is shown with it. */
  cloudBuild: string;
  /** `peer.signer_binding` on `handshake.peer.evidence`. */
  signerHardwareBound: boolean;
  /** `peer.bundle_issued_at` against `maxBundleAge`. */
  evidenceFresh: boolean;
  /** True once a pinned channel exists to at least one peer. */
  channelEstablished: boolean;
  /** `policy.hash` from `policy.loaded` — the meaning hash. */
  policyHash?: string;
  /** Who signed the policy set. Display name of the officer, from the pack. */
  policyApprovedBy?: string;
  /** The rules shown on the card. Three on the Clinic card, per the storyboard. */
  rules?: CedarRule[];
  /** Dataset id from the pack; every dataset in this application is synthetic. */
  dataset?: { id: string; synthetic: boolean };
}

/**
 * The node's **own** identity and boundary, from its own officer-signed pack.
 *
 * Deliberately narrower than {@link NodeSummary}: the three fields it drops —
 * `signerHardwareBound`, `evidenceFresh`, `channelEstablished` — are claims only
 * some *other* node's verification can make, and a node must never self-report
 * them (`publicNodeStatusSchema`). What is left is what a node answers for
 * itself: who it is, which version it is running, and the boundary its officer
 * signed.
 *
 * It exists because a session has a first moment: before anyone has verified
 * anyone, this node still knows its own name and its own rule, and the Session
 * Room's own perimeter and the console's header are drawn from exactly that
 * (SUP-1312). An organization *card*, which does make those claims, still waits
 * for the verification that backs it.
 */
export type SelfSummary = Pick<
  NodeSummary,
  | 'name'
  | 'role'
  | 'hostname'
  | 'evidenceDigest'
  | 'cloudBuild'
  | 'policyHash'
  | 'policyApprovedBy'
  | 'rules'
  | 'dataset'
>;

export interface CedarDiagnostic {
  /** AuthZEN decision as the engine returned it. */
  decision: false;
  /** The engine's own line, e.g. `no matching permit`. Not our wording. */
  reason: string;
  /** Policy `@id`s from `cedar.diagnostics`. Empty when no policy matched. */
  policyIds: string[];
  /** `cedar.engine_version`. */
  engineVersion: string;
  /** The single counter-proposal, when the responder made one. */
  counterProposal?: { field: string; from: number; to: number; refusedBy: string };
}

export interface DigestDiffLine {
  file: string;
  line: number;
  removed: string;
  added: string;
}

export interface PeerHandshake {
  peer: NodeSummary;
  steps: HandshakeStep[];
  outcome?: Exclude<Outcome, 'ERROR'>;
  /** `handshake.policy.evaluate` diagnostics. Present for DECLINED. */
  diagnostic?: CedarDiagnostic;
  /**
   * Present for BLOCKED: the observed digest and the approved one, and the single
   * changed line when it can be supplied honestly.
   *
   * `diff` is optional on purpose. It is a build fact — a node cannot diff two
   * images — so it comes from the listing metadata or not at all, and the panel
   * renders without it rather than reconstructing one.
   */
  digestMismatch?: {
    observed: string;
    approved: string;
    diff?: DigestDiffLine;
  };
  /** `handshake.outcome.span_id`, so the viewer can find it in the receipts. */
  spanId?: string;
  /**
   * This peer is on screen because the node's own signed pack approves it, and
   * for no other reason: no handshake with it has been attempted (SUP-1352).
   *
   * A session has a first moment, and a node knows before it that these are the
   * organizations it may ask — its pack names them and its signed entity set
   * says which of them are laboratories. So the opening act draws them with the
   * four checks about to run, and everything a verification produces is absent:
   * no outcome, no observed digest, no attestation badge, no channel.
   *
   * Anything counting what the session has actually done reads this flag rather
   * than the length of `peers`: the act the board is in is the clearest case —
   * a pack that named three laboratories would otherwise put every session in
   * the laboratory act before it had asked anybody anything.
   */
  approvedOnly?: true;
}

export interface PerimeterItem {
  /** What stayed inside: `note`, `model-call`, `candidate-table`, `psi-round`. */
  kind: 'note' | 'model-call' | 'candidate-table' | 'psi-round';
  label: string;
  /** Count of items of this kind in the session. */
  count: number;
}

export interface CrossingMessage {
  /**
   * Which way it crossed. A session's first typed message is inbound — Pharma's
   * `CohortCriteria` reaches the Clinic before the local agent runs (architecture
   * 5.1) — so a perimeter that only modelled egress would claim nothing had
   * crossed while a message was sitting inside it.
   *
   * `out`: `egress.message`. `in`: the gate's inbound A2A receipt for the
   * admitted message.
   */
  direction: 'in' | 'out';
  /** A2A schema name, e.g. `CohortResult`. */
  schema: string;
  /** `message.hash` from `egress.message`, or the inbound receipt's message hash. */
  hash: string;
  /**
   * `egress.k` and `egress.width` as admitted. Outbound only: an inbound message
   * is not bound by this node's threshold, it is bound by the sender's.
   */
  k?: number;
  width?: number;
  /** Summary line rendered from the message's own typed fields. */
  summary: string;
}

export interface PerimeterState {
  nodeName: string;
  /** The node this perimeter belongs to. The board matches cards on it. */
  nodeHostname: string;
  inside: PerimeterItem[];
  crossing: CrossingMessage[];
  /**
   * What the local agent concluded, in its own words — the hinge of scene 2
   * ("biomarker X is not in the records, a lab is needed").
   *
   * Source: **node session state**, not a receipt. `agent.model.call` records
   * `prompt.hash` and `completion.hash` and no text, by design, so this line is
   * the node telling the dashboard what it decided. It stays inside the
   * perimeter: it is rendered in the inside frame, it is never an egress field,
   * and `verify` cannot and does not check it.
   */
  agentConclusion?: string;
  /** `agent.model.call` — present once the local agent has called the model. */
  modelCall?: { calls: number; signerHardwareBound: false };
}

export interface PsiState {
  status: 'idle' | 'running' | 'done';
  /** `psi.protocol`, e.g. `ecdh-psi`. Never the library's package name. */
  protocol: string;
  /**
   * `psi.library_version` — the version of the library that ran the protocol. The protocol is the
   * claim; this is the code a reader of the receipts checks the claim against, so the screen
   * carries both rather than conflating them.
   */
  libraryVersion?: string;
  /**
   * `psi.side` — which half of the two-message protocol this node ran.
   *
   * On screen because it is what makes an empty result honest: the server half of ECDH-PSI
   * produces no output at all, so a finished run with no count there is the protocol working and
   * not a run that has not started (SUP-1284).
   */
  side?: 'client' | 'server';
  round: number;
  totalRounds: number;
  /** `psi.input_size_self_bucket` — a bucket, never the exact size. */
  selfSizeBucket?: string;
  peerSizeBucket?: string;
  /** The one number that comes out. */
  matches?: number;
  /** `psi.result_hash`. */
  resultHash?: string;
}

export interface PassportScopeState {
  depth: number;
  maxDepth: number;
  /** Issuer and audience as SPIFFE IDs. */
  issuer: string;
  audience: string;
  jti: string;
  expiresAt: string;
  scope: {
    attributeClasses: string[];
    outputKinds: string[];
    kMin: number;
    kMax: number;
  };
  /** The parent scope, so the narrowing is visible rather than asserted. */
  parentScope?: PassportScopeState['scope'];
}

/**
 * The answer, as it crossed the boundary.
 *
 * Every field is read off the `CohortResult` the egress gateway produced — the bucket of the
 * admitted width or the suppression marker below the admitted `k`. The board does not round, band
 * or derive any of it: the count is bounded once, by the gateway, and a screen that bounded it a
 * second time could disagree with the receipt (`perimeter.cohortResult`, SUP-1284).
 */
export interface CohortResultState {
  cohortSize: { kind: 'range'; low: number; high: number; width: number } | { kind: 'suppressed'; k: number };
  /** The share is the fraction of 1 the message carries, formatted as a percentage on screen. */
  dropoutFactor?: { criterionId: string; share: { low: number; high: number } };
  provenance: { policyHash: string; psiResultHash?: string; receiptSpanIds: string[] };
}

export type VerifyLineKind = 'ok' | 'warn' | 'fail' | 'dim' | 'headline';

/**
 * The colour of a line, said by the CLI rather than inferred here.
 *
 * Only the verdict needs it: a verdict is not a check, so it carries no mark and its three forms —
 * VERIFIED, INCOMPLETE, NOT VERIFIED — differ by tone alone. Every other line gets its colour from
 * its mark, which is the channel a grayscale frame keeps.
 */
export type VerifyLineTone = 'ok' | 'warn' | 'fail';

export interface VerifyLine {
  kind: VerifyLineKind;
  text: string;
  tone?: VerifyLineTone;
}

export interface SessionHeaderState {
  sessionId: string;
  /** Session start, from the bundle manifest. The clock counts from here. */
  startedAt: string;
  /**
   * The node's own clock when it answered (`observedAt` of its session document).
   *
   * The header's UTC time is the node's, not the browser's: everything else on
   * this screen is a value a node produced, and a clock read from the machine the
   * recording happens to be playing on would be the one exception. Absent in
   * stories, where the clock is frozen instead.
   */
  observedAt?: string;
  /** Both pinned digests. Equal by design when both clouds run the same API build. */
  pinned: { name: string; digest: string; cloudBuild: string }[];
  /** Set only while a recording is deliberately sped up, and only then. */
  speedFactor?: number;
}

/** Which act of the storyboard the board is in. Derived from session state, never set by hand. */
export type BoardAct = 'organizations' | 'question' | 'labs' | 'exchange' | 'result' | 'proof';

export interface BoardState {
  header: SessionHeaderState;
  act: BoardAct;
  /** This node, out of its own pack. Present whenever the node has a session. */
  self?: SelfSummary;
  /**
   * The organization that asked **this** node — the peer whose handshake came
   * inbound.
   *
   * It is the one party a node can place without knowing anybody's role: a pack
   * names its peers' hostnames and display names and not what they are, so
   * "who asked" is a protocol fact and "who is a sponsor" is not. `peers` is
   * the other side of the same split — the organizations this node asked.
   */
  requester?: PeerHandshake;
  organizations: NodeSummary[];
  peers: PeerHandshake[];
  perimeter?: PerimeterState;
  psi?: PsiState;
  passport?: PassportScopeState;
  result?: CohortResultState;
  verify?: { status: 'idle' | 'running' | 'done'; lines: VerifyLine[] };
}
