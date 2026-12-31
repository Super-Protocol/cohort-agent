import type { EvaluatedBoundary } from '@cohort-agent/boundary';
import {
  type ChainVerdict,
  freshId,
  type IssuerResolution,
  issueAttributes,
  issueDelegatedPassport,
  issueRootPassport,
  narrowedFor,
  type PassportIssuer,
  type PassportRefusal,
  type ResolveIssuer,
  refusedAttributes,
  requestViolations,
  scopeHash,
  trustDomainOf,
  type VerifiedChain,
  verifiedAttributes,
  verifyPassportChain,
} from '@cohort-agent/passport';
import { PeerVerifier, svidOf } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import {
  type AdmittedCaller,
  type AdmittedPassport,
  type ExchangeContext,
  type ExchangeProposal,
  type ExchangeRequest,
  MAX_PASSPORT_DEPTH,
  PASSPORT_MAX_LIFETIME_SECONDS,
  type PassportChain,
  type PassportClaims,
  type PassportScope,
} from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { JWK } from 'jose';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';
import { PassportStore, type RememberedPassport } from './passport.store.js';

/** The scope and chain a node will act under for one leg of a task. */
export interface PassportPlan {
  taskId: string;
  depth: number;
  scope: PassportScope;
  /** The passport this leg delegates from, or `undefined` for an originating request. */
  parent?: RememberedPassport;
}

export interface PresentedPassport {
  /** The chain to send with the `HandshakeProve`, root first. */
  chain: PassportChain;
  claims: PassportClaims;
}

export type PassportCheck = { ok: true; chain: VerifiedChain; admitted: AdmittedPassport } | PassportRefusal;

/**
 * The node's passport: what it issues for its own requests, what it delegates, and what it
 * accepts from a caller (ADR-005).
 *
 * Both directions are here on purpose. The narrowing rule is one rule, and a node that
 * enforced it when issuing but read it differently when verifying would satisfy nothing: the
 * claim the storyboard makes is that a lab cannot obtain more than Pharma's request carried,
 * and that holds only if the issuer and every receiver agree on what narrowing means.
 */
