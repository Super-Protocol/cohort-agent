import {
  type BoundaryShape,
  boundaryShapeOf,
  buildStore,
  compiledSlotsOf,
  type EntityStore,
  inMemoryPolicySet,
  type JsonValue,
  jcs,
  loadEntityStore,
  loadPolicySet,
  loadPolicySetFiles,
  POLICY_SET_FILE,
  type PolicySet,
  verifyPolicySet,
} from '@cohort-agent/boundary';
import { SPAN } from '@cohort-agent/receipts';
import type { AppliedRecord, BoundaryChange, BoundarySlot, SignedRecord } from '@cohort-agent/schemas';
import { appliedRecordSchema, signedRecordSchema } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { compactVerify } from 'jose';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { LedgerService } from './ledger.service.js';
import type { SealedState } from './sealed-state.js';
import { SigningKeyService, STATE_VERSION } from './signing-key.service.js';

/**
 * The Cedar entity array, as this module hands it around.
 *
 * `@cedar-policy/cedar-wasm` is a dependency of `packages/boundary` and
 * deliberately not of `apps/node`: the engine is the one place that speaks Cedar,
 * and a second importer of the WASM would be a second place that could evaluate
 * a policy. What crosses this seam is the entity set as JSON, which is what
 * `buildStore` takes.
 */
type CedarEntities = Parameters<typeof buildStore>[0];

/**
 * The node's applied state: the generations, their chain, and the one in force
 * (ADR-010 §3).
 *
 * Generation 0 **is the pack**, always: the officer-signed policy set and the
 * trust section the deployment was mounted with. Every later generation is a set
 * the node compiled and signed on an officer's authorized request, linked to the
 * one before it by `previousHash`. The chain is what makes a signing-key
 * signature worth anything — a set signed by the signing key with no chain behind
 * it is not a set this node ever ran, and `verify` says so (§2.4).
 *
 * ## What a start does
 *
 * | The claim holds | What happens |
 * |---|---|
 * | nothing | generation 0 is rebuilt from the pack; `console.initialised` with `state.found: false` |
 * | a chain whose generation 0 is this pack's set | the newest generation is loaded and put in force |
 * | a chain whose generation 0 is **another** officer's or another origin set | the chain is archived under `superseded/`, generation 0 is rebuilt, `state.restored` with `reason: pack.superseded` |
 * | bytes it cannot open, or a chain with a broken link | **the node refuses to start** |
 *
 * The third row is the out-of-band officer's emergency path and the only path
 * that discards applied state; the fourth is the no-degraded-mode rule.
 *
 * A deployment whose pack names no identity provider has no state at all: the
 * set in force is the pack's, the generation is 0, nothing is sealed and nothing
 * is signed by this node. That is every deployment before stage 2, and keeping it
 * exactly as it was is what keeps the recording stand valid (§7.4).
 */
