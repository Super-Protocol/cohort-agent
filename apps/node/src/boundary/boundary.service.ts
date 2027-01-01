import { BoundaryEngine, type EntityStore, missingAgentEntities, type PolicySet } from '@cohort-agent/boundary';
import { SPAN } from '@cohort-agent/receipts';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { attributeClassesOf } from '../agent/vocabulary.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';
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

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPTS) private readonly receipts: NodeReceipts,
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
  ) {}

  async onModuleInit(): Promise<void> {
    const inForce = this.state.inForce;
    this.#assertTheSetNamesThisNode(inForce.entities);
    this.#warnOfApprovedPeersTheSetDoesNotName(inForce.entities);
    this.#engine = new BoundaryEngine(inForce.set, inForce.entities);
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
    this.#engine = new BoundaryEngine(args.set, args.entities);
    await this.#record(args.set, args.generation);
    this.#log.log(`generation ${args.generation} of ${this.config.organization} is in force (${args.set.hash})`);
  }

  /**
   * Refuse to start when the set in force does not name this node's own agent
   * (SUP-1417).
   *
   * The node is the principal of every exchange it requests, and its id is
   * `spiffe://<this hostname>/cohort-agent/node/<first 12 hex of this pack's own
   * evidence digest>`. A set that does not name it cannot admit anything: the
   * engine's pre-check refuses the request as an ERROR, once per attempt, for the
   * life of the Pod — which is what the recording stand did for an hour and a half
   * after the listing was re-pinned to `0.2.1` and the entity stores kept the
   * digest of the version before it.
   *
   * It belongs with the refusals this class already makes — an officer signature
   * that does not verify, a manifest that does not describe the files, a meaning
   * hash that is not the meaning of the policies read — because it is the same
   * fault: the pack does not describe this deployment. There is no degraded mode
   * to fall back to, and a warning in a log is what let this reach a recording.
   *
   * The officer cannot repair it from the console either — the agent entities are
   * under their signature — so the answer really is a re-signed pack, and saying so
   * at start-up is saying it to the only person who can act on it.
   */
  #assertTheSetNamesThisNode(entities: EntityStore): void {
    const own = { hostname: this.config.hostname, digest: this.config.boundary.evidenceDigest };
    const [missing] = missingAgentEntities(entities, [own]);
    if (missing === undefined) return;
    throw new Error(
      `the entity store of ${this.config.organization} does not name this node's own agent ${missing}, ` +
        `so every exchange it requests is refused at the pre-check as an unknown principal. ` +
        `The pack approves ${own.digest} for ${own.hostname}; entities.json has to name the agent of that ` +
        `version, and has to be re-signed by the officer.`,
    );
  }

  /**
   * Say which approved peers the set in force does not name, without refusing to
   * start over one (SUP-1417).
   *
   * A peer at a version nobody described is broken for that peer alone, and the
   * state is legitimately reachable: an officer approving a new version through the
   * console changes the applied trust and never the entity store, so a deployment
   * can be mid-rollout with one of two approved digests described. Refusing to
   * start on it would turn an officer's approval into an outage at the next restart.
   *
   * Said once per start, with every missing id, because the alternative is finding
   * out one handshake at a time.
   */
  #warnOfApprovedPeersTheSetDoesNotName(entities: EntityStore): void {
    const approved = this.config.trust.approvals.filter((entry) => entry.hostname !== this.config.hostname);
    const missing = missingAgentEntities(entities, approved);
    if (missing.length === 0) return;
    this.#log.warn(
      `the entity store of ${this.config.organization} names none of ${missing.join(', ')}, ` +
        `which this organization approves: an exchange with a peer running one of those versions is ` +
        `refused at the pre-check as an unknown principal until entities.json names it`,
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