@Injectable()
export class PassportService {
  readonly #logger = new Logger(PassportService.name);

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPTS) private readonly receipts: NodeReceipts,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
    @Inject(PeerVerifier) private readonly verifier: PeerVerifier,
    @Inject(PassportStore) private readonly store: PassportStore,
  ) {}

  /**
   * The scope this node may act under for one leg, and where it comes from.
   *
   * With no task to continue, the bounds are the ones the organization's privacy officer signed
   * into its pack, narrowed to what this request actually asks for: a node cannot grant itself
   * more than its own officer approved. With a task in hand, the bounds are the passport's, and
   * the pack has no say — the scope travelled with the task.
   */
  plan(args: { proposal: ExchangeProposal; taskId?: string }): PassportPlan | { error: string } {
    const { proposal } = args;
    if (args.taskId === undefined) {
      const bounds = this.config.boundary.passportScope;
      return {
        taskId: freshId(),
        depth: 0,
        scope: {
          attributeClasses: [...proposal.attributeClasses],
          outputKinds: [proposal.outputKind],
          kMin: bounds.kMin,
          kMax: bounds.kMax,
          roundingWidthMin: proposal.roundingWidth,
          notAfter: new Date(Date.now() + PASSPORT_MAX_LIFETIME_SECONDS * 1000).toISOString(),
        },
      };
    }

    const parent = this.store.find(args.taskId);
    if (parent === null) {
      return {
        error: `this node holds no live passport for task ${args.taskId}, so there is nothing to delegate from`,
      };
    }
    return {
      taskId: args.taskId,
      depth: parent.leaf.task.depth + 1,
      scope: narrowedFor(parent.leaf.scope, proposal),
      parent,
    };
  }

  /** The three context fields a plan fixes, so the request carries the scope it will present. */
  static contextOf(plan: PassportPlan): Pick<ExchangeContext, 'passportDepth' | 'passportKMin' | 'passportKMax'> {
    return { passportDepth: plan.depth, passportKMin: plan.scope.kMin, passportKMax: plan.scope.kMax };
  }

  /**
   * Issue the link this node will present for one round, and return the chain it belongs to.
   *
   * One link per round, because a passport is bound to the exchange request it was issued for:
   * a counter-proposal is a different request with a different hash, so following it means a
   * new link under the same task rather than reusing one that no longer binds.
   */
  async present(args: {
    plan: PassportPlan;
    audience: string;
    exchangeHash: string;
    purpose: ExchangeContext['purpose'];
    /**
     * The boundary this leg was **decided under**, which the passport states.
     *
     * The caller's, not this service's: a passport is the issuer's signed
     * statement about which boundary it decided this exchange under, and the only
     * party that knows that is the one that holds the evaluation. Reading it off
     * the engine here would read the set in force the instant the token is signed,
     * and an apply landing between the evaluation and this call swaps that engine
     * (ADR-010 §2.2) — the passport would then name a boundary the exchange was
     * never evaluated under, while the hello, the session and the receipts of the
     * same exchange name the one it was (SUP-1402).
     */
    policy: EvaluatedBoundary;
  }): Promise<PresentedPassport> {
    const { plan } = args;
    const issued =
      plan.parent === undefined
        ? await issueRootPassport({
            issuer: this.#issuer(args.policy),
            audience: args.audience,
            scope: plan.scope,
            purpose: args.purpose,
            exchangeHash: args.exchangeHash,
            taskId: plan.taskId,
          })
        : await issueDelegatedPassport({
            issuer: this.#issuer(args.policy),
            parent: plan.parent.leaf,
            audience: args.audience,
            scope: plan.scope,
            exchangeHash: args.exchangeHash,
          });

    this.receipts.emit({
      name: SPAN.passportIssue,
      attributes: issueAttributes(issued.claims, await scopeHash(issued.claims.scope)),
    });

    const chain = plan.parent === undefined ? [issued.token] : [...plan.parent.chain, issued.token];
    return { chain, claims: issued.claims };
  }

  /**
   * Check the chain a caller presented, and remember it if it holds.
   *
   * Every refusal is BLOCKED with a `passport.verify` receipt that names the step and the rule:
   * a forged or widened passport is a caller this node will not serve, and never a boundary
   * decision — only a Deny from the engine is one (ADR-003 item 4).
   */
  async verify(args: {
    caller: AdmittedCaller;
    request: ExchangeRequest;
    exchangeHash: string;
    /**
     * The session this check's receipt is filed under (ADR-010 §5.1).
     *
     * Passed by the inbound handshake, which decided it once for the whole
     * exchange; the default where a caller named none. A parameter and not a
     * field, because one process answers several callers and a field would be the
     * last one's.
     */
    receipts?: NodeReceipts;
  }): Promise<PassportCheck> {
    const receipts = args.receipts ?? this.receipts;
    const verdict: ChainVerdict = await verifyPassportChain({
      chain: args.caller.passportChain,
      audience: this.identity.svid,
      exchangeHash: args.exchangeHash,
      // The key that signed the `HandshakeProve` the gate checked: the passport and the proof
      // of possession name the same key, or the passport is somebody else's.
      holderKid: args.caller.keyId,
      resolveIssuer: this.#resolver(args.caller),
      maxDepth: this.config.boundary.passportScope.depth,
    });

    if (!verdict.ok) return this.#refused(verdict, args.exchangeHash, receipts);

    const outside = requestViolations(verdict.chain.leaf.claims, args.request.context);
    if (outside.length > 0) {
      return this.#refused(
        {
          ok: false,
          stage: 'request',
          reason: 'passport.request-outside-scope',
          detail: outside.join('; '),
          link: verdict.chain.links.length - 1,
        },
        args.exchangeHash,
        receipts,
      );
    }

    receipts.emit({ name: SPAN.passportVerify, attributes: verifiedAttributes(verdict.chain) });
    this.store.remember({
      chain: [...args.caller.passportChain],
      leaf: verdict.chain.leaf.claims,
      chainId: verdict.chain.root.claims.jti,
      callerHost: args.caller.hostname,
    });

    return { ok: true, chain: verdict.chain, admitted: summarise(verdict.chain) };
  }

  #refused(refusal: PassportRefusal, exchangeHash: string, receipts: NodeReceipts = this.receipts): PassportRefusal {
    this.#logger.warn(`passport refused at ${refusal.stage}: ${refusal.reason} — ${refusal.detail}`);
    receipts.emit({
      name: SPAN.passportVerify,
      attributes: refusedAttributes(refusal, exchangeHash),
      status: 'ok',
    });
    return refusal;
  }

  #issuer(policy: EvaluatedBoundary): PassportIssuer {
    return {
      svid: this.identity.svid,
      key: this.identity.identityKey,
      policy: { ...policy },
    };
  }

  /**
   * How this node comes by the identity key of each link's issuer (ADR-005 item 4).
   *
   * The caller's document is in hand — the gate fetched it over the channel it pinned while
   * attesting this very caller. Any other issuer is a node this one may never have talked to,
   * such as Pharma seen from a lab, and the only honest way to its key is the same
   * pinned-channel attestation the handshake runs. That is why every lab's pack pins Pharma's
   * cloud root and approved digest: without them the root link cannot be verified and the chain
   * is refused rather than assumed.
   */
  #resolver(caller: AdmittedCaller): ResolveIssuer {
    const callerSvid = svidOf({ spiffeId: caller.spiffeId, instance: caller.instance });

    return async (svid: string): Promise<IssuerResolution> => {
      if (svid === callerSvid) {
        const keys = caller.identity.keys.identity;
        return {
          ok: true,
          issuer: { svid, jwk: keys.jwk as JWK, kid: keys.kid, source: 'caller' },
        };
      }

      const hostname = trustDomainOf(svid);
      if (hostname === null) {
        return { ok: false, detail: `${svid} is not a workload SVID, so there is no host to attest` };
      }

      const verdict = await this.verifier.verifyPeer(hostname);
      if (verdict.outcome !== 'VERIFIED') {
        return { ok: false, detail: `${hostname}: ${verdict.reason}: ${verdict.detail}` };
      }
      const document = verdict.peer.identity;
      return {
        ok: true,
        issuer: {
          svid: svidOf(document),
          jwk: document.keys.identity.jwk,
          kid: document.keys.identity.kid,
          source: 'attested-peer',
        },
      };
    };
  }
}

/** The identifiers, hashes and bounds an ADMITTED decision carries back (never the token). */
function summarise(chain: VerifiedChain): AdmittedPassport {
  const leaf = chain.leaf;
  const parent = chain.links.at(-2);
  return {
    jti: leaf.claims.jti,
    ...(leaf.claims.task.parentJti === undefined ? {} : { parentJti: leaf.claims.task.parentJti }),
    chainId: chain.root.claims.jti,
    taskId: leaf.claims.task.id,
    depth: leaf.claims.task.depth,
    maxDepth: MAX_PASSPORT_DEPTH,
    issuer: leaf.claims.iss,
    audience: leaf.claims.aud,
    issuedAt: new Date(leaf.claims.iat * 1000).toISOString(),
    expiresAt: new Date(leaf.claims.exp * 1000).toISOString(),
    exchangeHash: leaf.claims.exchange.hash,
    scopeHash: leaf.scopeHash,
    scope: leaf.claims.scope,
    ...(parent === undefined ? {} : { parentScope: parent.claims.scope }),
  };
}
