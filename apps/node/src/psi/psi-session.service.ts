import { randomBytes } from 'node:crypto';

import type { AdmittedSession, BudgetState, DraftCohortResult, EgressSendResult } from '@cohort-agent/egress';
import {
  createPsiClient,
  createPsiServer,
  inputSizeBucket,
  PSI_PROTOCOL,
  type PsiServerParty,
  type PsiSessionFacts,
} from '@cohort-agent/psi';
import { jcs, SPAN, sha256Hex } from '@cohort-agent/receipts';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';

import { EgressService } from '../egress/egress.service.js';
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';
import { dataEnvelope, payloadOf, psiRoundMessage, readPsiRound } from './psi-round.js';

/**
 * A PSI session between two admitted nodes (architecture 5.4, ADR-004).
 *
 * Both protocol messages cross as `PsiRound` and therefore both go through the egress gateway —
 * the requester's round 1 as a request over its pinned channel, the responder's round 2 as the
 * answer through its own gate — so each side holds its own `egress.message` receipt for the
 * traffic it emitted, and neither side's bytes reach the network any other way.
 *
 * The requester is the PSI client and is the side that learns the cardinality; the responder is
 * the PSI server and learns nothing. That assignment follows from the transport: the admitted
 * caller is the only side that can open a request, round 1 is the client's set by definition, and
 * the storyboard's result is the requester's to report onward ("the result reaches Pharma only
 * through the egress gateway"). The Lab-as-client reading of architecture 5.1 needs a `LabRequest`
 * to bootstrap, and a `LabRequest` carries the passport chain SUP-1247 issues.
 *
 * What this service does **not** do is decide to run: the criteria, the cohort handle and the
 * identifiers come from the local agent over MCP (SUP-1248). It is handed an admitted session and
 * a set of hashed identifiers, and it is the only thing in the node that touches the protocol.
 */
@Injectable()
export class PsiSessionService implements OnModuleDestroy {
  readonly #logger = new Logger(PsiSessionService.name);
  /** Responder parties, by cohort handle: the setup message is computed when one is prepared. */
  readonly #prepared = new Map<string, PreparedResponder>();

  constructor(
    @Inject(RECEIPTS) private readonly receipts: NodeReceipts,
    @Inject(EgressService) private readonly egress: EgressService,
  ) {}

  /**
   * Stand up the responder half for a cohort handle, which computes the setup message.
   *
   * Called when the exchange is agreed and before round 1 can arrive, because the setup message is
   * the expensive step and it depends on nothing the client sends (architecture 5.4).
   */
  async prepareResponder(args: PrepareResponderArgs): Promise<PsiSessionFacts> {
    const handle = args.session.cohortHandle;
    if (handle === undefined || handle === '') {
      throw new PsiSessionError('a responder cannot be prepared for a session with no cohort handle');
    }
    if (this.#prepared.has(handle)) {
      // Not replaced silently: two prepares for one handle are two exchanges that think they own
      // it, and closing the first one's party mid-session would look like a protocol failure.
      throw new PsiSessionError('a PSI session is already prepared for this cohort handle');
    }
    const party = await createPsiServer({
      inputs: args.identifiers,
      ...(args.peerSetSize === undefined ? {} : { peerSetSize: args.peerSetSize }),
    });
    this.#prepared.set(handle, { party, session: args.session });
    return party.facts;
  }

  /** Forget a prepared responder and release its key. */
  release(cohortHandle: string): void {
    const prepared = this.#prepared.get(cohortHandle);
    if (prepared === undefined) return;
    this.#prepared.delete(cohortHandle);
    prepared.party.close();
  }

