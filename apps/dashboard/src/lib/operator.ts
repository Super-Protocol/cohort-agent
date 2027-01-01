/**
 * The state the operator console is drawn from (SUP-1389, design of record
 * ADR-010).
 *
 * Types, plus the four pure functions that decide something no component may
 * decide for itself. Every value here is served by the node — the applied
 * boundary, the generations it has signed, the evidence it fetched from a host,
 * the dataset it is bound to — or comes out of the person's own token. Nothing in
 * this file is computed in the browser that the node would have had to sign, and
 * nothing in it is a second copy of a fact the node holds.
 *
 * ## The one thing this file is the authority on
 *
 * **What a role may do.** ADR-010 §1.2 is explicit that the node is the only
 * enforcement point and that the console's role-aware rendering is "a convenience
 * derived from `GET /internal/console/whoami`, never a control". That is exactly
 * why it lives in one table here: a convenience that drifts from the enforcement
 * point draws a button the node will answer 403 to, which is the same dead
 * control SUP-1344 removed, re-introduced with a role on it.
 */

import type { SettingsSection, WhoAmI } from '@cohort-agent/schemas';

import { operator } from '@/copy/operator';
import { fill } from '@/lib/product/compose';
import { CHECK_ORDER, type CheckState } from '@/lib/room';

export type Role = 'officer' | 'operator' | 'viewer';

/**
 * The three roles as a ladder, which is what ADR-010 §1.4's table says: an
 * operator may everything a viewer may, an officer everything an operator may.
 *
 * A ladder rather than three independent sets, because the table is written that
 * way and because the node's 403 names **the role a path needs** — one value per
 * capability, which only makes sense if the roles are ordered.
 */
const RANK: Record<Role, number> = { viewer: 0, operator: 1, officer: 2 };

/**
 * The role each write needs, straight off ADR-010 §1.4 and the appendix's table.
 *
 * Read is missing from this table on purpose: every role reads every screen, so
 * there is no capability for it and no screen has to ask.
 *
 * **The five settings sections are not in it, and that is the point** (SUP-1405).
 * `GET /internal/console/settings` serves `editableBy` — the enforcement point's
 * own answer to "who may change this section" — so a settings control is drawn
 * from the document and never from a copy here that can disagree with the 403.
 * {@link mayChange} is what the three settings screens ask. What is left in this
 * table is the writes the node does **not** describe in a served document: the
 * two applies whose role is on the route, the sessions it starts, the key
 * rotation, the two exports and the import.
 */
export const REQUIRED = {
  /** `POST /internal/console/boundary/apply`. */
  'boundary.apply': 'officer',
  /** `POST /internal/console/peers/inspect` and `…/peers/apply`. */
  'peers.apply': 'officer',
  /** `POST /internal/console/sessions` and `…/<id>/stop`. */
  'sessions.run': 'operator',
  /**
   * `POST /internal/console/keys/rotate`.
   *
   * Here and not in {@link EditableBy}, because a rotation is **not a section of
   * the settings document**: nothing about it is settable, the route carries its
   * own `@RequiresRole('officer', { fresh: true })`, and `editableBy` therefore
   * has no row for it to be drawn from.
   */
  'keys.rotate': 'officer',
  /**
   * `GET /internal/console/export` — the published archive.
   *
   * An officer and not an operator, which is the node's own split and not a
   * tightening invented here: the archive is every document this deployment holds
   * in one file, and a surface a viewer or an operator could pull the whole
   * sealed chain through is a wider surface than reading the pages it was taken
   * from (`console.controller.ts`, `@RequiresRole('officer')` with no `fresh`).
   *
   * Until SUP-1429 this table named three exports — the signed set, the receipts
   * alone at `operator`, and the state archive — against a node that serves one
   * route. Two of the three were a design for endpoints that never landed, and
   * the `operator` row would have drawn an operator a control the node answers
   * 403 to.
   */
  'export.archive': 'officer',
  /** `GET /internal/console/export?includePrivate=true` — the same archive, with the private store. */
  'export.private': 'officer',
  /** `POST /internal/console/import`. */
  'import.set': 'officer',
} as const satisfies Record<string, Role>;