@Injectable()
export class OrganizationStateService implements OnModuleInit {
  readonly #log = new Logger(OrganizationStateService.name);
  #anchor: PolicySet | null = null;
  #anchorEntities: EntityStore | null = null;
  #inForce: GenerationInForce | null = null;
  #records: SignedRecord[] = [];
  #actors = new Map<string, PrivateActor>();
  #reasons = new Map<number, string>();
  #found = false;
  readonly #slotsByGeneration = new Map<number, readonly BoundarySlot[]>();
  /**
   * Everything `attachReceipt` has to re-seal a generation with, kept per
   * generation rather than read off whatever is in force at the time.
   *
   * Identical today, because applies are serialised — but a re-seal that read the
   * summaries off `inForce` would be reading them off a *later* generation the
   * moment that stops being true, and the summaries are inside the hashed AST: the
   * officer's own reading of the rule would silently become somebody else's.
   */
  readonly #generations = new Map<
    number,
    { files: ReadonlyMap<string, Buffer>; summaries: Readonly<Record<string, string>>; reason?: string }
  >();

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(SigningKeyService) private readonly keys: SigningKeyService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  async onModuleInit(): Promise<void> {
    // The signing key and the ledger first, explicitly, rather than through
    // Nest's hook order: three services need each other's start-up to have
    // happened and the container does not order `@Global()` providers by their
    // dependency graph. Both are idempotent.
    await this.keys.ensure();
    await this.ledger.ensure();

    const { organization, policyDirectory, officer } = this.config;
    // The anchor, loaded exactly as a node has always loaded it: a node refuses
    // to start on a missing or invalid officer signature, on a file manifest that
    // does not describe the files on disk, or on a meaning hash that is not the
    // meaning of the policies it read.
    const anchor = await verifyPolicySet(await loadPolicySet({ organization, directory: policyDirectory }), officer);
    this.#anchor = anchor;
    this.#anchorEntities = await loadEntityStore(policyDirectory);

    const sealed = this.keys.sealed;
    if (sealed === null || !this.keys.durable) {
      // No identity provider: no applied state, no signing key, and the set in
      // force is the officer's own. ADR-009's product, unchanged.
      this.#inForce = {
        generation: 0,
        durable: false,
        set: anchor,
        entities: this.#anchorEntities,
        slots: compiledSlotsOf({ set: anchor, entities: this.#anchorEntities.entities as CedarEntities }),
        summaries: summariesOf(anchor),
      };
      return;
    }

    await this.#load(sealed, anchor);
  }

  /** The policy set and entity store the engine is built on, with its generation. */
  get inForce(): GenerationInForce {
    if (this.#inForce === null) throw new Error('the applied state was read before it was opened');
    return this.#inForce;
  }

  /** The pack's officer-signed set, which is generation 0 and the chain's anchor. */
  get anchor(): PolicySet {
    if (this.#anchor === null) throw new Error('the anchor set was read before it was loaded');
    return this.#anchor;
  }

  get durable(): boolean {
    return this.#inForce?.durable === true;
  }

  /** Every record of the chain, generation 0 first. */
  get records(): readonly SignedRecord[] {
    return this.#records;
  }

  /**
   * The shape the console may edit within — the **anchor's**, never the set in
   * force's (ADR-010 Q19).
   *
   * The anchor's, because that is what the officer signed: the class catalogue
   * the sentence may widen back into is the one in the pack, so narrowing the
   * classes and widening them again is lossless and still bounded by a signature.
   * `undefined` for a boundary written outside the shapes the sentence has slots
   * for, and the console then shows it read-only.
   */
  get shape(): BoundaryShape | undefined {
    if (this.#anchor === null || this.#anchorEntities === null) return undefined;
    return boundaryShapeOf({ set: this.#anchor, entities: this.#anchorEntities.entities as CedarEntities });
  }

  /**
   * The change history the console draws, newest first (§2.6).
   *
   * The published half of every entry comes from the chain; the display name and
   * the reason come from this node's private store and are served to the console
   * and to nothing else.
   */
  history(): BoundaryChange[] {
    const entries: BoundaryChange[] = [];
    for (const [index, signed] of this.#records.entries()) {
      const previous = this.#records[index - 1]?.record;
      entries.push({
        generation: signed.record.generation,
        at: signed.record.at,
        policyHash: signed.record.policyHash,
        ...(signed.record.previousHash === undefined ? {} : { previousHash: signed.record.previousHash }),
        signerKid: signed.record.signerKid,
        ...(signed.record.actor === undefined ? {} : { actor: signed.record.actor }),
        ...optional('appliedBy', this.#actors.get(signed.record.actor?.subjectHash ?? '')?.displayName),
        ...(signed.record.reasonHash === undefined ? {} : { reasonHash: signed.record.reasonHash }),
        ...optional('reason', this.#reasons.get(signed.record.generation)),
        ...(signed.record.receiptSpanId === undefined ? {} : { receiptSpanId: signed.record.receiptSpanId }),
        diff: diffOf(this.#slotsAt(previous?.generation), this.#slotsAt(signed.record.generation)),
      });
    }
    return entries.reverse();
  }

  /** The display name of whoever applied the set in force, from the private store. */
  get appliedBy(): string | undefined {
    const newest = this.#records.at(-1)?.record;
    return this.#actors.get(newest?.actor?.subjectHash ?? '')?.displayName;
  }

  /**
   * Append a generation: the compiled, signed set and the record that links it to
   * the one before it.
   *
   * Written to the claim **before** the engine is switched by the caller, because
   * a set that is in force and not on the claim would come back as the previous
   * one after a restart — a boundary that tightened and then quietly widened
   * again. The reverse order costs nothing: a generation on the claim that the
   * caller then fails to switch to is loaded at the next start, which is the set
   * the officer asked for.
   *
   * The record carries no receipt span id yet, and {@link attachReceipt} is what
   * fills it in. That order is ADR-010 §2.2's "the receipt is written only for a
   * set that is in force": the span is emitted after this returns, so a sealed
   * write that fails leaves the previous set in force and **no** published receipt
   * for a change that did not happen.
   */
  async append(args: {
    files: ReadonlyMap<string, Buffer>;
    set: PolicySet;
    entities: EntityStore;
    slots: readonly BoundarySlot[];
    summaries: Readonly<Record<string, string>>;
    record: Omit<
      AppliedRecord,
      'version' | 'organization' | 'generation' | 'previousHash' | 'policyHash' | 'policyVersion' | 'signerKid'
    >;
    /** The officer's own words, kept in the private store and never published. */
    reason?: string;
    /** The display name off the token, kept in the private store (§3.3). */
    displayName?: string;
    /** The access token that authorized it, for the organization's auditor (§3.3). */
    token?: string;
  }): Promise<{ generation: number; signed: SignedRecord }> {
    const sealed = this.#sealed();
    const previous = this.inForce;
    const generation = previous.generation + 1;

    const record = appliedRecordSchema.parse({
      version: '1',
      organization: this.config.organization,
      generation,
      policyHash: args.set.hash,
      previousHash: previous.set.hash,
      policyVersion: args.set.manifest.version,
      signerKid: args.set.signerKid,
      ...args.record,
    } satisfies AppliedRecord);
    const signed = signedRecordSchema.parse({
      record,
      signature: await this.keys.sign(jcs(record as unknown as JsonValue)),
    });

    await sealed.put(appliedPath(generation), generation, {
      generation,
      files: Object.fromEntries([...args.files].map(([name, bytes]) => [name, bytes.toString('base64')])),
      signed,
      slots: [...args.slots],
      summaries: { ...args.summaries },
      reason: args.reason,
    } satisfies StoredGeneration);

    if (args.token !== undefined && record.actor?.tokenJti !== undefined) {
      await this.#putToken(sealed, record.actor.tokenJti, generation, args.token);
    }
    if (args.displayName !== undefined && record.actor !== undefined) {
      await this.#rememberActor(sealed, record.actor.subjectHash, args.displayName);
    }

    this.#records.push(signed);
    this.#generations.set(generation, {
      files: new Map(args.files),
      summaries: { ...args.summaries },
      reason: args.reason,
    });
    // The sentence this generation is, so the change history can say what moved
    // between it and the one before it. Kept here as well as on a load, because a
    // generation applied in this process is never re-read off the volume.
    this.#slotsByGeneration.set(generation, [...args.slots]);
    if (args.reason !== undefined) this.#reasons.set(generation, args.reason);
    this.#inForce = {
      generation,
      durable: true,
      set: args.set,
      entities: args.entities,
      slots: [...args.slots],
      summaries: { ...args.summaries },
    };
    await this.ledger.publish(this.#records);
    return { generation, signed };
  }

  /**
   * Name the receipt a generation was emitted as, once it has been.
   *
   * Re-signs and re-seals the same slot: the record is the signed half of a
   * receipt, so a record that names the span is a record whose signature covers
   * the link. A failure here leaves the generation in force with a record that
   * names no span — the ledger still carries the span, and the console's "this
   * change is receipt `<span id>`" is the one thing missing, which is the right
   * thing to lose if anything has to be lost.
   */
  async attachReceipt(generation: number, receiptSpanId: string): Promise<SignedRecord> {
    const index = this.#records.findIndex((entry) => entry.record.generation === generation);
    const existing = this.#records[index];
    const stored = this.#generations.get(generation);
    if (existing === undefined || stored === undefined) {
      throw new Error(`generation ${generation} is not one this process appended`);
    }

    const record = appliedRecordSchema.parse({ ...existing.record, receiptSpanId });
    const signed = signedRecordSchema.parse({
      record,
      signature: await this.keys.sign(jcs(record as unknown as JsonValue)),
    });
    await this.#sealed().put(appliedPath(generation), generation, {
      generation,
      files: Object.fromEntries([...stored.files].map(([name, bytes]) => [name, bytes.toString('base64')])),
      signed,
      slots: [...(this.#slotsByGeneration.get(generation) ?? [])],
      summaries: { ...stored.summaries },
      reason: stored.reason,
    } satisfies StoredGeneration);

    this.#records[index] = signed;
    await this.ledger.publish(this.#records);
    return signed;
  }

  /**
   * Whether a token has already authorized this very change, and that change is
   * still the one in force (§6, replay row).
   *
   * The compare-and-swap on the base hash is what stops a replay that would
   * matter; this is what stops a retried request being recorded twice, or — which
   * is worse — answered with a 409 that tells a client its change did not happen
   * when it did.
   *
   * "And still in force" is the part that is easy to leave out. Without it an
   * officer who moved the floor 10 → 15 → 20 and then back to 15 inside one
   * token's five minutes would have the last change swallowed as a retry of the
   * first: nothing would apply, and the answer would report the older generation
   * as a success. A retry is a request whose effect is already the present state;
   * anything else is a change and goes through the compare-and-swap.
   */
  alreadyApplied(args: { tokenJti?: string; policyHash: string }): SignedRecord | undefined {
    if (args.tokenJti === undefined) return undefined;
    const newest = this.#records.at(-1);
    if (newest?.record.policyHash !== args.policyHash) return undefined;
    return newest.record.actor?.tokenJti === args.tokenJti ? newest : undefined;
  }

  /** The access token a generation was authorized by, for the organization's auditor. */
  async tokenOf(jti: string, generation: number): Promise<string | undefined> {
    const sealed = this.keys.sealed;
    if (sealed === null) return undefined;
    const stored = await sealed.get<{ token: string }>(tokenPath(jti), generation);
    return stored?.token;
  }

  /** Remember the display name a token carried. Console only; never published. */
  async rememberActor(subjectHash: string, displayName: string | undefined): Promise<void> {
    const sealed = this.keys.sealed;
    if (sealed === null || displayName === undefined) return;
    await this.#rememberActor(sealed, subjectHash, displayName);
  }

  #slotsAt(generation: number | undefined): readonly BoundarySlot[] | undefined {
    if (generation === undefined) return undefined;
    return this.#slotsByGeneration.get(generation);
  }

  async #rememberActor(sealed: SealedState, subjectHash: string, displayName: string): Promise<void> {
    const known = this.#actors.get(subjectHash);
    if (known?.displayName === displayName) return;
    this.#actors.set(subjectHash, { displayName });
    await sealed.put(ACTORS_PATH, 0, Object.fromEntries(this.#actors));
  }

  async #putToken(sealed: SealedState, jti: string, generation: number, token: string): Promise<void> {
    if (!/^[A-Za-z0-9._:-]{1,120}$/.test(jti)) {
      /* The `jti` becomes a file name, so a token whose provider spells it with
         anything else is not filed. Said out loud rather than dropped: the chain
         still records the change and `actor.token_hash` still identifies the token,
         so what is missing is the token itself, and whoever later finds one
         generation with no token beside it is owed the reason here rather than a
         gap. (Nothing reads the store yet — `tokenOf` is what §3.7's
         `export?includePrivate=true` will serve, and that endpoint is not this
         stage's. It is written now because the token exists now and will not
         later.) */
      this.#log.warn(
        `generation ${generation} was authorized by a token whose jti is not a file name; it is recorded in the chain and the token itself is not kept`,
      );
      return;
    }
    await sealed.put(tokenPath(jti), generation, { token });
  }

  #sealed(): SealedState {
    const sealed = this.keys.sealed;
    if (sealed === null) {
      throw new Error('this deployment holds no applied state: its pack names no identity provider');
    }
    return sealed;
  }

  /**
   * Read the chain off the claim, or build generation 0 from the pack.
   *
   * Every signature is re-checked here and nothing is taken on the strength of
   * having been written by this deployment: a volume is outside the TEE, and the
   * sealed envelope proves only that whoever wrote it held the state key.
   */
  async #load(sealed: SealedState, anchor: PolicySet): Promise<void> {
    await sealed.ensure(`${STATE_VERSION}/applied`);
    const generations = (await sealed.list(`${STATE_VERSION}/applied`))
      .map((name) => Number(name.replace(/\.json$/, '')))
      .filter((value) => Number.isInteger(value) && value >= 0)
      .sort((left, right) => left - right);

    if (generations.length === 0) {
      await this.#bootstrap(sealed, anchor, 'state.absent');
      return;
    }

    const stored: StoredGeneration[] = [];
    for (const [index, generation] of generations.entries()) {
      if (generation !== index) {
        throw new Error(
          `the state volume holds generation ${generation} where generation ${index} should be: the chain has a hole in it and the node will not start on it`,
        );
      }
      const entry = await sealed.get<StoredGeneration>(appliedPath(generation), generation);
      if (entry === undefined) {
        throw new Error(`generation ${generation} is listed on the state volume and will not open`);
      }
      stored.push(entry);
    }

    const origin = stored[0] as StoredGeneration;
    // The pack is the anchor. A pack re-signed with a different officer key or a
    // different origin set is a deliberate reset by the organization and wins.
    if (origin.signed.record.policyHash !== anchor.hash || origin.signed.record.signerKid !== anchor.signerKid) {
      this.#log.warn(
        `the pack this deployment was mounted with is not the one generation 0 on the state volume was built from; archiving the applied chain and re-anchoring`,
      );
      await this.#archive(sealed, generations);
      await this.#bootstrap(sealed, anchor, 'pack.superseded');
      return;
    }

    let previousHash: string | undefined;
    let inForce: GenerationInForce | null = null;
    for (const entry of stored) {
      const { record } = entry.signed;
      if (record.previousHash !== previousHash) {
        throw new Error(
          `generation ${record.generation} on the state volume follows ${String(record.previousHash)} where generation ${record.generation - 1} means ${String(previousHash)}: the chain is broken and the node will not start on it`,
        );
      }
      await this.#verifyRecord(entry.signed);
      inForce = await this.#materialise(entry, anchor);
      previousHash = record.policyHash;
      this.#records.push(entry.signed);
      this.#slotsByGeneration.set(record.generation, entry.slots);
      if (entry.reason !== undefined) this.#reasons.set(record.generation, entry.reason);
    }

    if (inForce === null) throw new Error('the state volume holds no generation this node could put in force');
    this.#inForce = inForce;
    this.#found = true;
    this.#actors = new Map(Object.entries((await sealed.get<Record<string, PrivateActor>>(ACTORS_PATH, 0)) ?? {}));
    await this.ledger.publish(this.#records);
    this.#log.log(
      `loaded generation ${inForce.generation} of ${this.config.organization} from the state volume (${inForce.set.hash}, signed by ${inForce.set.signerKid})`,
    );
  }

  /**
   * Move a chain the officer superseded under `superseded/<timestamp>/`.
   *
   * A move and never a delete: it is still what the node ran, and the one path
   * that takes applied state out of force should leave it where somebody can
   * read it. Each generation is re-sealed under its new path, because the
   * envelope's additional authenticated data binds the path — see
   * `SealedState.reseal`.
   */
  async #archive(sealed: SealedState, generations: readonly number[]): Promise<void> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const generation of generations) {
      await sealed.reseal(appliedPath(generation), `superseded/${stamp}/${generation}.json`, generation);
    }
    this.#log.warn(`the applied chain of ${this.config.organization} was archived under superseded/${stamp}`);
  }

  /** Whether this start found applied state. `console.initialised` reports it. */
  get found(): boolean {
    return this.#found;
  }

  /**
   * Generation 0 from the pack: the officer-signed set, verbatim.
   *
   * The bytes are the mounted set's own, so the chain's origin is the document
   * the officer signed and not a re-rendering of it — `verifyPolicySet` against
   * the pack's officer key has to keep holding over it years later.
   */
  async #bootstrap(sealed: SealedState, anchor: PolicySet, reason: 'state.absent' | 'pack.superseded'): Promise<void> {
    const files = new Map<string, Buffer>();
    for (const name of anchor.files.list()) {
      const bytes = anchor.files.read(name);
      if (bytes !== undefined) files.set(name, bytes);
    }

    const slots = compiledSlotsOf({
      set: anchor,
      entities: (this.#anchorEntities as EntityStore).entities as CedarEntities,
    });
    const record = appliedRecordSchema.parse({
      version: '1',
      organization: this.config.organization,
      name: reason === 'state.absent' ? SPAN.consoleInitialised : SPAN.stateRestored,
      generation: 0,
      at: new Date().toISOString(),
      policyHash: anchor.hash,
      policyVersion: anchor.manifest.version,
      signerKid: anchor.signerKid,
      reason,
    } satisfies AppliedRecord);
    const signed = signedRecordSchema.parse({
      record,
      signature: await this.keys.sign(jcs(record as unknown as JsonValue)),
    });

    await sealed.put(appliedPath(0), 0, {
      generation: 0,
      files: Object.fromEntries([...files].map(([name, bytes]) => [name, bytes.toString('base64')])),
      signed,
      slots,
      summaries: summariesOf(anchor),
    } satisfies StoredGeneration);

    this.#records = [signed];
    this.#slotsByGeneration.set(0, slots);
    this.#inForce = {
      generation: 0,
      durable: true,
      set: anchor,
      entities: this.#anchorEntities as EntityStore,
      slots,
      summaries: summariesOf(anchor),
    };
    await this.ledger.publish(this.#records);

    // The receipt goes into the ledger, which is where every organization-level
    // receipt is filed (§3.8). `state.found` is served rather than inferred: a
    // first start, a listing version move and a VM boot all look the same from
    // inside the Pod, and a reader is owed the fact that nothing was found.
    const spanId = this.ledger.emit({
      name: reason === 'state.absent' ? SPAN.consoleInitialised : SPAN.stateRestored,
      attributes: {
        'policy.hash': anchor.hash,
        'policy.version': anchor.manifest.version,
        'policy.signer_kid': anchor.signerKid,
        'change.generation': 0,
        'state.found': false,
        ...(reason === 'pack.superseded' ? { reason } : {}),
      },
    });
    this.#log.log(
      `generation 0 of ${this.config.organization} was rebuilt from the pack (${reason}); receipt ${spanId}`,
    );
  }

