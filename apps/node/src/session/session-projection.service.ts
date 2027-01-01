import { type ObservedPeer, PeerObservations } from '@cohort-agent/peer-attestation';
import type { CedarDecisionView, CrossingView, ExchangeProposal } from '@cohort-agent/schemas';
import { Injectable } from '@nestjs/common';

import type { NodeReceiptSpan } from '../receipts/receipts.port.js';

/**
 * What this node has done in this session, projected from its own receipts.
 *
 * The dashboard (SUP-1249) renders live node state, and this is where "live" is
 * defined: every field below is written by {@link observe} from a span the node
 * emitted, or — for the few facts no receipt carries — by this node's own
 * decision about what it did, and never by a value read off a message. A step
 * that did not happen leaves its field absent, and the screen renders the
 * absence — that is the property the dashboard's "no mocked data paths"
 * acceptance rests on, and it is enforced here rather than asserted in the UI.
 *
 * The projection is deliberately dumb: it stores facts under the keys the
 * receipts already carry (`peer.hostname`, `exchange.hash`) and makes no
 * decision about what any of it means. The mapping onto the four steps and five
 * acts of the storyboard belongs to the dashboard, which is the thing the design
 * was approved for.
 *
 * One session per process (`COHORT_SESSION_ID`), so there is one of these.
 */
@Injectable()
export class SessionProjection {
  #startedAt: Date | null = null;
  #policy: ObservedPolicy | null = null;
  /** When the load {@link SessionProjection.policy} came from was recorded. */
  #policyAt: Date | null = null;
  /**
   * The peers this node verified, projected by the package that defines what the
   * verification spans mean — the same reader the gate uses for the other
   * direction, so the two halves of a handshake cannot be read differently.
   */
  readonly #peers = new PeerObservations();
  /** Cedar evaluations by `exchange.hash`; an outcome names the same hash. */
  readonly #evaluations = new Map<string, CedarDecisionView[]>();
  readonly #outcomes = new Map<string, ObservedOutcome>();
  readonly #crossings: CrossingView[] = [];
  /**
   * Every receipt this node wrote, in the order it wrote them (SUP-1313).
   *
   * The other fields of this class are a projection *of* the receipts onto the
   * facts a screen needs; this is the receipts themselves, which is what the
   * Session Room animates. It is kept here rather than derived from the bundle
   * because the bundle is signed and exported in batches — a session that is
   * still running has receipts the exported spans file does not carry yet, and a
   * rail that lagged a flush behind would animate the session late.
   *
   * Unbounded on purpose, like `#crossings`: one process is one session, a
   * session is minutes long, and dropping the oldest entries would make the
   * stream say that the session started later than it did.
   */
  readonly #receipts: ObservedReceipt[] = [];
  readonly #inside = new Map<InsideKind, number>();
  /**
   * The last proposal this node admitted from each peer, by `peer.hostname`.
   *
   * Session state rather than a projection of a span, like {@link psiMatches}
   * and for a related reason: no receipt carries a proposal's own values — the
   * contract says the console adds no span name and no attribute — so the only
   * place this fact exists on the node is the decision it was taken from.
   *
   * It is kept here, beside the digest and the outcome the console reads, and
   * **not** in `AdmittedExchangeStore`: that store holds agreements a later
   * message may be bound to, and an agreement stops being one when the gate's
   * session lifetime runs out. What this node admitted at 07:51 is still what it
   * admitted at 08:20, and the console is read long after the session (SUP-1347).
   */
  readonly #lastRequests = new Map<string, ExchangeProposal>();
  #psi: ObservedPsiRun | null = null;
  #psiMatches: number | null = null;
  #modelCalls = 0;