export type Capability = keyof typeof REQUIRED;

/** The role a capability needs — the value the node's own 403 names. */
export function requiredRole(capability: Capability): Role {
  return REQUIRED[capability];
}

export function may(role: Role, capability: Capability): boolean {
  return RANK[role] >= RANK[REQUIRED[capability]];
}

/** Who is signed in, and on whose authority. */
export interface Identity {
  /**
   * The display name out of the session, never out of a receipt.
   *
   * ADR-010 §2.6: a receipt carries `actor.subject_hash` and no name, so the name
   * on screen comes from the dashboard's own session and the node's private
   * store. A screen that read it off a published receipt would be reading a field
   * that is deliberately not there.
   */
  name: string;
  role: Role;
  /** The identity provider's display name, as the signed pack names it. */
  provider: string;
  /** `actor.subject_hash` — what the receipt of this person's change carries. */
  subjectHash: string;
  /**
   * How long ago this person actually authenticated, in minutes.
   *
   * `auth_time`, not `iat`: ADR-010 §6 requires it inside ten minutes for an
   * officer write, and a silently refreshed token moves `iat` without anybody
   * having proved anything again.
   */
  authenticatedMinutesAgo: number;
  /** Minutes until the access token expires. Negative once it has. */
  expiresInMinutes: number;
}

/**
 * `whoami` as the console's own `Identity`.
 *
 * The two derived numbers are derived here and not served: minutes are what the
 * header and the step-up note read, and a node that served a countdown would be
 * serving a value that is stale the instant it is written (SUP-1313's rule — the
 * node serves receipts, the glossary serves sentences).
 */
export function identityOf(who: WhoAmI, now: number = Date.now()): Identity {
  return {
    name: who.displayName ?? who.subjectHash.slice('sha256/'.length, 'sha256/'.length + 12),
    role: who.role,
    provider: who.provider,
    subjectHash: who.subjectHash,
    authenticatedMinutesAgo:
      who.authTime === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(0, Math.floor((now - Date.parse(who.authTime)) / 60_000)),
    expiresInMinutes: Math.floor((Date.parse(who.expiresAt) - now) / 60_000),
  };
}

/** How much of a session is left, as the header and the banner read it. */
export type SessionState = 'active' | 'expiring' | 'expired';

/** Under five minutes left is a session a person should be warned about. */
const EXPIRING_WITHIN_MINUTES = 5;

export function sessionStateOf(identity: Identity): SessionState {
  if (identity.expiresInMinutes <= 0) return 'expired';
  return identity.expiresInMinutes <= EXPIRING_WITHIN_MINUTES ? 'expiring' : 'active';
}

/** ADR-010 §6: an officer write needs an authentication no older than this. */
const STEP_UP_AFTER_MINUTES = 10;

/**
 * The capabilities the node re-checks `auth_time` on, named rather than inferred.
 *
 * It used to be inferred — *every* officer capability was treated as one the node
 * wants a fresh authentication for — and that held while every officer capability
 * was a write. The published archive broke it: `GET /internal/console/export` is
 * an officer's and carries **no** `fresh`, because an export authorizes nothing
 * and a step-up in front of reading would be a step-up in front of reading
 * (ADR-010 §3.7a). Asking for one would have sent an officer back through the
 * provider to download a file the node would have served them.
 *
 * So the set is the route decorators, listed: `@RequiresRole('officer', { fresh:
 * true })` on the two applies, the rotation and the import, and
 * `StateArchiveService`'s own check on the private half of the export,
 * which a route decorator cannot carry because it hangs off a query parameter.
 */
const FRESH = new Set<Capability>(['boundary.apply', 'peers.apply', 'keys.rotate', 'export.private', 'import.set']);

/**
 * Whether this person has to authenticate again before the node will sign.
 *
 * Only for a write the node wants it for ({@link FRESH}), and only on
 * `auth_time`: the node re-checks it on the apply, so a console that did not ask
 * first would let an officer compose a whole change and meet the refusal at the
 * one moment it costs the most. A role that cannot do the thing at all is not
 * "stepping up" — it is the wrong person, and `may` is what says so.
 */
