/**
 * The state the operator console is drawn from (SUP-1377).
 *
 * Types only, plus the two pure functions that decide something a component must
 * not decide for itself. Every value here is served by the node — the applied
 * boundary, the versions it has signed, the evidence it fetched from a host, the
 * source it is bound to — or comes out of the person's own token. Nothing in this
 * file is computed in the browser that the node would have had to sign.
 */

import { CHECK_ORDER, type CheckState } from '@/lib/room';

export type Role = 'officer' | 'operator' | 'viewer';

/** Who is signed in, and on whose authority. */
export interface Identity {
  /** The display name out of the token, never an email alone. */
  name: string;
  role: Role;
  /** The identity provider's own name, as the deployment was configured with it. */
  provider: string;
}

/**
 * What a role may do, as the console decides it.
 *
 * One table rather than a condition per screen: a role that gained a permission
 * in seven `if`s is a role that lost it in one of them. The console draws a
 * control when the answer here is `true` and draws the sentence that says whose
 * it is when it is `false` — never a disabled button (SUP-1344).
 */
export const PERMISSIONS = {
  officer: {
    boundary: true,
    peers: true,
    sessions: true,
    sources: true,
    settings: true,
    /** Which model this agent may talk to: a trust decision (ADR-010 §5.2). */
    model: true,
    /** How it samples: the operator's, and the officer may do it too. */
    sampling: true,
    /** Which dataset it answers from (ADR-010 §5.3). */
    dataSource: true,
    /** The organization's own name, which every peer and receipt carries. */
    organization: true,
    /** Who may authorize a change at all (ADR-010 §1.3). */
    identityProvider: true,
  },
  operator: {
    boundary: false,
    peers: false,
    sessions: true,
    sources: true,
    settings: false,
    model: false,
    sampling: true,
    dataSource: true,
    organization: false,
    identityProvider: false,
  },
  viewer: {
    boundary: false,
    peers: false,
    sessions: false,
    sources: false,
    settings: false,
    model: false,
    sampling: false,
    dataSource: false,
    organization: false,
    identityProvider: false,
  },
} as const satisfies Record<Role, Record<string, boolean>>;

export type Capability = keyof (typeof PERMISSIONS)['officer'];

export function may(role: Role, capability: Capability): boolean {
  return PERMISSIONS[role][capability];
}

/**
 * What applying a change closes, as the node counts it.
 *
 * The consequence of an apply is not that a sentence changes — it is that every
 * agreement made under the old sentence is closed and every run under one stops
 * (ADR-010 §4.2). The CEO's review of the concept put it first on the screen and
 * asked for the numbers; these are those numbers, and they come from the node
 * (the open agreements of `AdmittedExchangeStore`, the sessions in flight).
 */
export interface Impact {
  agreements: number;
  sessions: number;
}

/**
 * `2 open agreements`, `1 open agreement`, or the none-word.
 *
 * In the copy rather than in the component: a count that reads as a sentence has
 * to be written as one, and the sentence is different in each place the count
 * appears.
 */
export function plural(count: number, forms: { none: string; one: string; many: string }): string {
  if (count === 0) return forms.none;
  if (count === 1) return forms.one;
  return forms.many.replace('{n}', String(count));
}

