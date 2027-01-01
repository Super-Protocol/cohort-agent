import type { EntityStore, PolicySet } from '@cohort-agent/boundary';
import {
  assemblePolicySet,
  BoundaryError,
  boundaryOf,
  buildStore,
  compiledSlotsOf,
  inMemoryPolicySet,
  loadPolicySetFiles,
  POLICY_SET_FILE,
  sha256OfText,
  signPolicySet,
  verifyPolicySet,
} from '@cohort-agent/boundary';
import { SPAN } from '@cohort-agent/receipts';
import type {
  BoundaryApplied,
  BoundaryApply,
  BoundaryPreview,
  BoundaryPreviewed,
  BoundarySlot,
  ChangeActor,
} from '@cohort-agent/schemas';
import { boundaryAppliedSchema, boundaryPreviewedSchema } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { actorAttributes, type ConsoleActor } from '../auth/console-actor.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';
import { LedgerService } from '../state/ledger.service.js';
import { diffOf, OrganizationStateService, StaleBoundary } from '../state/organization-state.service.js';
import { SigningKeyService } from '../state/signing-key.service.js';
import { BoundaryService } from './boundary.service.js';

/**
 * The screen the officer was looking at is not the boundary in force (409).
 *
 * Declared by `OrganizationStateService`, which owns the counter and the hash and
 * is the only place that can check them without a window, and re-exported here
 * because this is the service that answers the officer with it.
 */
export { StaleBoundary } from '../state/organization-state.service.js';

/** A body the signed set makes uncheckable (422), with the field that is wrong. */
export class UncheckableChange extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = 'UncheckableChange';
  }
}

/** This deployment applies nothing: its pack names no identity provider. */
export class ApplyUnavailable extends Error {
  constructor(readonly reason: 'no-identity-provider' | 'not-editable') {
    super(
      reason === 'no-identity-provider'
        ? 'this organization pack names no trust.identityProvider, so the console records proposals and applies nothing'
        : 'this boundary was written outside the shapes the console sentence has slots for; edit the files and re-sign',
    );
    this.name = 'ApplyUnavailable';
  }
}

/**
 * Applying a boundary change: compile, validate, sign, record, switch — in that
 * order, atomically (ADR-010 §2.2).
 *
 * The order is the design. Every step that can fail runs before anything is in
 * force, so a failure leaves the previous set evaluating and nothing
 * half-written; and the receipt is emitted only for a set that **is** in force,
 * so there is no published record of a change that did not happen.
 *
 *  1. **Compile** the officer's sentence to Cedar through the one compiler the
 *     console reads it with, in reverse (`boundaryOf`), against the shape of the
 *     *anchor* — the set the officer signed — so nothing is invented and nothing
 *     outside what they signed can be named.
 *  2. **Validate** with cedar-wasm, in strict mode, through the very loader the
 *     node refuses to start without: the schema copy, every `@id` and `@summary`,
 *     the file manifest and the meaning hash.
 *  3. **Compare and swap** on `baseGeneration` — the generation the officer's
 *     screen was drawn from. A stale screen is a 409 with the generation and the
 *     hash in force, never a change applied on top of somebody else's.
 *  4. **Sign** the manifest with the organization signing key, into the same
 *     `policy-set.json` / `policy-set.sig` layout ADR-003 item 6 fixed, so
 *     `loadPolicySet` and `verifyPolicySet` keep working with the signing key
 *     where the officer key was.
 *  5. **Record** the generation into the sealed state, with the record that links
 *     it to the one before it.
 *  6. **Switch**: close the agreements admitted under the old boundary — the
 *     meaning hash and the entity set's hash, the pair, since the `classes` slot
 *     moves only the second (SUP-1412) — emit `boundary.applied`, and replace the
 *     engine.
 *
 * What this cannot do is as important as what it can. It cannot add a rule,
 * rename a policy, name a dataset or an attribute class the officer did not sign,
 * drop the passport rules, or write a summary — every one of those is refused by
 * the compiler rather than by a check here, because the compiler is what the
 * round-trip property test holds (`boundary-compile.spec.ts`).
 */