  /** Re-load a stored generation's policy set through the loader and verify it. */
  async #materialise(entry: StoredGeneration, anchor: PolicySet): Promise<GenerationInForce> {
    const generation = entry.signed.record.generation;
    const files = new Map(Object.entries(entry.files).map(([name, encoded]) => [name, Buffer.from(encoded, 'base64')]));
    const label = `generation ${generation} of ${this.config.organization}`;
    const unverified = await loadPolicySetFiles({
      organization: this.config.organization,
      files: inMemoryPolicySet(files, label),
    });
    if (unverified.hash !== entry.signed.record.policyHash) {
      throw new Error(
        `${label} on the state volume means ${unverified.hash} and its record names ${entry.signed.record.policyHash}`,
      );
    }

    const signerKid = entry.signed.record.signerKid;
    const key =
      generation === 0
        ? { kid: anchor.signerKid, jwk: this.config.officer.jwk }
        : signingJwkOf(this.keys, signerKid, label);
    const set = await verifyPolicySet(unverified, key);

    const entities = await buildStore(
      JSON.parse((files.get(POLICY_SET_FILE.entities) as Buffer).toString('utf8')) as CedarEntities,
    );
    return { generation, durable: true, set, entities, slots: entry.slots, summaries: entry.summaries };
  }

  /**
   * A record's own signature, against the signing key its JWS header names.
   *
   * Two different keys are in play and conflating them is the mistake worth
   * naming: `record.signerKid` is the key that signed the **policy set** of that
   * generation — the officer's at generation 0 — while the record itself is
   * always signed by this node's organization signing key, current or retired.
   * The header is what says which, and `verifierFor` resolves it across both.
   */
  async #verifyRecord(signed: SignedRecord): Promise<void> {
    const label = `the record of generation ${signed.record.generation}`;
    let header: { kid?: string };
    try {
      header = JSON.parse(Buffer.from(signed.signature.split('.')[0] ?? '', 'base64url').toString('utf8')) as {
        kid?: string;
      };
    } catch {
      throw new Error(`${label} does not carry a readable JWS header`);
    }
    const verifier = header.kid === undefined ? undefined : this.keys.verifierFor(header.kid);
    if (verifier === undefined) {
      throw new Error(
        `${label} is signed by ${String(header.kid)}, a signing key this node neither holds nor has retired`,
      );
    }
    try {
      const verified = await compactVerify(signed.signature, verifier, { algorithms: ['ES256'] });
      if (new TextDecoder().decode(verified.payload) !== jcs(signed.record as unknown as JsonValue)) {
        throw new Error('the signature covers another record');
      }
    } catch (cause) {
      throw new Error(`${label} does not verify: ${messageOf(cause)}`);
    }
  }
}