  /**
   * Record one receipt.
   *
   * Called by {@link TappedReceipts} for every span the node writes, the peer
   * verifier's and the boundary engine's among them, with the span id the
   * transport assigned and the time it was written.
   */
  observe(span: NodeReceiptSpan, spanId: string, at: Date): void {
    /* The earliest receipt and not the first one observed: a store re-opened from
       the claim replays the receipts of earlier lifetimes into this projection
       after this process has written its own (SUP-1438), and a session started
       when its first receipt was filed. */
    if (this.#startedAt === null || at < this.#startedAt) this.#startedAt = at;
    const attributes = span.attributes;
    // Every span that names a peer, including the outcome spans handled below.
    this.#peers.observe(span, at);
    this.#receipts.push(receiptOf(span, spanId, at));

    switch (span.name) {
      case 'policy.loaded':
        /* The set in force is the one the **newest** load names, which is not the
           same as the last one observed: a replayed journal carries the load of
           every lifetime that wrote into this store, and a session that saw an
           apply carries two (SUP-1438). The receipt itself is kept either way —
           it is already on the rail above — and what is guarded here is only the
           one derived fact, "which set is in force", that a peer reads off
           `/public/status`. */
        if (this.#policyAt !== null && at < this.#policyAt) return;
        this.#policyAt = at;
        this.#policy = {
          hash: text(attributes['policy.hash']) ?? '',
          version: text(attributes['policy.version']) ?? '',
          signerKid: text(attributes['policy.signer_kid']) ?? '',
          cedarLangVersion: text(attributes['policy.cedar_lang_version']) ?? '',
        };
        return;

      case 'handshake.policy.evaluate': {
        const exchangeHash = text(attributes['exchange.hash']);
        const decision = text(attributes['cedar.decision']);
        const side = text(attributes.side);
        if (exchangeHash === undefined || decision === undefined || side === undefined) return;
        // A probe is a responder asking its own boundary what it would require,
        // not a decision about this request (ADR-003 item 4). It is kept, because
        // the counter-proposal on screen comes from it, and it is labelled.
        const evaluations = this.#evaluations.get(exchangeHash) ?? [];
        evaluations.push({
          // `cedar.decision` is the AuthZEN spelling, `allow` / `deny`.
          decision: decision === 'allow' ? 'permit' : 'deny',
          policyIds: list(attributes['cedar.diagnostics']) ?? [],
          engineVersion: text(attributes['cedar.engine_version']) ?? '',
          side: side === 'requester' || side === 'responder-probe' ? side : 'responder',
          round: number(attributes.round) ?? 0,
        });
        this.#evaluations.set(exchangeHash, evaluations);
        return;
      }

      case 'handshake.outcome': {
        const hostname = text(attributes['peer.hostname']);
        const outcome = text(attributes.outcome);
        if (hostname === undefined || outcome === undefined) return;
        // Only the node's own outcome spans carry an exchange hash; the peer
        // verifier's refusal is an attestation verdict and has none, and that is
        // the difference between "it never got to a request" and "the request
        // was decided".
        const exchangeHash = text(attributes['exchange.hash']);
        if (exchangeHash === undefined) return;
        this.#outcomes.set(`${hostname}\u0000${exchangeHash}`, {
          hostname,
          outcome,
          stage: text(attributes.stage) ?? '',
          reason: text(attributes.reason) ?? '',
          exchangeHash,
          // `requester` is this node asking, `responder` is it answering. Absent
          // only on a span written before this attribute existed.
          side: text(attributes.side) === 'responder' ? 'responder' : 'requester',
          ...pick('counter', counterOf(attributes)),
          spanId,
          at,
        });
        return;
      }

      case 'egress.message': {
        if (text(attributes['egress.decision']) !== 'allow') return;
        const hash = text(attributes['message.hash']);
        const schema = text(attributes['message.schema']);
        if (hash === undefined || hash === '' || schema === undefined) return;
        this.#crossings.push({
          direction: 'out',
          schema,
          hash,
          ...pick('k', number(attributes['egress.k'])),
          ...pick('width', number(attributes['egress.width'])),
          summary: text(attributes['message.summary']) ?? schema,
          at: at.toISOString(),
        });
        return;
      }

      case 'psi.run': {
        /*
         * One span per run, written when the run is over (SUP-1246), carrying
         * what a published receipt may: the protocol, the library, which side
         * this node took, its own input size as a bucket and the result's hash.
         * The cardinality is deliberately not in it, so it is not read here —
         * it reaches the node's own screen as session state (`psiMatched`).
         *
         * A run that failed is recorded like any other step and is not a state
         * the board has: the PSI panel reports an exchange, and `status: error`
         * on this span is the session having stopped, which the board shows by
         * having no result rather than by colouring one.
         */
        const side = text(attributes['psi.side']);
        this.#psi = {
          failed: span.status === 'error',
          protocol: text(attributes['psi.protocol']) ?? '',
          libraryVersion: text(attributes['psi.library_version']),
          side: side === 'client' || side === 'server' ? side : undefined,
          selfSizeBucket: text(attributes['psi.input_size_self_bucket']),
          resultHash: text(attributes['psi.result_hash']),
        };
        return;
      }

      case 'agent.model.call':
        this.#modelCalls += 1;
        this.#count('model-call');
        return;

      default:
        return;
    }
  }

  /**
   * Count something that stayed inside the perimeter, from the node's own state.
   *
   * The agent's *conclusion* is not here: it is derived from the typed assessment that
   * `SessionStateService` holds, and a copy kept beside it could say something the decision does
   * not (SUP-1248). This counts what the node knows and no span records — how many notes it read.
   */
  countInside(kind: InsideKind, count: number): void {
    this.#inside.set(kind, count);
  }

  /**
   * Record the proposal this node admitted from one peer.
   *
   * Called by the responder's half, with the agreement its own Cedar engine
   * permitted. A peer that handshakes twice has one last request, like the
   * store's one current agreement.
   */
  exchangeAdmitted(hostname: string, proposal: ExchangeProposal): void {
    this.#lastRequests.set(hostname, proposal);
  }

  /** What this peer last asked for, as this node admitted it, or `undefined`. */
  lastRequestOf(hostname: string): ExchangeProposal | undefined {
    return this.#lastRequests.get(hostname);
  }

  get startedAt(): Date | null {
    return this.#startedAt;
  }

  get policy(): ObservedPolicy | null {
    return this.#policy;
  }

  get peers(): readonly ObservedPeer[] {
    return this.#peers.peers;
  }

  get outcomes(): readonly ObservedOutcome[] {
    return [...this.#outcomes.values()].sort((left, right) => left.at.getTime() - right.at.getTime());
  }

  /** The evaluations recorded for one exchange, in the order the engine ran them. */
  evaluationsFor(exchangeHash: string): readonly CedarDecisionView[] {
    return this.#evaluations.get(exchangeHash) ?? [];
  }

  get crossings(): readonly CrossingView[] {
    return this.#crossings;
  }

  /**
   * Every receipt of this session, ordered by the time it was written and then
   * by span id.
   *
   * The second key is what makes the order *stable* rather than merely sorted:
   * several receipts of one step land in the same millisecond — a handshake
   * writes four peer checks and an outcome in a few of them — and a rail that
   * reshuffled equal timestamps between two reads would re-enter rows mid
   * transition. The span id is unique per receipt and does not move, so one
   * session has one order.
   */
  get receipts(): readonly ObservedReceipt[] {
    return [...this.#receipts].sort(
      (left, right) =>
        left.at.getTime() - right.at.getTime() ||
        (left.spanId < right.spanId ? -1 : left.spanId > right.spanId ? 1 : 0),
    );
  }

  get inside(): ReadonlyMap<InsideKind, number> {
    return this.#inside;
  }

  /** The completed run this node's receipts describe, if it has run one. */
  get psi(): ObservedPsiRun | null {
    return this.#psi;
  }

  /**
   * The cardinality the intersection returned.
   *
   * Session state, like the agent's conclusion and for the same reason: the
   * receipt carries the result's *hash*, because a receipt is published and this
   * number is what the egress gateway rounds and thresholds before anything may
   * carry it out (architecture 5.4). The node's own screen may show it.
   */
  psiMatched(matches: number): void {
    this.#psiMatches = matches;
  }

  get psiMatches(): number | null {
    return this.#psiMatches;
  }

  get modelCalls(): number {
    return this.#modelCalls;
  }

  #count(kind: InsideKind): void {
    this.#inside.set(kind, (this.#inside.get(kind) ?? 0) + 1);
  }
}