export function stepUpNeeded(identity: Identity, capability: Capability): boolean {
  if (!FRESH.has(capability)) return false;
  if (!may(identity.role, capability)) return false;
  return identity.authenticatedMinutesAgo > STEP_UP_AFTER_MINUTES;
}

/** Whether the node re-checks `auth_time` on this capability at all. */
export function needsFreshAuthentication(capability: Capability): boolean {
  return FRESH.has(capability);
}

/**
 * Which role may change each section, as the node serves it (ADR-010 appendix).
 *
 * `editableBy` off `GET /internal/console/settings`, kept as the partial record
 * it is: a section the node does not name is a section nothing on this surface
 * may change, which is a different claim from "an officer may" and draws a
 * different screen. The three settings screens read it and never a table of
 * their own, so a control is drawn exactly where the enforcement point would
 * admit the write — the whole reason the node serves it rather than publishing a
 * contract for the UI to copy (SUP-1382, SUP-1405).
 */
export type EditableBy = Partial<Record<SettingsSection, Role>>;

/** Whether this person may change this section, by the node's own answer. */
export function mayChange(role: Role, section: SettingsSection, editableBy: EditableBy): boolean {
  const required = editableBy[section];
  if (required === undefined) return false;
  return RANK[role] >= RANK[required];
}

/**
 * The role this section needs, or `undefined` where the node named none.
 *
 * `undefined` is what a sentence about whose control it is has to be written
 * from: a screen that said *"an officer changes this"* about a section the node
 * did not describe would be naming a role no 403 will ever mention.
 */
export function roleForSection(section: SettingsSection, editableBy: EditableBy): Role | undefined {
  return editableBy[section];
}

/**
 * Whether the node will want a fresh authentication before it signs this section.
 *
 * The same ten minutes {@link stepUpNeeded} is about and the same reason — the
 * node re-checks `auth_time` on the apply and refuses an officer section with
 * `reason: 'stale-auth'` (`SettingsApplyService.#authorize`) — read off the
 * served role rather than a capability, because which sections are an officer's
 * is the document's answer and not this file's.
 */
export function stepUpForSection(identity: Identity, section: SettingsSection, editableBy: EditableBy): boolean {
  if (editableBy[section] !== 'officer') return false;
  if (!mayChange(identity.role, section, editableBy)) return false;
  return identity.authenticatedMinutesAgo > STEP_UP_AFTER_MINUTES;
}

/** One slot of the sentence while it is being edited. */
export interface DraftSlot {
  id: string;
  value: string;
  effect: 'permit' | 'forbid';
  /** The Cedar rule the value comes out of, as the node named it. */
  source: string;
  /** The values this slot may take. A slot with none and no number is not editable. */
  choices?: readonly string[];
  /** The value is a list of `choices`; choosing one adds or drops it. */
  list?: boolean;
  /**
   * A whole number, typed rather than chosen.
   *
   * The floor is the one slot of the sentence no document bounds: the compiler
   * takes any whole number of at least one, and what is too low is a judgement the
   * officer makes (`boundary-compile.ts`). A list of five round numbers here would
   * be this screen inventing a constraint the signed set does not have — so it is
   * a field, and the refusal, where there is one, is the node's.
   */
  number?: boolean;
  /** This slot differs from the applied set. */
  changed?: boolean;
  /** What the applied set has in this slot, when this one differs from it. */
  previous?: string;
}

/** A line of the compiled set, as the preview marks it. */
export interface CedarLine {
  text: string;
  state?: 'added' | 'removed';
}

/**
 * What the node compiled out of a draft, validated, with the hash it would have.
 *
 * `validation` is cedar-wasm's answer, not ours: ADR-010 §2.2 has the node
 * compile, validate against the schema and compute the meaning hash in that
 * order, so a draft that does not validate has no hash and the screen must not
 * draw one. `hashNext` is therefore optional and absent exactly when
 * `validation` failed.
 */