@Injectable()
export class BoundaryApplyService {
  readonly #log = new Logger(BoundaryApplyService.name);

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(SigningKeyService) private readonly keys: SigningKeyService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(AdmittedExchangeStore) private readonly admitted: AdmittedExchangeStore,
    @Inject(RECEIPTS) private readonly receipts: NodeReceipts,
  ) {}

  /**
   * What a set compiled from this sentence would be: the Cedar, the hash, the
   * diff and what applying it would close (SUP-1377 decision 3).
   *
   * The same compiler and the same hash `apply` uses — the only difference is
   * that nothing is signed, nothing is written and there is no receipt. A review
   * screen built on a second renderer would be a screen that shows one thing and
   * applies another.
   */
  async preview(request: BoundaryPreview): Promise<BoundaryPreviewed> {
    /* A preview drawn against a base that has moved would show the officer a diff
       against a boundary that is not the organization's, and they would then apply
       it against the same stale base and get a 409 one screen later. Nothing is
       written either way, so this is the courtesy and not the guard. */
    const inForce = this.state.inForce;
    if (request.baseGeneration !== inForce.generation) {
      throw new StaleBoundary(inForce.generation, inForce.set.hash);
    }
    const compiled = await this.#compile(request.slots, request.summaries, inForce.generation + 1);
    /* The pair this generation would be in force as, and not its meaning hash
       alone: the `classes` slot compiles into `entities.json`, so a narrowing of
       the catalogue leaves the meaning hash exactly where it was and a dry run
       keyed on it told the officer that nothing closes (SUP-1412). The
       **evaluated** half, because that is the set an engine runs on and therefore
       the hash an agreement recorded (SUP-1428). */
    const wouldClose = this.admitted.closeOtherThan(
      { policyHash: compiled.set.hash, entitiesHash: compiled.evaluated.hash },
      { dryRun: true },
    );
    return boundaryPreviewedSchema.parse({
      version: '1',
      lines: (compiled.files.get(POLICY_SET_FILE.boundary) as Buffer).toString('utf8').split('\n'),
      policyHash: compiled.set.hash,
      baseGeneration: inForce.generation,
      // The set in force at that generation, which the compare-and-swap above has
      // just established is the one this screen was drawn from.
      basePolicyHash: inForce.set.hash,
      wouldClose: { agreements: wouldClose.length, sessions: sessionsOf(wouldClose) },
      diff: diffOf(this.state.inForce.slots, compiled.slots),
    } satisfies BoundaryPreviewed);
  }

  /**
   * The officer's authorized change, applied.
   *
   * There is no lock here and deliberately so: the one that matters is
   * `OrganizationStateService.#serialise`, which holds the compare-and-swap, the
   * compilation of this generation and the two sealed writes inside it. A lock in
   * this service made two boundary applies safe and a boundary apply racing a
   * settings apply not — they move one counter, and only its owner can guard it.
   */
  async apply(args: { request: BoundaryApply; actor: ConsoleActor; token?: string }): Promise<BoundaryApplied> {
    const { request, actor } = args;
    // Compiled once outside the lock, for the one thing that needs it there: the
    // pair a retry would produce. Neither half depends on the generation — the
    // generation enters the manifest's `version`, which is in neither hash — so the
    // set `build` compiles inside the lock means the same thing.
    const probe = await this.#compile(request.slots, request.summaries, this.state.inForce.generation + 1);
    const reasonHash = await sha256OfText(request.reason);
    const previousHash = this.state.inForce.set.hash;
    /* Read before the append, which is what moves `inForce`. On the receipt beside
       `policy.previous_hash`, because a classes-only apply moves this and nothing
       else — a `session.closed` that named the meaning hash alone would name two
       equal hashes as the reason an agreement stopped existing (SUP-1412). Off the
       engine rather than off the state, because it is the **evaluated** set an
       agreement recorded its half of the pair from (SUP-1428). */
    const previousEntitiesHash = this.boundary.engine.entityStore.hash;

    /* What `build` produced, kept where the code after the append can read it.
       A local the closure writes rather than a field: two applies are serialised
       by the state service and not by this object, so a field here would be a
       field the next one could overwrite between this append and this receipt. */
    let built: BuiltGeneration | null = null;
    const appended = await this.state.append({
      baseGeneration: request.baseGeneration,
      replay: {
        ...(actor.jti === undefined ? {} : { tokenJti: actor.jti }),
        policyHash: probe.set.hash,
        // The second half of that pair, from the store `#compile` built rather than
        // a second one over the same bytes: the `classes` slot compiles into
        // `entities.json` and not into the policies, so two narrowings of the
        // catalogue are two different sets under one meaning hash and the hash alone
        // cannot tell a retry from a second change (SUP-1414).
        entitiesHash: probe.entities.hash,
      },
      build: async (generation) => {
        built = await this.#build(request, generation);
        return built;
      },
      record: {
        name: SPAN.boundaryApplied,
        at: new Date().toISOString(),
        actor: changeActorOf(actor),
        reasonHash,
      },
      reason: request.reason,
      ...(actor.displayName === undefined ? {} : { displayName: actor.displayName }),
      ...(args.token === undefined ? {} : { token: args.token }),
    });

    if (appended.duplicate) {
      // A retried request, not a second change: nothing was written and this is
      // answered with what the first attempt did (ADR-010 §6, replay).
      const { generation, policyHash, previousHash: linkedTo, receiptSpanId } = appended.signed.record;
      if (linkedTo === undefined || receiptSpanId === undefined) {
        // Unreachable: only generation 0 has no previous hash and no receipt, and
        // generation 0 is never produced by an apply. Stated rather than cast
        // away, because the alternative is serving `undefined` as a hash to a
        // console that renders it.
        throw new Error(`generation ${generation} was recorded without a link to the set before it`);
      }
      return boundaryAppliedSchema.parse({
        generation,
        policyHash,
        previousHash: linkedTo,
        receiptSpanId,
        closed: { agreements: 0, sessions: 0 },
      } satisfies BoundaryApplied);
    }

    const { generation } = appended;
    if (built === null) throw new Error(`generation ${generation} was appended without a set being built for it`);
    const { set, entities, evaluated } = built as BuiltGeneration;

    // Only now: the generation is on the claim, so this receipt is a receipt of a
    // set that **is** in force (§2.2). The record is then re-sealed naming the
    // span, so a reader of the chain can find the very receipt in the ledger.
    const spanId = this.ledger.emit({
      name: SPAN.boundaryApplied,
      attributes: {
        'policy.previous_hash': previousHash,
        'policy.hash': set.hash,
        'policy.version': set.manifest.version,
        'policy.signer_kid': set.signerKid,
        'change.generation': generation,
        'change.reason_hash': reasonHash,
        ...actorAttributes(actor),
      },
    });
    await this.state.attachReceipt(generation, spanId);

    // Apply closes what was agreed under the old set (§4.2). Before the engine is
    // swapped, so there is no instant in which an agreement admitted under the old
    // boundary coexists with the new engine.
    const closed = this.admitted.closeOtherThan({ policyHash: set.hash, entitiesHash: evaluated.hash });
    for (const agreement of closed) {
      /* Into the **session** stream and not the ledger, which is where §4.2 puts
         it: "a reader of the rail sees why a run stopped half-way", and the rail
         is the Session Room's receipt stream. The ledger carries the
         organization-level records §3.8 enumerates, and `session.closed` is not
         one of them — it is about one agreement of one session (corrected while
         the revoke path was written, SUP-1381). */
      this.receipts.emit({
        name: SPAN.sessionClosed,
        attributes: {
          reason: 'boundary.changed',
          'exchange.hash': agreement.exchangeHash,
          'peer.hostname': agreement.callerHost,
          'policy.previous_hash': previousHash,
          'policy.hash': set.hash,
          // The boundary this agreement was reached under, and the one now in
          // force, as the pair that decided the closure (§4.2). Both halves,
          // because for a classes-only apply the policy pair above is one hash
          // twice and this is the pair that moved.
          'entities.previous_hash': previousEntitiesHash,
          'entities.hash': evaluated.hash,
          'change.generation': generation,
        },
      });
    }

    await this.boundary.replace({ set, entities, generation });
    await this.ledger.flush();
    this.#log.log(
      `generation ${generation} of ${this.config.organization} applied: ${previousHash} -> ${set.hash}, closing ${closed.length} agreement(s)`,
    );

    return boundaryAppliedSchema.parse({
      generation,
      policyHash: set.hash,
      previousHash,
      receiptSpanId: spanId,
      closed: { agreements: closed.length, sessions: sessionsOf(closed) },
    } satisfies BoundaryApplied);
  }

  /**
   * Compile, sign and verify the set for the generation the append has taken.
   *
   * Called from inside `OrganizationStateService`'s lock, which is why every step
   * that can fail is in it: a sentence the compiler refuses, a signature that does
   * not verify against the key that made it, an entity set that will not build —
   * each leaves the previous generation in force and nothing on the claim.
   */
  async #build(request: BoundaryApply, generation: number): Promise<BuiltGeneration> {
    const compiled = await this.#compile(request.slots, request.summaries, generation);
    const signed = await signPolicySet({
      assembled: compiled.assembled,
      signer: { kid: this.keys.key.kid, privateKey: this.keys.key.privateKey },
      label: compiled.label,
    });
    // Verified with the signing key before anything is written: the node holds its
    // own signature to the same check it holds the officer's to, so a set it
    // cannot verify never reaches the state volume.
    const set = await verifyPolicySet(signed.set, {
      kid: this.keys.key.kid,
      jwk: this.keys.key.publicJwk as Record<string, unknown>,
    });
    /* The store `#compile` built, not a second one parsed out of `signed.files`:
       signing only adds `policy-set.sig`, so the two are the same bytes, and a
       second hash of them would be a second answer to "which entity set is this
       generation?" — the number the preview screen showed the officer and the
       pair the apply closes agreements by have to come from one computation
       (SUP-1412). */
    return {
      files: signed.files,
      set,
      entities: compiled.entities,
      evaluated: compiled.evaluated,
      slots: compiled.slots,
      summaries: request.summaries,
    };
  }

  /**
   * Compile this sentence into the set generation `generation` would be.
   *
   * The generation is a parameter and not read off the state here, because the
   * only two callers want it from different places: `preview` wants the next one
   * as a question, and `apply` is handed the one its append actually took, under
   * the lock. The number is in the manifest's `version`, so a set compiled against
   * one generation and written at another would carry a version naming a
   * generation it is not.
   *
   * No compare-and-swap: it belongs to whoever owns the counter.
   * `OrganizationStateService.append` holds it for an apply, and `preview` checks
   * it itself — a preview writes nothing, so its check is a courtesy to the
   * officer rather than a safety property.
   */
  async #compile(
    slots: readonly BoundarySlot[],
    summaries: Readonly<Record<string, string>>,
    generation: number,
  ): Promise<CompiledGeneration> {
    if (!this.state.durable) throw new ApplyUnavailable('no-identity-provider');
    const shape = this.state.shape;
    if (shape === undefined) throw new ApplyUnavailable('not-editable');

    const label = `generation ${generation} of ${this.config.organization}`;

    let assembled: Awaited<ReturnType<typeof assemblePolicySet>>;
    try {
      assembled = await assemblePolicySet({
        organization: this.config.organization,
        ...boundaryOf({ shape, slots, summaries }),
        provenance: {
          // The anchor's version with the generation on it, so a reader of a
          // `policy.loaded` receipt can tell which officer-signed origin this set
          // descends from and how far.
          version: `${this.state.anchor.manifest.version}+g${generation}`,
          author: 'Cohort Agent operator console',
          // No name: the manifest travels in the published bundle, and who
          // authorized the change is the receipt's opaque subject hash (§2.3).
          approvedBy: "applied through the operator console on an officer's authorized request",
          approvedAt: new Date().toISOString(),
        },
        label,
      });
    } catch (cause) {
      if (cause instanceof BoundaryError && cause.stage === 'boundary-compile') {
        throw new UncheckableChange('slots', cause.message);
      }
      throw cause;
    }

    // Read back through the loader, from the bytes: the slots this set *means*,
    // and not the slots the request asked for. A compiler that dropped a slot
    // would otherwise be recorded as having applied it.
    const entities = await buildStore(
      JSON.parse((assembled.files.get(POLICY_SET_FILE.entities) as Buffer).toString('utf8')) as never,
    );
    const reread = await loadPolicySetFiles({
      organization: this.config.organization,
      files: inMemoryPolicySet(assembled.files, label),
    });
    return {
      label,
      assembled,
      set: reread,
      entities,
      evaluated: await this.boundary.evaluatedOf(entities),
      files: assembled.files,
      slots: compiledSlotsOf({ set: reread, entities: entities.entities as never }),
    };
  }
}