  /** Every prepared responder, released. A PSI key does not outlive the process that made it. */
  onModuleDestroy(): void {
    for (const handle of [...this.#prepared.keys()]) this.release(handle);
  }

  /**
   * The responder half of the protocol: answer a round 1 with a round 2.
   *
   * Returns the A2A envelope the gate hands back to the caller. The answer is produced by the
   * egress gateway and not by this method, so a round 2 that any rule refused is not something a
   * caller can be handed.
   */
  async answerRound1(envelope: unknown): Promise<unknown> {
    const round = readPsiRound(envelope, { round: 1 });
    const prepared = this.#prepared.get(round.cohortHandle);
    if (prepared === undefined) {
      // Deliberately not "unknown handle <x>": a caller learns that this node is not running that
      // session and nothing about which sessions it is running.
      throw new PsiSessionError('no PSI session is prepared for this cohort handle');
    }
    if (round.exchangeHash !== prepared.session.exchangeHash) {
      throw new PsiSessionError('the round names an exchange this session was not admitted for');
    }

    const round2 = prepared.party.createRound2(payloadOf(round));
    this.#receipt({
      facts: prepared.party.facts,
      inputSize: prepared.party.inputSize,
      // The responder learns no cardinality in this mode, so it has no result to hash. The
      // attribute is present and empty rather than absent: a reader of the bundle is told that
      // this side holds no result, instead of having to infer it from a missing key.
      resultHash: '',
      side: 'server',
    });
    // One request per session, so the key has done its work. Released here rather than after the
    // answer: whether the gateway lets round 2 out is a boundary question, and a spent key is
    // released either way.
    this.release(round.cohortHandle);

    const sent = await this.egress.answerCaller({
      request: {
        schema: 'PsiRound',
        envelope: dataEnvelope(
          `psi-2-${round.cohortHandle}`,
          psiRoundMessage({
            exchangeHash: prepared.session.exchangeHash,
            cohortHandle: round.cohortHandle,
            round: 2,
            payload: round2,
          }),
        ),
        session: prepared.session,
      },
    });
    if (sent.decision === 'reject') {
      throw new PsiSessionError(`the egress gateway refused round 2: ${sent.rule} — ${sent.reason}`);
    }
    return sent.response;
  }

  /**
   * The requester half: round 1 out over the pinned channel, round 2 back, one cardinality.
   *
   * Nothing but the cardinality comes out of the protocol, and nothing but a hash of it goes into
   * a receipt.
   */
  async run(args: RunArgs): Promise<PsiRun> {
    const handle = args.session.cohortHandle;
    if (handle === undefined || handle === '') {
      throw new PsiSessionError('a PSI session needs a cohort handle');
    }
    const party = await createPsiClient({
      inputs: args.identifiers,
      ...(args.peerSetSize === undefined ? {} : { peerSetSize: args.peerSetSize }),
    });

    try {
      const sent = await this.egress.sendToPeer({
        hostname: args.hostname,
        request: {
          schema: 'PsiRound',
          envelope: dataEnvelope(
            `psi-1-${handle}`,
            psiRoundMessage({
              exchangeHash: args.session.exchangeHash,
              cohortHandle: handle,
              round: 1,
              payload: party.createRound1(),
            }),
          ),
          session: args.session,
        },
      });
      if (sent.decision === 'reject') {
        throw new PsiSessionError(`the egress gateway refused round 1: ${sent.rule} — ${sent.reason}`);
      }

      // A peer that cannot answer says so in the body with a 200, the way every other node
      // answer does (`/internal/a2a`). Reading that first is what turns "the answer carries no
      // parts" into the reason the peer actually gave.
      const refusal = refusalOf(sent.response);
      if (refusal !== undefined) {
        throw new PsiSessionError(`${args.hostname} refused the round: ${refusal}`);
      }

      const answer = readPsiRound(sent.response, { round: 2 });
      if (answer.exchangeHash !== args.session.exchangeHash || answer.cohortHandle !== handle) {
        throw new PsiSessionError('round 2 names a different exchange or cohort than round 1');
      }
      const cardinality = party.readCardinality(payloadOf(answer));
      const resultHash = psiResultHash({
        exchangeHash: args.session.exchangeHash,
        cohortHandle: handle,
        cardinality,
        salt: randomBytes(32).toString('hex'),
      });
      const receiptSpanId = this.#receipt({
        facts: party.facts,
        inputSize: party.inputSize,
        resultHash,
        side: 'client',
      });
      this.#logger.log(`psi ${PSI_PROTOCOL} over ${handle}: a cardinality was computed`);
      return { cardinality, resultHash, receiptSpanId, facts: party.facts };
    } finally {
      party.close();
    }
  }

  /**
   * Hand a PSI result to the egress gateway as a `CohortResult`.
   *
   * The exact count goes in as a draft and the gateway is what turns it into a bucket of the
   * admitted width or into a suppression marker below the admitted `k` (ADR-004 rules 4 and 5).
   * The node does not round it first: a second place that bounded a count would be a second place
   * that could get it wrong, and the gateway's receipt would then describe a number it did not
   * produce.
   */
  async reportCohortResult(args: ReportArgs): Promise<EgressSendResult> {
    const handle = args.session.cohortHandle;
    if (handle === undefined || handle === '') {
      throw new PsiSessionError('a cohort result needs the cohort handle of its session');
    }
    const draft: DraftCohortResult = {
      messageType: 'CohortResult',
      exchangeHash: args.session.exchangeHash,
      cohortHandle: handle,
      cohortSize: { kind: 'count', n: args.run.cardinality },
      dropoutFactor: [...(args.dropoutFactor ?? [])],
      provenance: {
        psiResultHash: args.run.resultHash,
        policyHash: args.session.policyHash,
        receiptSpanIds: [args.run.receiptSpanId, ...(args.alsoCites ?? [])],
      },
    };
    const vocabulary = { criterionIds: args.criterionIds ?? [] };
    return args.hostname === undefined
      ? await this.egress.answerCaller({
          request: {
            schema: 'CohortResult',
            envelope: dataEnvelope(`result-${handle}`, draft),
            session: args.session,
            budget: args.budget,
          },
          vocabulary,
        })
      : await this.egress.sendToPeer({
          hostname: args.hostname,
          request: {
            schema: 'CohortResult',
            envelope: dataEnvelope(`result-${handle}`, draft),
            session: args.session,
            budget: args.budget,
          },
          vocabulary,
        });
  }

  #receipt(args: { facts: PsiSessionFacts; inputSize: number; resultHash: string; side: 'client' | 'server' }): string {
    return this.receipts.emit({
      name: SPAN.psiRun,
      attributes: {
        'psi.protocol': args.facts.protocol,
        'psi.library_version': args.facts.libraryVersion,
        // Bucketed, never exact: sizes are public to the peer, and a receipt is published
        // (architecture 5.4, ADR-008).
        'psi.input_size_self_bucket': inputSizeBucket(args.inputSize),
        'psi.result_hash': args.resultHash,
        'psi.side': args.side,
      },
    });
  }
}