/**
 * What a change would close, counted by the node.
 *
 * Applying a boundary is not "a sentence changes": every agreement made under
 * the set running now is closed and every run under one stops (ADR-010 §4.2).
 * The node counts both — `wouldClose` on the preview, `open` on an approved peer
 * (ADR-010 appendix, #88) — so the screen can say the number before the officer
 * acts rather than the shape of the consequence afterwards.
 */
export interface Closes {
  agreements: number;
  sessions: number;
}

/**
 * The consequence of applying or revoking, as one sentence with the counts in it.
 *
 * In `lib` with a test rather than inline in a component, because the sentence
 * has three forms — none, one, many — in two places, and a count that reads as
 * `0 open agreements` is a reader doing arithmetic on a confirmation screen.
 */
export function closesLine(
  closes: Closes | undefined,
  template: string,
  none: string,
  values: Record<string, string> = {},
): string {
  if (closes === undefined || (closes.agreements === 0 && closes.sessions === 0)) return fill(none, values);
  return fill(template, {
    ...values,
    agreements: countOf(closes.agreements, operator.counts.agreements),
    sessions: countOf(closes.sessions, operator.counts.sessions),
  });
}

/** `2 open agreements`, `1 open agreement`, `no open agreement`. */
export function countOf(count: number, forms: { none: string; one: string; many: string }): string {
  if (count === 0) return forms.none;
  if (count === 1) return forms.one;
  return forms.many.replace('{n}', String(count));
}

export interface BoundaryPreview {
  lines: readonly CedarLine[];
  /** The hash this node is running now. */
  hashNow: string;
  /** The hash the compiled set would have. The node's, never computed here. */
  hashNext?: string;
  /** What the validator said. `ok` is the only state that can be applied. */
  validation: 'ok' | 'failed';
  /** The validator's own message, rendered verbatim where it failed. */
  validationMessage?: string;
  /**
   * The field a 422 names, as the node named it (ADR-010 appendix).
   *
   * A refusal on this surface is a person's typo far more often than it is a
   * fault, and "which part of the sentence" is the whole difference between a
   * message somebody can act on and a parser error on a screen.
   */
  validationField?: string;
  /** What applying this set would close, counted by the node (ADR-010 appendix). */
  wouldClose?: Closes;
}

/**
 * One generation of the boundary, as the change history renders it.
 *
 * Every field is an attribute of the generation's own `boundary.applied` record
 * (ADR-010 §2.3) except `who`, which comes from the private store (§3.3): the
 * published receipt carries `actor.subject_hash` and no name, and this screen is
 * the one place allowed to resolve the two.
 */
export interface BoundaryGeneration {
  /** `change.generation`. Monotonic, append-only. */
  generation: number;
  /** `policy.hash`. */
  hash: string;
  /** `policy.previous_hash`. Absent on generation 0, which the pack anchored. */
  previousHash?: string;
  /** The display name behind `actor.subject_hash`, or the hash where there is none. */
  who: string;
  /**
   * `actor.role` — which role authorized it.
   *
   * Absent on a generation no console request produced: generation 0 carries no
   * actor at all, and a row that named a role there would be naming one the
   * record does not have.
   */
  role?: Role;
  /** `idp.issuer`, as the signed pack's display name for it. */
  issuer?: string;
  when: string;
  /** What moved, in the sentence's own words: `smallest group 10 → 25`. */
  moved: string;
  /** The `boundary.applied` span id. `This change is receipt <span id>`. */
  receiptSpanId?: string;
  /** Generation 0: signed by the officer key out of band, not by the node. */
  anchored?: boolean;
  current?: boolean;
}

/**
 * What a host said about itself when the console asked it
 * (`POST /internal/console/peers/inspect`).
 *
 * Every field is the node's answer and none is computed here. The node opens a
 * pinned channel to the hostname, fetches that host's Deployment Evidence and the
 * `identity.json` it serves over the same channel, and reports the four checks'
 * verdicts with the stable reason behind any failure. Nothing is applied by
 * asking, which is why inspecting has no generation and no receipt of its own.
 *
 * ## The checks come from the node, not from these fields
 *
 * SUP-1389 drew this card from three booleans and derived the strip from them.
 * It cannot stay that way now that the screen is mounted: the node runs a real
 * verification and reports *which* check stopped it and why
 * (`peerCheckSchema`), and a console that recomputed the strip from two
 * booleans would colour a different check than the node refused at — the role
 * table's mistake (SUP-1405), in the one place a person decides whom to trust.
 * So {@link checksOfEvidence} reads `checks` and the reasons travel beside them.
 */
