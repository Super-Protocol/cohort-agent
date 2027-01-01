import {
  type ApprovedDeployment,
  approvedWithoutOrganization,
  BoundaryEngine,
  type EntityStore,
  evaluatedStore,
  type PolicySet,
} from '@cohort-agent/boundary';
import { SPAN } from '@cohort-agent/receipts';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { attributeClassesOf } from '../agent/vocabulary.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';
import { AppliedTrustService } from '../state/applied-trust.service.js';
import { OrganizationStateService } from '../state/organization-state.service.js';

/**
 * The node's own boundary: the generation in force (architecture 4.5,
 * ADR-010 §3).
 *
 * The node refuses to start on a missing or invalid officer signature, on a file
 * manifest that does not describe the files on disk, on a meaning hash that is
 * not the meaning of the policies it read — and now also on applied state it
 * cannot open or whose chain is broken ({@link OrganizationStateService}). The
 * first receipt it writes is still `policy.loaded`. That is the right layering:
 * the platform attests the code, and the code attests its configuration.
 *
 * ## The engine is replaceable, and only one way
 *
 * Until stage 2 it was built once and held for the life of the process, which was
 * the whole of `docs/product-surface-contract.md` rule 2. It is now swapped on an
 * applied boundary change, and {@link BoundaryService.replace} is the one way:
 * the apply path compiles, validates, signs and writes the generation first and
 * calls this last, so a failure anywhere before it leaves the previous set in
 * force and nothing half-written (ADR-010 §2.2).
 *
 * Every reader goes through {@link BoundaryService.engine} on each use rather
 * than holding the engine, so a swap is visible to the next evaluation and never
 * to one in flight — a Cedar decision is synchronous and reads one engine from
 * start to finish.
 *
 * ## The set it evaluates against is not the set the officer signed
 *
 * Since SUP-1428 the engine is built on the **evaluated set**: the signed store of
 * the generation in force plus one `Cohort::Agent` per approved `(hostname,
 * digest)`, derived here from the trust in force (ADR-003 item 2, amended).
 * `OrganizationStateService` keeps the signed store, because that is the document
 * the officer signed and the shape the console edits within; this class is the
 * one place the two are put together, so there is one answer to "what facts did
 * that decision see".
 *
 * Three things move it, and all three come back through this class: a start, an
 * applied boundary ({@link BoundaryService.replace}) and an applied approve or
 * revoke ({@link BoundaryService.reviseApprovals}). The last is what makes the
 * console's *approve a version* take effect at the next handshake rather than at
 * the next re-signed entity store.
 *
 * With one exception, which is the same rule and not a relaxation of it: a party
 * that **decides** reads the engine once into a local and keeps it for that whole
 * decision — the evaluation, the entity set archived so the decision can be
 * replayed, and the probes of a counter-proposal search. Those are not several
 * readers; they are one decision, and the archive is a statement about the set
 * that took it. Reading again at the archive would name the set in force at that
 * instant, which inside the window §2.2 opens is a different set — the classes
 * slot moves the entity store without moving the meaning hash — and `verify`
 * compares the archived file's hash to the one the evaluation's receipt names
 * (SUP-1408).
 */