/** One slot of the sentence while it is being edited. */
export interface DraftSlot {
  id: string;
  value: string;
  effect: 'permit' | 'forbid';
  /** The Cedar rule the value comes out of, as the node named it. */
  source: string;
  /** The values this policy template defines. A slot with none is not editable. */
  choices?: readonly string[];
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

/** What the node compiled out of a draft, and the hash it would have. */
export interface BoundaryPreview {
  lines: readonly CedarLine[];
  /** The hash this node is running now. */
  hashNow: string;
  /** The hash the compiled set would have. Computed by the node, never here. */
  hashNext: string;
}

/** One version this node has served, newest first. */
export interface BoundaryVersion {
  version: string;
  hash: string;
  /** The hash this version replaced. Absent on the set the node was deployed with. */
  previousHash?: string;
  who: string;
  when: string;
  /** One line, in the officer's words, of what this version changed. */
  change: string;
  receiptId?: string;
  current?: boolean;
}

/**
 * What a host said about itself when the console asked it.
 *
 * A fetch is a public request to a well-known endpoint: it answers what the host
 * is running and what its own proof says, and it cannot answer either of the two
 * checks that are not about the host alone.
 */
export interface PeerEvidence {
  hostname: string;
  /** The organization name in its own evidence. */
  name: string;
  cloud: string;
  /** The digest of the version it is running. */
  versionDigest: string;
  /** The meaning hash of its boundary. */
  boundaryHash: string;
  evidenceFresh: boolean;
  hardwareGenuine: boolean;
}

/**
 * The four checks, as a *fetch* can answer them.
 *
 * Only the first two are about the host by itself. The third is this
 * organization's own decision and has not been taken yet; the fourth happens
 * between two enclaves at the handshake and cannot happen here at all. Both stay
 * `pending` — the design's rule is that a check which never ran is neutral and
 * never red, and the rule this release adds is that it is never green either.
 */
export function checksOfEvidence(evidence: PeerEvidence): CheckState[] {
  return CHECK_ORDER.map((id) => {
    if (id === 'evidence') return evidence.evidenceFresh ? 'pass' : 'fail';
    if (id === 'chain') return evidence.hardwareGenuine ? 'pass' : 'fail';
    return 'pending';
  });
}

/** A peer an officer has approved, as the signed approvals carry it. */
export interface ApprovedPeer {
  name: string;
  hostname: string;
  cloud: string;
  versionDigest: string;
  approvedBy: string;
  approvedWhen: string;
}

/** What a session is started with. Every option is one the boundary permits. */
export interface SessionParameters {
  kind: string;
  kinds: readonly string[];
  classes: readonly { id: string; label: string; selected: boolean }[];
  minimum: string;
  minimums: readonly string[];
  peers: readonly { name: string; selected: boolean; approved: boolean }[];
}

/** The records source, bound over MCP. */
export interface DataSource {
  endpoint: string;
  /** The dataset this agent answers from, out of the ones the server serves. */
  dataset: string;
  /** What `records.listDatasets` offered. An operator binds one of these. */
  datasets: readonly string[];
  probe: { ok: boolean; when: string };
  classes: readonly string[];
  synthetic: boolean;
}

/**
 * The standards the node serves a fact for (ADR-010 §9,
 * `GET /internal/console/facts`).
 *
 * The order is the order the Overview table draws them in, and it is the order
 * a person meets them in the product: what the agent reads from, what it says to
 * another agent, who it is, what it may do, what it may not, what watches it,
 * what proves the hardware, what records it.
 */
export const STANDARD_ORDER = ['mcp', 'a2a', 'spiffe', 'oauth21', 'cedar', 'guardrails', 'rats', 'otel'] as const;

export type StandardId = (typeof STANDARD_ORDER)[number];

/**
 * One row of the standards table.
 *
 * `facts` is `null` where the node has none — a deployment with no model has no
 * guardrails fact — and the screen says so rather than filling in a default.
 * Nothing in this type is a sentence: the words come from `operator.standards`,
 * the values from the node (ADR-010 §9, "never written into the UI copy").
 */
export interface StandardFact {
  id: StandardId;
  /** Version, identifier, hash — in the order the row reads them out. */
  facts: readonly string[] | null;
  /** Which console page this standard acts on, when the deployment serves one. */
  href?: string;
  /** That page's nav key, so the link is named after the screen, not the standard. */
  where?: ConsoleScreen;
}

/** A page of this console, as the nav names it. */
export type ConsoleScreen =
  | 'overview'
  | 'boundary'
  | 'versions'
  | 'peers'
  | 'sources'
  | 'settings'
  | 'sessions'
  | 'receipts'
  | 'passports';

/** The organization's own settings. */
export interface OrganizationState {
  name: string;
  provider: { name: string; issuer: string; clientId: string };
  key: { digest: string; since: string };
  people: readonly { name: string; role: Role }[];
}
