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

import type { ConsoleActor } from '../auth/console-actor.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { AdmittedExchangeStore } from '../handshake/admitted-exchange.store.js';
import { LedgerService } from '../state/ledger.service.js';
import { diffOf, OrganizationStateService } from '../state/organization-state.service.js';
import { SigningKeyService } from '../state/signing-key.service.js';
import { BoundaryService } from './boundary.service.js';

/** The screen the officer was looking at is not the boundary in force (409). */
export class StaleBoundary extends Error {
  constructor(readonly currentHash: string) {
    super(`the boundary has moved since this screen was drawn; it is now ${currentHash}`);
    this.name = 'StaleBoundary';
  }
}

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
 *  3. **Compare and swap** on `basePolicyHash`. A stale screen is a 409 with the
 *     hash in force, never a change applied to a set that moved underneath it.
 *  4. **Sign** the manifest with the organization signing key, into the same
 *     `policy-set.json` / `policy-set.sig` layout ADR-003 item 6 fixed, so
 *     `loadPolicySet` and `verifyPolicySet` keep working with the signing key
 *     where the officer key was.
 *  5. **Record** the generation into the sealed state, with the record that links
 *     it to the one before it.
 *  6. **Switch**: close the agreements admitted under the old hash, emit
 *     `boundary.applied`, and replace the engine.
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
  /**
   * One apply at a time.
   *
   * The compare-and-swap is over the hash in force, and two concurrent applies
   * that both read the same base would both pass it: the second would be writing
   * generation N+1 over a state the first had already moved. A promise chain is
   * enough — an apply is milliseconds of compilation and one signature, there is
   * one officer, and a queue of two is a correct outcome for both.
   */
  #applying: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(SigningKeyService) private readonly keys: SigningKeyService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(AdmittedExchangeStore) private readonly admitted: AdmittedExchangeStore,
  ) {}

  /**
   * The identity provider's own approved deployment digest, where the pack pins
   * one (ADR-010 §6).
   *
   * Recorded on every change receipt so a reader can tell which Keycloak
   * authorized it. `undefined` where the pack pins none, and `verify` then prints
   * "identity provider: not attested" in the section of things it could not
   * prove — an absence a reader is told rather than a default that hides.
   */
  get #idpEvidenceDigest(): string | undefined {
    return this.config.identityProvider?.evidence?.digest;
  }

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
    const compiled = await this.#compile(request.slots, request.summaries, request.basePolicyHash);
    const wouldClose = this.admitted.closeOtherThan(compiled.set.hash, { dryRun: true });
    return boundaryPreviewedSchema.parse({
      version: '1',
      lines: (compiled.files.get(POLICY_SET_FILE.boundary) as Buffer).toString('utf8').split('\n'),
      policyHash: compiled.set.hash,
      basePolicyHash: request.basePolicyHash,
      wouldClose: { agreements: wouldClose.length, sessions: sessionsOf(wouldClose) },
      diff: diffOf(this.state.inForce.slots, compiled.slots),
    } satisfies BoundaryPreviewed);
  }

  /** The officer's authorized change, applied. */
  async apply(args: { request: BoundaryApply; actor: ConsoleActor; token?: string }): Promise<BoundaryApplied> {
    const run = this.#applying.then(
      () => this.#apply(args),
      () => this.#apply(args),
    );
    this.#applying = run.catch(() => undefined);
    return await run;
  }

  async #apply(args: { request: BoundaryApply; actor: ConsoleActor; token?: string }): Promise<BoundaryApplied> {
    const { request, actor } = args;
    // Compiled before the compare-and-swap, because the answer to "has this very
    // request already been applied?" needs the hash it compiles to and nothing
    // else: the shape is the anchor's, so compilation does not depend on which
    // generation is in force.
    const probe = await this.#compile(request.slots, request.summaries, request.basePolicyHash, {
      compareAndSwap: false,
    });

    // A retried request, not a second change. A client whose first attempt timed
    // out after the generation landed sends the same body with the same token, and
    // the base it names has moved because that attempt succeeded — so this is
    // answered with what it did rather than with the 409 a genuinely stale screen
    // gets (ADR-010 §6, replay).
    const duplicate = this.state.alreadyApplied({ tokenJti: actor.jti, policyHash: probe.set.hash });
    if (duplicate !== undefined) {
      const { previousHash, receiptSpanId } = duplicate.record;
      if (previousHash === undefined || receiptSpanId === undefined) {
        // Unreachable: only generation 0 has no previous hash and no receipt, and
        // generation 0 is never produced by an apply. Stated rather than cast
        // away, because the alternative is serving `undefined` as a hash to a
        // console that renders it.
        throw new Error(`generation ${duplicate.record.generation} was recorded without a link to the set before it`);
      }
      return boundaryAppliedSchema.parse({
        generation: duplicate.record.generation,
        policyHash: duplicate.record.policyHash,
        previousHash,
        receiptSpanId,
        closed: { agreements: 0, sessions: 0 },
      } satisfies BoundaryApplied);
    }

    // Not a retry, so the base has to be the boundary in force.
    const compiled = await this.#compile(request.slots, request.summaries, request.basePolicyHash);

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
    const entities = await buildStore(
      JSON.parse((signed.files.get(POLICY_SET_FILE.entities) as Buffer).toString('utf8')) as never,
    );

    const previousHash = this.state.inForce.set.hash;
    const reasonHash = await sha256OfText(request.reason);

    const { generation } = await this.state.append({
      files: signed.files,
      set,
      entities,
      slots: compiled.slots,
      summaries: request.summaries,
      record: {
        name: SPAN.boundaryApplied,
        at: new Date().toISOString(),
        actor: changeActorOf(actor, this.#idpEvidenceDigest),
        reasonHash,
      },
      reason: request.reason,
      ...(actor.displayName === undefined ? {} : { displayName: actor.displayName }),
      ...(args.token === undefined ? {} : { token: args.token }),
    });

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
        ...attributesOf(actor, this.#idpEvidenceDigest),
      },
    });
    await this.state.attachReceipt(generation, spanId);

    // Apply closes what was agreed under the old set (§4.2). Before the engine is
    // swapped, so there is no instant in which an agreement admitted under the old
    // hash coexists with the new engine.
    const closed = this.admitted.closeOtherThan(set.hash);
    for (const agreement of closed) {
      this.ledger.emit({
        name: SPAN.sessionClosed,
        attributes: {
          reason: 'boundary.changed',
          'exchange.hash': agreement.exchangeHash,
          'peer.hostname': agreement.callerHost,
          'policy.previous_hash': previousHash,
          'policy.hash': set.hash,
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
   * Compile, load and compare-and-swap — everything both `preview` and `apply`
   * do before they differ.
   *
   * The compare-and-swap is here and not only in `apply` on purpose: a preview
   * drawn against a base that has moved would show the officer a diff against a
   * boundary that is not the organization's, and they would then apply it against
   * the same stale base and get a 409 one screen later.
   */
  async #compile(
    slots: readonly BoundarySlot[],
    summaries: Readonly<Record<string, string>>,
    basePolicyHash: string,
    options: { compareAndSwap?: boolean } = {},
  ): Promise<CompiledGeneration> {
    if (!this.state.durable) throw new ApplyUnavailable('no-identity-provider');
    const shape = this.state.shape;
    if (shape === undefined) throw new ApplyUnavailable('not-editable');

    const inForce = this.state.inForce;
    /* The compare-and-swap, which `apply` defers by one step. A retried request
       carries the base its first attempt did, and that base has moved precisely
       *because* the first attempt succeeded; refusing it with a 409 would tell a
       client its change did not happen when it did. So the duplicate is answered
       first, and this is what every other stale screen meets. */
    if (options.compareAndSwap !== false && basePolicyHash !== inForce.set.hash) {
      throw new StaleBoundary(inForce.set.hash);
    }

    const generation = inForce.generation + 1;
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
    const entities = JSON.parse((assembled.files.get(POLICY_SET_FILE.entities) as Buffer).toString('utf8'));
    const reread = await loadPolicySetFiles({
      organization: this.config.organization,
      files: inMemoryPolicySet(assembled.files, label),
    });
    return {
      label,
      assembled,
      set: reread,
      files: assembled.files,
      slots: compiledSlotsOf({ set: reread, entities: entities as never }),
    };
  }
}

interface CompiledGeneration {
  readonly label: string;
  readonly assembled: Awaited<ReturnType<typeof assemblePolicySet>>;
  readonly set: Awaited<ReturnType<typeof loadPolicySetFiles>>;
  readonly files: ReadonlyMap<string, Buffer>;
  readonly slots: BoundarySlot[];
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

/** The actor, as the published receipt carries them (§2.3). */
function attributesOf(
  actor: ConsoleActor,
  idpEvidenceDigest: string | undefined,
): Record<string, string | number | boolean | string[]> {
  return {
    'actor.role': actor.role,
    'actor.subject_hash': actor.subjectHash,
    'actor.token_hash': actor.tokenHash,
    ...(actor.jti === undefined ? {} : { 'actor.token_jti': actor.jti }),
    ...(actor.authTime === undefined ? {} : { 'actor.auth_time': actor.authTime.toISOString() }),
    'idp.issuer': actor.issuer,
    ...(actor.kid === undefined ? {} : { 'idp.kid': actor.kid }),
    ...(actor.acr === undefined ? {} : { 'actor.acr': actor.acr }),
    ...(actor.amr === undefined ? {} : { 'actor.amr': [...actor.amr] }),
    ...(idpEvidenceDigest === undefined ? {} : { 'idp.evidence_digest': idpEvidenceDigest }),
  };
}

/** The same actor, as the durable record keeps them. */
function changeActorOf(actor: ConsoleActor, idpEvidenceDigest: string | undefined): ChangeActor {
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
    ...(idpEvidenceDigest === undefined ? {} : { idpEvidenceDigest }),
  };
}