interface CompiledGeneration {
  readonly label: string;
  readonly assembled: Awaited<ReturnType<typeof assemblePolicySet>>;
  readonly set: Awaited<ReturnType<typeof loadPolicySetFiles>>;
  /**
   * The entity set this sentence compiles to, with its hash.
   *
   * Built here rather than at each caller because the hash is half of the
   * boundary an agreement is held to (ADR-010 §4.2): the preview's "this would
   * close N agreements" and the apply's closure read the same pair, and the
   * `classes` slot is in these bytes rather than in the policies (SUP-1412).
   */
  readonly entities: EntityStore;
  /**
   * The set this generation would be **evaluated** against: the store above plus
   * the `Cohort::Agent` entities the trust in force approves (SUP-1428).
   *
   * The hash an agreement is held to is this one and not the signed store's,
   * because this is the set the engine runs on and therefore the set whose hash a
   * `handshake.policy.evaluate` receipt records. Composed by `BoundaryService`,
   * which owns the one copy of that composition.
   */
  readonly evaluated: EntityStore;
  readonly files: ReadonlyMap<string, Buffer>;
  readonly slots: BoundarySlot[];
}

/** A compiled generation after it has been signed and verified, ready to be sealed. */
interface BuiltGeneration {
  readonly files: ReadonlyMap<string, Buffer>;
  readonly set: PolicySet;
  readonly entities: EntityStore;
  /** The signed store plus the agents the trust in force approves (SUP-1428). */
  readonly evaluated: EntityStore;
  readonly slots: readonly BoundarySlot[];
  readonly summaries: Readonly<Record<string, string>>;
}