export interface PeerEvidence {
  hostname: string;
  /**
   * The cloud and build the evidence was checked against: the peer entry's, or
   * the officer's where the trust in force names no entry.
   *
   * Absent where the inspection could establish neither — a host that is not a
   * peer and whose request named no cloud. Nothing pins a root for a cloud nobody
   * named, so there was nothing to check the evidence against, and the `chain`
   * check says so.
   */
  cloud?: string;
  cloudBuild?: string;
  /** Whether this host is a peer of the trust in force at all. */
  approved: boolean;
  /** The digests approved for it right now, which the third check is decided against. */
  approvedDigests: readonly string[];
  /** The four checks in protocol order, as the node's own verdicts. */
  checks: readonly CheckState[];
  /** The node's sentence behind each failed check, by check id. */
  details: Partial<Record<'evidence' | 'chain' | 'digest' | 'boundary', string>>;
  /** What the host attested to, where its evidence verified. */
  observedDigest?: string;
  /** The listing version the observed digest is approved as, where one is. */
  listingVersion?: string;
  /** `sha256/<base64url>` of the TLS leaf the channel was pinned to. */
  tlsFingerprint?: string;
  /**
   * What the inspection established about the root this host's evidence chains
   * to — **three** answers and not two.
   *
   * `pinned` is a root the node named, which it does only for evidence that
   * verified. `missing` is the node saying so: `pack.no-root-for-cloud`,
   * `evidence.untrusted-root` or a host whose cloud nothing could be established
   * for. `unknown` is everything else — a bundle that was stale, a host that did
   * not answer — where the verification stopped before the root was reached.
   *
   * A boolean collapsed the last two, and the screen then told an officer to
   * import a root for a cloud whose root is already pinned, because the evidence
   * happened to be a day old (CTO review of SUP-1419). Absence is drawn as
   * absence: an unknown root is no row at all.
   */
  root: 'pinned' | 'missing' | 'unknown';
  /**
   * Which root, when there is one.
   *
   * The pinned fact without the root it names is a label with nothing under it,
   * and "which root" is exactly what an auditor asks: it was pinned out of band,
   * with the collateral cached at pin time, by somebody who is answerable for it.
   */
  rootName?: string;
  rootFingerprint?: string;
  /** Whether the evidence signer is bound to measured hardware (ADR-001 item 1). */
  hardwareBound?: boolean;
  bundleIssuedAt?: string;
  /**
   * The keys the host published in `identity.json`, in the order the screen reads
   * them out.
   *
   * The document itself rather than anything the platform vouches for, which is
   * why the step that reads it is not one of the four: a host whose evidence
   * verified and whose document did not is three truthful checks, an absent
   * document, and {@link PeerEvidence.refusal} beside them.
   */
  keys: readonly { use: 'identity' | 'receipt' | 'signing' | 'retired'; kid: string }[];
  /** The stable SPIFFE id that document publishes, which Cedar names as the principal. */
  spiffeId?: string;
  /** The step that stopped the inspection after the platform's half verified. */
  refusal?: { reason: string; detail: string };
}

/**
 * The four checks, as the **node** answered them.
 *
 * A pass-through with one job: pad the node's list into the strip's four slots in
 * `CHECK_ORDER`. `digest` is this organization's own decision and `boundary`
 * happens between two enclaves at a handshake, so the node reports both as
 * `pending` on an inspection — and the rule this screen keeps is the design's: a
 * check that never ran is neutral, never red, and never green either.
 */
export function checksOfEvidence(evidence: PeerEvidence): CheckState[] {
  return CHECK_ORDER.map((_, index) => evidence.checks[index] ?? 'pending');
}