/**
 * What stayed inside the perimeter, in the design's vocabulary.
 *
 * `psi-round` has no producer here on purpose: a round's payload is a message
 * that *crosses*, and the receipts record the crossing. What stays inside is the
 * computation, which nothing counts yet — so the board shows no PSI row rather
 * than a count of something else (SUP-1248 wires the session that has one).
 */
export type InsideKind = 'note' | 'model-call' | 'candidate-table' | 'psi-round';

/** What a `psi.run` receipt says about a finished run. */
export interface ObservedPsiRun {
  failed: boolean;
  protocol: string;
  libraryVersion?: string | undefined;
  side?: 'client' | 'server' | undefined;
  selfSizeBucket?: string | undefined;
  resultHash?: string | undefined;
}

/**
 * One receipt, as the projection kept it.
 *
 * The span name verbatim and the typed attributes a sentence template may
 * interpolate, with `peer` still a hostname: the display name is the pack's, and
 * the pack is read by the view above this (`SessionViewService`), which is also
 * where a hostname the pack does not approve correctly yields no name at all.
 *
 * Nothing else off the span is kept. The receipt is in the bundle and the
 * Receipts view reads it whole; what is here is what the rail needs, and a copy
 * of the attributes beside it would be a second answer to what the receipt says.
 */