/** What the engine is built on, and where it came from. */
export interface GenerationInForce {
  readonly generation: number;
  /** `false` on a deployment with no state volume: the pack's set, as always. */
  readonly durable: boolean;
  readonly set: PolicySet;
  readonly entities: EntityStore;
  readonly slots: readonly BoundarySlot[];
  readonly summaries: Readonly<Record<string, string>>;
}

interface StoredGeneration {
  generation: number;
  /** The policy set's files, base64 inside the sealed envelope. */
  files: Record<string, string>;
  signed: SignedRecord;
  slots: BoundarySlot[];
  summaries: Record<string, string>;
  /** The officer's own words. Published as a hash and never as text. */
  reason?: string;
}

interface PrivateActor {
  displayName: string;
}

const ACTORS_PATH = `${STATE_VERSION}/private/actors.json`;

function appliedPath(generation: number): string {
  return `${STATE_VERSION}/applied/${generation}.json`;
}

function tokenPath(jti: string): string {
  return `${STATE_VERSION}/private/tokens/${jti}.json`;
}

export function summariesOf(set: PolicySet): Record<string, string> {
  return Object.fromEntries(set.policies.map((policy) => [policy.id, policy.summary]));
}

/**
 * What moved between two sentences, slot by slot.
 *
 * The console renders "<what moved: minimum 10 → 15>" from this, and a reader of
 * a change history reads the slot ids and the two values rather than a diff of
 * Cedar text: the Cedar is beside it on the same screen.
 */