/**
 * A peer of the trust in force, with what this organization has approved for it.
 *
 * One row per **peer** and not per approved digest: a peer is the thing an
 * officer adds, revokes and re-approves, and two builds approved for one host
 * across a cloud move are two versions of one relationship rather than two
 * relationships. `versions` is therefore a list, and a peer whose every version
 * an officer withdrew is a row with an empty one — still a peer, with nothing
 * approved against it, which is exactly the state the next handshake is BLOCKED
 * at the digest stage for (ADR-010 §4.2).
 */
export interface ApprovedPeer {
  name: string;
  /** The organization name the signed trust knows it under, which `apply` names. */
  organization: string;
  hostname: string;
  cloud: string;
  /** The API build of the cloud that collects this peer's evidence. */
  cloudBuild: string;
  /** Every version approved for it right now. Empty on a peer an officer revoked. */
  versions: readonly string[];
  /** Whether it came in on the pack or on a generation this console applied. */
  source: 'pack' | 'applied';
  /** The display name behind the `peers.applied` record's `actor.subject_hash`. */
  approvedBy?: string;
  approvedWhen?: string;
  /** The `peers.applied` span id this approval was written by. */
  receiptSpanId?: string;
  /** What is open with this peer right now — what a revoke would close. */
  open?: Closes;
  /** What this node last observed it running, where it has observed anything. */
  observedDigest?: string;
}

/**
 * One generation of the trust chain, as the change history reads it.
 *
 * The same shape the boundary's history uses and for the same reason: *when ·
 * who · what moved · hash old → new*, where the column worth having is **what
 * moved**. {@link ApprovedPeer} is what is in force; this is how it got there,
 * and a console that can change who may ask has to show every change it made
 * from the same records an auditor would read.
 */
export interface TrustGeneration {
  generation: number;
  hash: string;
  previousHash?: string;
  /** The display name behind `actor.subject_hash`, or nothing where there is none. */
  who?: string;
  role?: Role;
  when: string;
  /** What changed, in the screen's own words: `approved 3f2a… for lab-c`. */
  moved: string;
  /** The officer's own reason, from this node's private store. */
  reason?: string;
  receiptSpanId?: string;
  /** Generation 0: the section the officer signed in the pack, not this node. */
  anchored?: boolean;
  current?: boolean;
}

/**
 * The parameters a session is started with (`POST /internal/console/sessions`).
 *
 * Every option is one the applied boundary permits and the passport scope
 * bounds: ADR-010 §5.1 has the node mint the id and sign the parameters, so a
 * form that offered a value outside them would be a form whose submit is a 422.
 *
 * It is the node's own `GET …/sessions/template` projected onto the fields
 * (`lib/session-draft.ts`) and never a catalogue this surface keeps: a second
 * list of what may be asked is a list that can disagree with the enforcement
 * point, which is the fault `editableBy` exists to prevent on the settings
 * screens (SUP-1420).
 */
export interface SessionTemplate {
  /** `context.outputKind`. */
  outputKind: string;
  outputKinds: readonly string[];
  classes: readonly { id: string; selected: boolean; declared: boolean }[];
  /**
   * `context.minSampleSize` — the brief's floor, **stated and not asked**.
   *
   * Not a parameter: `sessionParametersSchema` carries no field for it, because
   * an operator who could lower a floor on the way in would be editing the
   * boundary from the session screen. The form says what it is, beside the
   * passport bound that holds it, and offers no control — the same rule the agent
   * settings follow for a credential the node serves nothing for.
   *
   * Absent where the node serves none: the floor is the brief's, and a document
   * with no brief in it is no form at all (`templateOf`, SUP-1454).
   */
  minimum?: number;
  /** The passport scope this session would act under: k is bounded by it. */
  kMin?: number;
  kMax?: number;
  peers: readonly { name: string; organization: string; selected: boolean; approved: boolean }[];
  /** The question itself: which criteria, and which members of each. */
  criteria: readonly SessionCriterion[];
}

/**
 * One criterion of the question, as the form asks it.
 *
 * `op` and `literal` are the brief's and are not edited: how a criterion is
 * compared is a property of the study, and a console that turned `between 35 and
 * 44` into a list of members would be rewriting the question rather than choosing
 * among its parts. What an operator chooses is **which criteria this session is
 * about** and, where the published vocabulary closes the domain, which members of
 * each — which is exactly the pair the node checks (`CRITERION_VOCABULARY`,
 * `domainOf`).
 */