export interface ObservedReceipt {
  spanId: string;
  name: string;
  at: Date;
  /** `peer.hostname`, where the span names one. */
  hostname?: string;
  /** `outcome`, on `handshake.outcome`. */
  outcome?: string;
  /**
   * `stage`, on `handshake.outcome` — where the handshake stopped, verbatim.
   *
   * In whichever spelling the span carried: the node's own outcome writes
   * `attestation.digest` and the peer verifier's refusal writes `digest`. The
   * two are the same stage and the reader of this document normalises them; a
   * projection that picked one spelling would be deciding which half of a
   * session's refusals exists (SUP-1363).
   */
  stage?: string;
  /** `message.schema` of a message that actually crossed. */
  schema?: string;
  /**
   * `egress.suppressed`, on an `egress.message` the gateway allowed.
   *
   * The framing the message crossed in, which for a `CohortResult` is the
   * difference between a band and a suppression marker. Kept here because it is
   * the only record of that fact which outlives the process that produced it: the
   * result itself is session state the agent holds in memory, and a node is read
   * long after the lifetime that ran the session (SUP-1451).
   */
  suppressed?: boolean;
  direction?: 'in' | 'out';
}

/**
 * What one span contributes to the stream.
 *
 * `schema`, `suppressed` and `direction` are set only for an `egress.message` the
 * gateway **allowed**, because that span is also written for a refusal and a
 * refused message did not cross — it carries `message.hash: ''` by construction.
 * The receipt stays in the stream either way: it is a receipt this node wrote,
 * and the rail that leaves out a refusal is a rail that cannot show one.
 */
function receiptOf(span: NodeReceiptSpan, spanId: string, at: Date): ObservedReceipt {
  const attributes = span.attributes;
  const crossed = span.name === 'egress.message' && text(attributes['egress.decision']) === 'allow';
  return {
    spanId,
    name: span.name,
    at,
    ...pick('hostname', text(attributes['peer.hostname'])),
    ...pick('outcome', span.name === 'handshake.outcome' ? text(attributes.outcome) : undefined),
    ...pick('stage', span.name === 'handshake.outcome' ? text(attributes.stage) : undefined),
    ...pick('schema', crossed ? text(attributes['message.schema']) : undefined),
    // Whatever the gateway wrote, for whichever schema: the projection stores the
    // attribute and the reader of this document decides what it means for a
    // `CohortResult`.
    ...pick('suppressed', crossed ? bool(attributes['egress.suppressed']) : undefined),
    // Outbound, and only outbound: `egress.message` is what the gateway writes
    // when something leaves. An arriving message is bounded by the sender's own
    // gateway and reaches this node through its gate.
    ...pick('direction', crossed ? ('out' as const) : undefined),
  };
}

export interface ObservedPolicy {
  hash: string;
  version: string;
  signerKid: string;
  cedarLangVersion: string;
}

export interface ObservedOutcome {
  hostname: string;
  outcome: string;
  side: 'requester' | 'responder';
  /** What the single counter-proposal moved, when there was one. */
  counter?: { field: string; from: number; to: number };
  stage: string;
  reason: string;
  exchangeHash: string;
  spanId: string;
  at: Date;
}

/** `counter.field` / `counter.from` / `counter.to`, present only on a refused offer. */
function counterOf(attributes: NodeReceiptSpan['attributes']): { field: string; from: number; to: number } | undefined {
  const field = text(attributes['counter.field']);
  const from = number(attributes['counter.from']);
  const to = number(attributes['counter.to']);
  if (field === undefined || from === undefined || to === undefined) return undefined;
  return { field, from, to };
}

function list(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

/** An optional field is present or absent, never present and undefined. */
function pick<K extends string, V>(key: K, value: V | undefined): Record<K, V> | Record<string, never> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}