export function diffOf(
  before: readonly BoundarySlot[] | undefined,
  after: readonly BoundarySlot[] | undefined,
): { id: string; from?: string; to?: string }[] {
  if (before === undefined || after === undefined) return [];
  const ids = [...new Set([...before.map((slot) => slot.id), ...after.map((slot) => slot.id)])];
  const moved: { id: string; from?: string; to?: string }[] = [];
  for (const id of ids) {
    const from = before.find((slot) => slot.id === id)?.value;
    const to = after.find((slot) => slot.id === id)?.value;
    if (from === to) continue;
    moved.push({ id, ...optional('from', from), ...optional('to', to) });
  }
  return moved;
}

function signingJwkOf(
  keys: SigningKeyService,
  kid: string,
  label: string,
): { kid: string; jwk: Record<string, unknown> } {
  if (keys.kid === kid) return { kid, jwk: keys.key.publicJwk as Record<string, unknown> };
  const retired = keys.retired.find((entry) => entry.kid === kid);
  if (retired !== undefined) return { kid, jwk: retired.publicJwk as Record<string, unknown> };
  throw new Error(`${label} is signed by ${kid}, a signing key this node neither holds nor has retired`);
}

function optional<K extends string, V>(key: K, value: V | undefined): Record<K, V> | Record<string, never> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