export interface SessionCriterion {
  id: string;
  /** The comparison the brief states. `eq` for one member, `in` for several. */
  op: 'eq' | 'in' | 'gte' | 'lte' | 'between';
  /** Whether this session asks this criterion at all. */
  selected: boolean;
  /** Whether the published vocabulary names this id. A criterion it does not is a 422. */
  named: boolean;
  /** The closed domain, with what this draft asks for. Empty where the build declares none. */
  values: readonly { value: string; selected: boolean }[];
  /**
   * The brief's own value, kept whole.
   *
   * What a criterion with no members to choose among is sent with — a range, a
   * bound, a token the vocabulary does not close a domain for. Kept as the value
   * rather than re-parsed from what the screen printed, because a rendered range
   * is a string and a body that had to be read back out of one is a body with a
   * parser on each end of it.
   */
  value: string | readonly string[] | { low: number; high: number };
  /** How that value reads on screen, where the form offers no members for it. */
  literal?: string;
}

/**
 * One dataset, as `GET /internal/console/data-sources` serves it.
 *
 * Every field is the node's: the id and the note count are the records server's
 * answer over MCP, and `declaredInBoundary`, `attributeClasses` and `synthetic`
 * are the join onto the signed entity set. The join is a field and not a filter —
 * an operator who cannot find the dataset they were told to bind is owed *this
 * one exists and your boundary does not declare it* rather than an empty list.
 */
export interface Dataset {
  datasetId: string;
  /** Whether the signed entity set declares a `Cohort::Dataset` for it. */
  declaredInBoundary: boolean;
  attributeClasses: readonly string[];
  synthetic: boolean;
  /** What the records server holds, where it holds this dataset at all. */
  noteCount?: number;
  /**
   * Pseudonyms this deployment's own identifier set holds, where this dataset
   * **is** that set — a laboratory's, read by the PSI party and never served over
   * MCP (SUP-1246).
   *
   * Present instead of {@link Dataset.noteCount} and never beside it: the two are
   * the two readers a dataset can have, and which one a row has is the whole of
   * what the screen says about it. A row with neither is declared and held by
   * nobody in this deployment — still bindable, because that is the node's rule.
   */
  identifierCount?: number;
  bound?: boolean;
}

/**
 * Where the Confidential Router is, and which proof it is held to — an officer's
 * half of the agent settings (`settings.section: model.endpoint`).
 *
 * `cloud` and `hostname` are the two fields the node's 422 names: an endpoint on
 * a cloud this organization pins no root for, or a hostname with no approved
 * digest on that cloud build, is refused at apply time with the field rather than
 * discovered as a model outage at the next `agent.model.call`.
 */
export interface EndpointSettings {
  hostname: string;
  cloud: string;
  cloudBuild: string;
  /** The OpenAI-compatible base path on that host, e.g. `/v1`. */
  basePath: string;
  /** The model to ask for, as the Router names it. */
  model: string;
}

/**
 * The four numbers a completion is sampled with — an operator's half
 * (`settings.section: model.sampling`).
 *
 * **Strings**, because they are what is in the fields: a draft on the way to
 * `0.7` is `0.` for a keystroke, and a screen holding a number would have nothing
 * to put on screen in between. What converts them back is
 * `lib/settings-draft.ts`; what *refuses* one out of range is the node, which is
 * the only place a bound for them is written down.
 */
export interface SamplingSettings {
  temperature: string;
  topP: string;
  seed: string;
  maxOutputTokens: string;
}

/**
 * The agent's own settings: two sections with two owners, each absent where this
 * deployment has none.
 *
 * A laboratory's pack declares no model dependency, so both halves are
 * `undefined` there and the screen says so rather than drawing empty fields — the
 * node answers a change to either with 422 `model` / `sampling` for exactly that
 * reason.
 *
 * The API key is in neither half and cannot be: it is a credential, it lives in
 * the pack's unsigned `credentials` sibling, and the node serves no field for it
 * at any role (SUP-1296). The screen says that in words rather than drawing a
 * badge nothing answers.
 */