/** The reason a peer gave for not answering, if its answer was a refusal rather than a round. */
function refusalOf(answer: unknown): string | undefined {
  if (answer === null || typeof answer !== 'object') return undefined;
  const status = (answer as { status?: unknown }).status;
  if (typeof status !== 'string') return undefined;
  const reason = (answer as { reason?: unknown }).reason;
  const pending = (answer as { pending?: unknown }).pending;
  return `${status}${typeof reason === 'string' ? `: ${reason}` : ''}${
    typeof pending === 'string' ? `: ${pending}` : ''
  }`;
}

export class PsiSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PsiSessionError';
  }
}

interface PreparedResponder {
  readonly party: PsiServerParty;
  readonly session: AdmittedSession;
}

export interface PrepareResponderArgs {
  readonly session: AdmittedSession;
  /** This node's hashed identifiers for the cohort; lower-case sha-256 hex, all distinct. */
  readonly identifiers: readonly string[];
  /** The peer's declared set size, if the exchange declared one. */
  readonly peerSetSize?: number;
}

export interface RunArgs extends PrepareResponderArgs {
  /** The peer's evidence hostname — the host its pinned channel was attested on. */
  readonly hostname: string;
}

export interface PsiRun {
  /** How many of this node's identifiers the peer also holds. */
  readonly cardinality: number;
  /** `psi.result_hash`, and what `CohortResult.provenance.psiResultHash` carries. */
  readonly resultHash: string;
  /** Span id of this run's `psi.run` receipt. */
  readonly receiptSpanId: string;
  readonly facts: PsiSessionFacts;
}

export interface ReportArgs {
  readonly session: AdmittedSession;
  readonly run: PsiRun;
  readonly budget: BudgetState;
  /** Where the result goes; omitted when it answers a request the caller is still holding. */
  readonly hostname?: string;
  readonly dropoutFactor?: DraftCohortResult['dropoutFactor'];
  /** Criterion ids the exchange declared; a result may name no others. */
  readonly criterionIds?: readonly string[];
  /** Further receipt spans this result rests on, beyond its own `psi.run`. */
  readonly alsoCites?: readonly string[];
}

/**
 * The commitment a `CohortResult` carries to the PSI run behind it (ADR-006 verify step 8).
 *
 * Salted, and the salt never leaves the node. A cardinality is a small integer and a session's
 * exchange hash and cohort handle are both in the published bundle, so an unsalted hash over them
 * would be a commitment anyone could invert by trying every count — which would hand a reader the
 * exact number the k-threshold and the rounding exist to withhold. With a 32-byte salt the hash
 * proves only what step 8 needs it to prove: that the span and the message describe one run.
 */
export function psiResultHash(input: {
  exchangeHash: string;
  cohortHandle: string;
  cardinality: number;
  salt: string;
}): string {
  return sha256Hex(
    jcs({
      protocol: PSI_PROTOCOL,
      exchangeHash: input.exchangeHash,
      cohortHandle: input.cohortHandle,
      cardinality: input.cardinality,
      salt: input.salt,
    }),
  );
}