@Injectable()
export class BoundaryService implements OnModuleInit {
  readonly #log = new Logger(BoundaryService.name);
  #engine: BoundaryEngine | null = null;
  /**
   * The signed store of the generation in force, kept so the evaluated set can be
   * rebuilt when the trust moves and the boundary does not.
   *
   * The engine's own store is the evaluated one, and deriving the signed half back
   * out of it by dropping the agents would be a second answer to which entities the
   * officer signed — one that a hand-written store naming an agent would get wrong.
   */
  #signed: EntityStore | null = null;
  /**
   * One swap at a time.
   *
   * The two paths that move the engine hold **different** locks — a boundary apply
   * is inside `OrganizationStateService.#serialise`, an approve or revoke inside
   * `AppliedTrustService.change` — so nothing above this class orders them against
   * each other. Both compose an entity set before they swap, and composing is
   * asynchronous: a boundary apply that landed during that `await` would be
   * reverted in the engine by whichever swap finished second, while the chain, the
   * ledger and the receipts all said the new generation was in force.
   *
   * This lock is always the innermost one and calls nothing that takes another, so
   * it cannot invert an ordering.
   */
  #swapping: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPTS) private readonly receipts: NodeReceipts,
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
    @Inject(AppliedTrustService) private readonly trust: AppliedTrustService,
  ) {}

  async onModuleInit(): Promise<void> {
    // The applied trust first, explicitly, rather than through Nest's hook order:
    // the agents this engine evaluates against are derived from the section in
    // force, and a start that read the pack's section because the chain had not
    // been opened yet would put an engine in force that is missing every version
    // an officer approved since. Idempotent, and the same reason
    // `OrganizationStateService` calls `keys.ensure()` itself.
    await this.trust.ensure();
    const inForce = this.state.inForce;
    this.#assertTheStoreNamesEveryApprovedOrganization(inForce.entities);
    this.#signed = inForce.entities;
    this.#engine = new BoundaryEngine(inForce.set, await this.evaluatedOf(inForce.entities));
    await this.#record(inForce.set, inForce.generation);
    if (inForce.durable) {
      this.#log.log(
        `generation ${inForce.generation} of ${this.config.organization} is in force (${inForce.set.hash})`,
      );
    }
  }

  get engine(): BoundaryEngine {
    if (this.#engine === null) {
      throw new Error('the boundary engine was asked for before the policy set was loaded');
    }
    return this.#engine;
  }

  /** The meaning hash in force — what a hello announces and a passport carries. */
  get policyHash(): string {
    return this.engine.policySet.hash;
  }

  /**
   * The key that signed the set in force (ADR-010 §2.5).
   *
   * The officer's key at generation 0 and the organization signing key after an
   * apply. Every place that announces a signer on the wire reads it here —
   * `callerPolicySigner` in a hello, `policy.signer` in a passport,
   * `policy.signer_kid` on `policy.loaded` — because a node that announced the
   * officer's kid for a set the officer did not sign would be making the one
   * claim ADR-010 §2.6 forbids.
   */
  get signerKid(): string {
    return this.engine.policySet.signerKid;
  }

  /**
   * The attribute classes the set **in force** declares.
   *
   * Read off the engine's entity store rather than off the configuration, which
   * was read from the mounted set at start-up: the classes slot of the console's
   * sentence is an attribute of the signed `Cohort::Dataset` entity, so an
   * officer who narrows it moves this (ADR-010 §5.3). A caller that kept the
   * start-up value would be checking a proposal, or prompting a model, against a
   * boundary this node stopped evaluating.
   */
  get attributeClasses(): readonly string[] {
    return attributeClassesOf(this.engine.entityStore.entities as readonly unknown[]);
  }

  /**
   * Put a new generation's set in force.
   *
   * Called by the apply path and by nothing else. The receipt and the bundle copy
   * are written here so that "the set in force has a `policy.loaded` of its own
   * in the session bundle" holds for a generation the console applied exactly as
   * it does for the one the deployment started with.
   */
  async replace(args: { set: PolicySet; entities: EntityStore; generation: number }): Promise<void> {
    await this.#swap(async () => {
      this.#signed = args.entities;
      this.#engine = new BoundaryEngine(args.set, await this.evaluatedOf(args.entities));
    });
    await this.#record(args.set, args.generation);
    this.#log.log(`generation ${args.generation} of ${this.config.organization} is in force (${args.set.hash})`);
  }

  /**
   * Rebuild the evaluated set after an applied approve or revoke (SUP-1428).
   *
   * Called by the peers apply path, immediately after the trust section it signed
   * is in force and with no `await` between the two, for the reason that `replace`
   * is called last by the boundary apply: an approval that reached the verifier
   * and not the engine is a peer that passes the digest check and is then refused
   * at the pre-check as an unknown principal, which is exactly the state SUP-1417
   * was.
   *
   * The policy set does not move here, so the meaning hash a peer sees at the next
   * handshake does not either, and no `policy.loaded` is written: nothing about the
   * boundary changed. What changed is who may ask, which the applied trust section
   * and its own receipt already record.
   *
   * Revoking the last approved digest of a hostname removes its agent, so the next
   * handshake from that peer is BLOCKED at the digest step — the one outcome §4.2
   * promises — rather than reaching an engine that would have admitted it.
   */
  async reviseApprovals(): Promise<void> {
    await this.#swap(async () => {
      const engine = this.engine;
      const signed = this.#signed;
      if (signed === null) throw new Error('the derived agents were revised before the entity store was loaded');
      this.#engine = new BoundaryEngine(engine.policySet, await this.evaluatedOf(signed));
    });
  }

  /**
   * Compose and swap, one at a time — see {@link BoundaryService.#swapping}.
   *
   * The set in force is read **inside** the callback, so a swap that queued behind
   * another composes against what that one left rather than against what was there
   * when it was asked.
   */
  async #swap(run: () => Promise<void>): Promise<void> {
    const queued = this.#swapping.then(run, run);
    this.#swapping = queued.catch(() => undefined);
    await queued;
  }

  /**
   * The evaluated set of a signed store: the store plus the agents the trust in
   * force approves.
   *
   * Public because the apply path needs the hash of the set a generation *would*
   * be evaluated as before it is in force: an agreement is held to the pair
   * (meaning hash, evaluated entity hash) and the preview tells the officer how
   * many agreements applying would close (§4.2, SUP-1412). A second composition
   * over there would be a second answer to that number.
   *
   * The node's own agent comes from `boundary.evidenceDigest` beside its own entry
   * in `approvedDigests`, because that is the version it *runs* and which may
   * deliberately differ — Laboratory C of the storyboard attests a version its own
   * pack does not approve, so that the refusal can be demonstrated on screen. Both
   * are offered and `evaluatedStore` deduplicates by id, so the honest case states
   * one fact twice and the demonstration states two.
   */
  async evaluatedOf(signed: EntityStore): Promise<EntityStore> {
    return await evaluatedStore(signed, this.#approved());
  }

  /**
   * Every approved version the derived agents are built from: the approvals of
   * this organization's **peers**, and its own deployment.
   *
   * Filtered to the peers rather than taken whole, because `approvedDigests` is
   * not only about Cedar principals: a pack pins the evidence of the Confidential
   * Router and of its own identity provider in the same list, and neither of them
   * ever asks this node anything. A `Cohort::Agent` for `router.test` would be an
   * entity for a host that is not an organization, and requiring an organization
   * entry for it would refuse to start over a model endpoint. `trust.peers` is the
   * list of who may ask, which is what a principal is.
   *
   * The role of each comes from the same signed document: `trust.boundary.role`
   * for this deployment, which is where a node's own role has always been, and
   * `trust.peers[].role` for a peer. Empty where the officer named none — a pack
   * signed before `peers[].role` existed carries none — which is a label a screen
   * renders as absent and never a decision, because no policy dereferences
   * `principal.role`.
   */
  #approved(): ApprovedDeployment[] {
    const roles = new Map(this.config.trust.peers.map((peer) => [peer.hostname, peer.role ?? '']));
    return [
      ...this.config.trust.approvals
        .filter((entry) => roles.has(entry.hostname) || entry.hostname === this.config.hostname)
        .map((entry) => ({
          hostname: entry.hostname,
          digest: entry.digest,
          role: roles.get(entry.hostname) ?? this.config.boundary.role,
        })),
      {
        hostname: this.config.hostname,
        digest: this.config.boundary.evidenceDigest,
        role: this.config.boundary.role,
      },
    ];
  }

  /**
   * Refuse to start when the set in force names no organization for a host this
   * organization approves a version for (SUP-1417, reduced by SUP-1428).
   *
   * Every derived agent is a child of the `Cohort::Organization` entry of its trust
   * domain, so an approved host without one gets no agent: the engine's pre-check
   * refuses every exchange with it as an unknown principal, once per attempt, for
   * the life of the Pod — which is what the recording stand did for an hour and a
   * half after the listing was re-pinned to `0.2.1`.
   *
   * It belongs with the refusals this class already makes — an officer signature
   * that does not verify, a manifest that does not describe the files, a meaning
   * hash that is not the meaning of the policies read — because it is the same
   * fault: the pack does not describe this deployment. There is no degraded mode
   * to fall back to, and a warning in a log is what let this reach a recording.
   *
   * **Every** approved host and not only this node's own, which is what SUP-1417
   * had to settle for. Approving a version used to need a re-signed entity store,
   * so a peer at an undescribed version was a legitimately reachable state and
   * refusing to start on it would have turned an officer's approval into an outage
   * at the next restart. Now an approval carries no statement about the store at
   * all, and the only way to reach this is a pack whose entity store never named
   * the organization — which no apply can produce, because `PeersApplyService`
   * refuses to add a host the store names no organization for.
   *
   * The officer cannot repair it from the console either — the organizations are
   * under their signature — so the answer really is a re-signed pack, and saying so
   * at start-up is saying it to the only person who can act on it.
   */
  #assertTheStoreNamesEveryApprovedOrganization(entities: EntityStore): void {
    const missing = approvedWithoutOrganization(entities, this.#approved());
    if (missing.length === 0) return;
    throw new Error(
      `the entity store of ${this.config.organization} names no Cohort::Organization for ` +
        `${missing.join(', ')}, which this organization approves a version for, so every exchange with ` +
        `${missing.length === 1 ? 'that host is' : 'those hosts are'} refused at the pre-check as an ` +
        `unknown principal. entities.json has to name a Cohort::Organization with the trustDomain of ` +
        `every approved host, and has to be re-signed by the officer.`,
    );
  }

  /**
   * The set a replay has to be run against, copied into the bundle as it was
   * signed (ADR-006 step 5), and the receipt that names it.
   *
   * A reference to a mounted directory would be a reference to a Secret that no
   * longer exists by the time anybody verifies — and, since ADR-010 §2.2, to a
   * set that may never have been a directory at all.
   */
  async #record(set: PolicySet, generation: number): Promise<void> {
    await this.recorders.recordPolicySet(set, generation);
    await this.recorders.recordProvenance(this.state.records);

    this.receipts.emit({
      name: SPAN.policyLoaded,
      attributes: {
        'policy.hash': set.hash,
        'policy.version': set.manifest.version,
        'policy.signer_kid': set.signerKid,
        'policy.cedar_lang_version': set.cedarLangVersion,
        'change.generation': generation,
      },
    });
  }
}