export interface AgentSettings {
  endpoint?: EndpointSettings;
  sampling?: SamplingSettings;
}

/**
 * The organization itself, as the signed settings and the published chain carry
 * it.
 *
 * Three documents and no fourth: `GET /internal/console/settings` for the name,
 * the officers, the export schedule, the provider and the approvals row, and
 * `GET /internal/console/ledger` for the signing key in force and the ones it
 * succeeded. Nothing here is composed in the browser that the node would have had
 * to sign.
 */
export interface OrganizationState {
  displayName: string;
  /**
   * The provider in force, absent where the document names none.
   *
   * `settingsDocumentSchema` makes it optional and the absence is a deployment
   * rather than a gap: a pack that names no provider has no door and no applied
   * state at all. Absent here means the card is not drawn, which is what every
   * other absent document on this surface does.
   */
  provider?: {
    /** The display name the signed pack gives the issuer. */
    name: string;
    issuer: string;
    clientId: string;
    /** The JSON pointer the roles are read from (`trust.identityProvider.roleClaim`). */
    roleClaim: string;
    /** The provider's own approved digest, where §6 pins one. */
    evidenceDigest?: string;
    /** Where the provider's own admin console is, for brokering and role grants. */
    adminHref?: string;
  };
  /**
   * Informational: authority comes from the role claim, never from this list.
   *
   * A subject hash and, where this deployment's private store has a name for it,
   * the name beside it. No role: the settings document records *who appears in the
   * ledger as an officer of this organization*, and the role on any one request is
   * the claim on that request's own token (ADR-010 §1.4). A role badge here would
   * be this screen claiming to report something it only guesses at.
   */
  officers: readonly { subjectHash: string; name?: string }[];
  /** Four-eyes approval, served and not settable until Q20 is answered. */
  fourEyes: boolean;
  /** The scheduled export of §3.7, which is part of the `organization` section. */
  export: { schedule: 'off' | 'daily' | 'weekly'; includePrivate: boolean };
  /**
   * The organization signing key: `kid` and when it came into use.
   *
   * Out of `GET /internal/console/ledger` and absent where that read failed — a
   * key card drawn with a blank in it would be this screen claiming an
   * organization whose chain it could not read.
   */
  key?: { kid: string; since?: string };
  /** Retired signing keys, which old documents still verify under. */
  retiredKeys: readonly { kid: string; retired?: string }[];
  /** The newest generation on the state claim. */
  generation: number;
}

/**
 * One row of the standards table: what this node is running of that standard.
 *
 * `GET /internal/console/facts` (ADR-010 §9) serves one entry per standard id
 * with the library version, the identifier and the hash it is present as here,
 * and `null` where there is none — a deployment whose pack names no model has no
 * guardrails. The screen draws `null` as "not in this deployment" rather than
 * filling in a default: a standards table listing a library this Pod does not
 * contain would be marketing on an evidence screen.
 *
 * Nothing in this type is a sentence. The words are `operator.standards` — the
 * same ones the chip carries, so a standard cannot be in the table and missing
 * from the chips — and the values are the node's.
 */
export interface StandardFact {
  id: keyof typeof operator.standards;
  /** Version, identifier, hash — in the order the row reads them out. */
  facts: readonly string[] | null;
  /** Where that standard acts, when this deployment serves the page. */
  href?: string;
  /** That page's nav key, so the link is named after the screen, not the standard. */
  where?: keyof typeof operator.nav;
}

/**
 * The word for a slot, with its article: for a heading or a line that names one.
 *
 * Here and not in a component because two surfaces read it — the draft's change
 * line and the history table's *what moved* column — and ADR-010 §2.6 fixes those
 * two as **the same line**. Two copies of the mapping would be two readings of one
 * change, which is exactly what an officer would compare them for.
 */
export function labelOf(id: string): string {
  return operator.boundary.slotLabels[id] ?? id;
}

/** The same word in a line that is already about a slot, so without the article. */
export function movedLabelOf(id: string): string {
  return operator.boundary.movedLabels[id] ?? labelOf(id);
}