/**
 * How many gate sessions the closed agreements were being driven from.
 *
 * An agreement binds a gate session on its first message, so an agreement that
 * nobody has sent a message on closes no session — which is the difference the
 * confirmation screen states between "this closes two agreements" and "this stops
 * one run half-way".
 */
function sessionsOf(closed: readonly { sessionId?: string }[]): number {
  return new Set(closed.map((entry) => entry.sessionId).filter((id) => id !== undefined)).size;
}

/** The same actor, as the durable record keeps them. */
function changeActorOf(actor: ConsoleActor): ChangeActor {
  return {
    subjectHash: actor.subjectHash,
    role: actor.role,
    tokenHash: actor.tokenHash,
    ...(actor.jti === undefined ? {} : { tokenJti: actor.jti }),
    ...(actor.authTime === undefined ? {} : { authTime: actor.authTime.toISOString() }),
    ...(actor.acr === undefined ? {} : { acr: actor.acr }),
    ...(actor.amr === undefined ? {} : { amr: [...actor.amr] }),
    issuer: actor.issuer,
    ...(actor.kid === undefined ? {} : { idpKid: actor.kid }),
    ...(actor.idpEvidenceDigest === undefined ? {} : { idpEvidenceDigest: actor.idpEvidenceDigest }),
  };
}
