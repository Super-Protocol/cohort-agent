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
import type {
  AppliedRecord,
  BoundaryChange,
  BoundarySlot,
  ExportedGeneration,
  ExportedPrivateStore,
  ImportedSource,
  SettingsChange,
  SettingsDocument,
  SettingsSection,
  SignedRecord,
  SignedSettings,
} from '@cohort-agent/schemas';
import {
  appliedRecordSchema,
  exportedGenerationSchema,
  settingsDocumentSchema,
  signedRecordSchema,
  signedSettingsSchema,
} from '@cohort-agent/schemas';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { compactVerify } from 'jose';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { LedgerService } from './ledger.service.js';
import { type SealedState, SealedStateError } from './sealed-state.js';
import { SigningKeyService, STATE_VERSION } from './signing-key.service.js';

/**
 * The screen the officer was looking at is not the boundary in force (409).
 *
 * Thrown by {@link OrganizationStateService.append}, inside the lock, because the
 * counter and the generation it guards are this object's: a caller that checked
 * them and then awaited a signature would be checking a value another append
 * could move before it wrote.
 *
 * It names the **generation** in force, which is what the compare-and-swap is
 * keyed on since SUP-1414: a classes-only apply moves the entity set and leaves
 * the meaning hash exactly where it was, so a hash is not an identity of the set
 * in force and a screen told to re-read against one would be told that nothing
 * had moved. The hash travels beside it because that is what a reader lines the
 * 409 up with the ledger by — the same two values `StaleTrust` carries.
 */
export class StaleBoundary extends Error {
  constructor(
    readonly currentGeneration: number,
    readonly currentHash: string,
  ) {
    super(
      `the boundary has moved since this screen was drawn; it is now generation ${currentGeneration}, ${currentHash}`,
    );
    this.name = 'StaleBoundary';
  }
}

/**
 * The screen a settings or peers change was drawn against is not the generation
 * in force (409).
 *
 * The same rule one step out: the generation counter is one counter for the whole
 * organization, so a settings screen drawn before somebody else's boundary apply
 * is as stale as one drawn before another settings change (ADR-010 §3.3).
 */
export class StaleGeneration extends Error {
  constructor(readonly currentGeneration: number) {
    super(`this organization is at generation ${currentGeneration}, which is not the one this change was drawn from`);
    this.name = 'StaleGeneration';
  }
}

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
 * Generation 0 **is the pack**, always: the officer-signed policy set, its signed
 * entity store and the trust section the deployment was mounted with. Every later
 * generation is a set the node compiled and signed on an officer's authorized
 * request, linked to the one before it by `previousHash`. The chain is what makes a signing-key
 * signature worth anything — a set signed by the signing key with no chain behind
 * it is not a set this node ever ran, and `verify` says so (§2.4).
 *
 * ## What a start does
 *
 * | The claim holds | What happens |
 * |---|---|
 * | nothing | generation 0 is rebuilt from the pack; `console.initialised` with `state.found: false` |
 * | a chain whose generation 0 is this pack's set | the newest generation is loaded and put in force |
 * | a chain whose generation 0 is **another** officer's, another origin set or another signed entity store | the chain is archived under `superseded/`, generation 0 is rebuilt, `state.restored` with `reason: pack.superseded` |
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
  /**
   * The generations whose own `applied/<g>.json` slot carries a policy set, so
   * {@link attachReceipt} re-seals the slot it was actually written as.
   *
   * Recorded rather than derived from `policyHash !== previousHash`, which is a
   * good approximation and not the fact: an import (§3.7) writes the archive's own
   * bytes at a generation whose meaning hash can equal the one already in force —
   * the same sentence, signed by the source deployment's key — and a re-seal that
   * inferred "no files" from the two equal hashes would drop the document the
   * record names its `signerKid` for.
   */
  readonly #storedSet = new Set<number>();
  /**
   * The settings document in force, carried forward across generations that did
   * not move it (ADR-010 §3.3).
   *
   * `null` until {@link adoptSettings} hands over generation 0's, which is
   * derived from the pack by `SettingsService`: the pack is the anchor for the
   * settings exactly as it is for the boundary, and this service does not know
   * how to read a pack.
   */
  /** One append at a time — see {@link OrganizationStateService.#serialise}. */
  #appending: Promise<unknown> = Promise.resolve();
  #settings: SettingsDocument | null = null;
  /**
   * The policy set files of the generation in force.
   *
   * Kept because a settings generation carries no set of its own: the boundary
   * did not move, so `applied/<g>.json` stores no files and the one before it is
   * what a reload materialises. Without this the re-seal in
   * {@link attachReceipt} would have to go back to the volume for bytes it just
   * wrote.
   */
  #filesInForce: ReadonlyMap<string, Buffer> = new Map();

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

  /**
   * The display name behind one `actor.subject_hash`, from the private store.
   *
   * One store of names for the whole node and not one per chain: the people who
   * authorize a boundary change and a peers change are the same people, and the
   * name is read off the same token. Served to the console's own history screens
   * and to nothing else — a published record carries the hash alone (§2.3).
   */
  displayNameOf(subjectHash: string): string | undefined {
    return this.#actors.get(subjectHash)?.displayName;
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
   * **Serialised, and the compare-and-swap is inside the lock** — see
   * {@link OrganizationStateService.#serialise}. The set is compiled by
   * {@link AppendBoundary.build}, which this calls with the generation it has
   * decided, because the generation is in the manifest's own `version`: a set
   * compiled against a predicted generation and written at another one would
   * carry a version naming a generation it is not.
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
  async append(args: AppendBoundary): Promise<AppendedBoundary> {
    return await this.#serialise(async () => {
      const sealed = this.#sealed();

      /* The replay guard, under the lock with everything else. A client whose
         first attempt timed out after the generation landed sends the same body
         with the same token, and the base it names has moved precisely *because*
         that attempt succeeded — so it is answered with what it did rather than
         with the 409 a genuinely stale screen gets (§6, replay). Nothing is
         written on this path. */
      const duplicate = this.#alreadyApplied(args.replay);
      if (duplicate !== undefined) {
        return { generation: duplicate.record.generation, signed: duplicate, duplicate: true };
      }

      const previous = this.inForce;
      /* The compare-and-swap, keyed on the generation the officer's screen was
         drawn from (§6). Not on the meaning hash: the `classes` slot compiles into
         `entities.json` alone, so a classes-only apply lands a generation whose
         meaning hash equals the one before it — and a hash-keyed guard let a screen
         drawn *before* that apply through, which then reverted it from slots still
         carrying the old catalogue (SUP-1414). */
      if (args.baseGeneration !== previous.generation) {
        throw new StaleBoundary(previous.generation, previous.set.hash);
      }
      const generation = previous.generation + 1;
      const built = await args.build(generation);

      const record = appliedRecordSchema.parse({
        version: '1',
        organization: this.config.organization,
        generation,
        policyHash: built.set.hash,
        previousHash: previous.set.hash,
        policyVersion: built.set.manifest.version,
        signerKid: built.set.signerKid,
        ...args.record,
      } satisfies AppliedRecord);
      const signed = signedRecordSchema.parse({
        record,
        signature: await this.keys.sign(jcs(record as unknown as JsonValue)),
      });

      await sealed.put(appliedPath(generation), generation, {
        generation,
        files: Object.fromEntries([...built.files].map(([name, bytes]) => [name, bytes.toString('base64')])),
        signed,
        slots: [...built.slots],
        summaries: { ...built.summaries },
        reason: args.reason,
        // Carried forward verbatim: a boundary apply moves the set and leaves the
        // settings exactly as they were, and a generation that stored none would
        // make "what was in force here?" a fold backwards over the chain. The
        // document keeps its own `generation` — the one it was applied at — because
        // that is what the settings history is read by.
        ...(this.#settings === null ? {} : { settings: this.#settings }),
      } satisfies StoredGeneration);
      await this.#private(sealed, record, args);

      await this.#commit({
        generation,
        signed,
        files: new Map(built.files),
        slots: [...built.slots],
        summaries: { ...built.summaries },
        reason: args.reason,
        storedSet: true,
        inForce: {
          generation,
          durable: true,
          set: built.set,
          entities: built.entities,
          slots: [...built.slots],
          summaries: { ...built.summaries },
        },
      });
      return { generation, signed, duplicate: false };
    });
  }

  /**
   * The settings document in force, or `null` before one was adopted.
   *
   * `null` is a deployment with no state volume, where there is no settings
   * document at all — the pack's own values are what every reader uses and
   * nothing is signed.
   */
  get settings(): SettingsDocument | null {
    return this.#settings;
  }

  /**
   * Hand over generation 0's settings, derived from the pack.
   *
   * Called once at start by `SettingsService`, which is the only thing that knows
   * how to read a pack into a settings document. It is a hand-over and not a
   * write: generation 0's settings **are** the pack, so there is nothing to seal
   * — the pack is mounted beside the claim and is re-read at every start. Only a
   * generation the console applied is sealed.
   *
   * A document the claim already carries wins and this does nothing, which is the
   * reload path: the chain is the authority on everything after the pack.
   */
  adoptSettings(settings: SettingsDocument): void {
    this.#settings ??= settingsDocumentSchema.parse(settings);
  }

  /**
   * Append a generation that moved the settings and not the boundary
   * (ADR-010 §5.2-5.4).
   *
   * The generation counter is one counter for the whole organization (§3.3), so
   * a settings change takes a generation of its own and links to the one before
   * it by the same `previousHash` the boundary applies link by — which for this
   * record equals its own `policyHash`, because the set did not move. That is the
   * chain saying "at this generation the boundary stood still and something else
   * changed", and it is what keeps `verify` step 5a walking a contiguous chain
   * over an organization that configures more than its Cedar.
   *
   * Two slots are written: the chain record under `applied/<g>.json`, with **no**
   * policy-set files because the set is the previous generation's, and the signed
   * settings document under `settings/<g>.json`, which is what a session bundle
   * archives and a reader checks one signature over.
   *
   * Serialised with every other append and its compare-and-swap is inside that
   * lock: `baseGeneration` is checked against the counter *here*, not by the
   * caller, because one counter that two services move is a counter only its owner
   * can check.
   */
  async appendSettings(args: {
    baseGeneration: number;
    settings: SettingsDocument;
    section: SettingsSection;
    record: AppendedRecordFields;
    reason?: string;
    displayName?: string;
    token?: string;
  }): Promise<{ generation: number; signed: SignedRecord; document: SignedSettings }> {
    return await this.#serialise(async () => {
      const sealed = this.#sealed();
      const previous = this.inForce;
      if (args.baseGeneration !== previous.generation) throw new StaleGeneration(previous.generation);
      const generation = previous.generation + 1;

      const settings = settingsDocumentSchema.parse({ ...args.settings, generation } satisfies SettingsDocument);
      const document = signedSettingsSchema.parse({
        settings,
        signature: await this.keys.sign(jcs(settings as unknown as JsonValue)),
      } satisfies SignedSettings);

      const record = appliedRecordSchema.parse({
        version: '1',
        organization: this.config.organization,
        generation,
        // The set did not move, so the two hashes are the same hash. Written out
        // rather than left absent: `previousHash` is what the chain is walked by,
        // and a record missing it would read as a second generation 0.
        policyHash: previous.set.hash,
        previousHash: previous.set.hash,
        policyVersion: previous.set.manifest.version,
        signerKid: previous.set.signerKid,
        settingsSection: args.section,
        ...args.record,
      } satisfies AppliedRecord);
      const signed = signedRecordSchema.parse({
        record,
        signature: await this.keys.sign(jcs(record as unknown as JsonValue)),
      });

      // The settings document first: a chain record naming a generation whose
      // settings slot is missing would be a record of a change nobody can read,
      // where the reverse order leaves a document no record points at — which the
      // next start ignores, because the chain is what it walks.
      await sealed.put(settingsPath(generation), generation, document);
      await sealed.put(appliedPath(generation), generation, {
        generation,
        signed,
        slots: [...previous.slots],
        summaries: { ...previous.summaries },
        reason: args.reason,
        settings,
      } satisfies StoredGeneration);
      await this.#private(sealed, record, args);

      await this.#commit({
        generation,
        signed,
        files: this.#filesInForce,
        slots: [...previous.slots],
        summaries: { ...previous.summaries },
        reason: args.reason,
        settings,
        inForce: { ...previous, generation },
      });
      return { generation, signed, document };
    });
  }

  /**
   * Append a generation that retired the signing key (ADR-010 §5.5).
   *
   * A rotation moves neither the boundary nor the settings, and it is still a
   * generation: the succession has to be *in* the chain, between the records the
   * old key signed and the records the new one will, or a reader resolving a
   * signer across retired keys would have nothing saying when the list changed.
   *
   * The record carries two signatures — see {@link signedRecordSchema} — and the
   * caller supplies them, because this service holds no key: `SigningKeyService`
   * is what generates the successor and signs with both halves while it still
   * has them.
   *
   * **The record is written before the new key is in force**, which is the order
   * a failure has to be loud in: a key committed first and a record that never
   * landed is a node whose succession nothing records, and whose every existing
   * record still verifies against the retired key — so it would start cleanly on a
   * key no document introduces. The reverse leaves a record naming a key the
   * volume does not hold, which {@link #verifyRecord} refuses at the next start.
   */
  async appendRotation(args: {
    record: Omit<AppendedRecordFields, 'receiptSpanId'>;
    /**
     * Emit the receipt and answer the span id, before the record is signed.
     *
     * The reverse of the order every other append uses, and the reason is the
     * counter-signature: the retiring key's private half is gone the moment it is
     * retired, so a rotation record cannot be re-signed to name its span
     * afterwards the way {@link attachReceipt} re-signs a boundary generation.
     * The span id is therefore in the record before either signature is made, and
     * the record is signed exactly once.
     */
    receipt: (generation: number) => string;
    /**
     * Sign the record with both keys and answer how to put the new one in force.
     *
     * Two steps rather than one because of the order above: `commit` is called
     * only after the record is on the claim, so a failed seal leaves the retiring
     * key still in force and the chain unchanged.
     */
    sign: (canonical: string) => Promise<RotationSignatures>;
    reason?: string;
    displayName?: string;
    token?: string;
  }): Promise<{ generation: number; signed: SignedRecord }> {
    return await this.#serialise(async () => {
      const sealed = this.#sealed();
      const previous = this.inForce;
      const generation = previous.generation + 1;

      const record = appliedRecordSchema.parse({
        version: '1',
        organization: this.config.organization,
        generation,
        policyHash: previous.set.hash,
        previousHash: previous.set.hash,
        policyVersion: previous.set.manifest.version,
        signerKid: previous.set.signerKid,
        receiptSpanId: args.receipt(generation),
        ...args.record,
      } satisfies AppliedRecord);
      const rotation = await args.sign(jcs(record as unknown as JsonValue));
      const signed = signedRecordSchema.parse({
        record,
        signature: rotation.signature,
        previousSignature: rotation.previousSignature,
      });

      await sealed.put(appliedPath(generation), generation, {
        generation,
        signed,
        slots: [...previous.slots],
        summaries: { ...previous.summaries },
        reason: args.reason,
        ...(this.#settings === null ? {} : { settings: this.#settings }),
      } satisfies StoredGeneration);
      // Only now is the successor in force and the old key retired. A failure
      // here leaves a record on the claim naming a key `keys.json` does not hold,
      // which the next start refuses — which is the point.
      await rotation.commit();
      await this.#private(sealed, record, args);

      await this.#commit({
        generation,
        signed,
        files: this.#filesInForce,
        slots: [...previous.slots],
        summaries: { ...previous.summaries },
        reason: args.reason,
        inForce: { ...previous, generation },
      });
      return { generation, signed };
    });
  }

  /**
   * Append the newest generation of an import as a generation of this chain
   * (ADR-010 §3.7).
   *
   * **The imported set is not recompiled and not re-signed.** Its own files cross
   * verbatim and the record names the archive's `policyHash`, `policyVersion` and
   * `signerKid` — the signing key of the source deployment, which the caller has
   * adopted as a retired key of this node before calling. That is what makes
   * "documents the adopted keys signed still verify" true rather than asserted:
   * the bytes on this claim are the bytes the source signed, `#materialise`
   * re-checks that signature at every later start, and `signingJwkOf` resolves
   * the `kid` because the key is in `keys.json`.
   *
   * Re-signing would have been easier and would have thrown the proof away: a set
   * this node signed is a set this node applied, and an import is the one change
   * where that is not what happened.
   *
   * The link is this node's own. `previousHash` is the set in force **here**, not
   * the archive's second-newest, so the chain stays one contiguous chain that
   * `verify` step 5a walks — the import is a generation of this deployment's
   * history that happens to carry somebody else's document, not a splice of two
   * chains.
   *
   * The settings are re-stamped at the new generation and signed by the key in
   * force, unlike the set. A settings document is this node's own state and its
   * `generation` is what `#verifiedSettings` looks the slot up by; carrying the
   * source's number across would file it at a generation this claim may already
   * hold. What the import preserves there is the **values**, which is what the
   * organization is getting back.
   *
   * Serialised with every other append, and the compare-and-swap is the caller's
   * `baseGeneration` checked inside the lock — the same counter a boundary apply,
   * a settings apply and a peers apply move (§3.3).
   */
  async appendImport(args: {
    baseGeneration: number;
    /** The archive's newest set, already verified against the key it names. */
    imported: {
      files: ReadonlyMap<string, Buffer>;
      set: PolicySet;
      entities: EntityStore;
      slots: readonly BoundarySlot[];
      summaries: Readonly<Record<string, string>>;
    };
    /** The settings the archive carried at its newest generation, where it carried any. */
    settings?: SettingsDocument;
    source: ImportedSource;
    record: AppendedRecordFields;
    reason?: string;
    displayName?: string;
    token?: string;
  }): Promise<{ generation: number; signed: SignedRecord; document?: SignedSettings }> {
    return await this.#serialise(async () => {
      const sealed = this.#sealed();
      const previous = this.inForce;
      if (args.baseGeneration !== previous.generation) throw new StaleGeneration(previous.generation);
      const generation = previous.generation + 1;
      const { imported } = args;

      const record = appliedRecordSchema.parse({
        version: '1',
        organization: this.config.organization,
        generation,
        policyHash: imported.set.hash,
        previousHash: previous.set.hash,
        policyVersion: imported.set.manifest.version,
        // The source deployment's key, adopted as retired here. The one record in
        // the chain whose `signerKid` is a key this node has never signed with.
        signerKid: imported.set.signerKid,
        importedFrom: args.source,
        ...args.record,
      } satisfies AppliedRecord);
      const signed = signedRecordSchema.parse({
        record,
        signature: await this.keys.sign(jcs(record as unknown as JsonValue)),
      });

      // The settings document first, for the reason `appendSettings` writes it
      // first: a chain record naming a generation whose settings slot is missing
      // would be a record of a change nobody can read.
      let document: SignedSettings | undefined;
      let settings: SettingsDocument | undefined;
      if (args.settings !== undefined) {
        settings = settingsDocumentSchema.parse({ ...args.settings, generation } satisfies SettingsDocument);
        document = signedSettingsSchema.parse({
          settings,
          signature: await this.keys.sign(jcs(settings as unknown as JsonValue)),
        } satisfies SignedSettings);
        await sealed.put(settingsPath(generation), generation, document);
      }

      await sealed.put(appliedPath(generation), generation, {
        generation,
        files: Object.fromEntries([...imported.files].map(([name, bytes]) => [name, bytes.toString('base64')])),
        signed,
        slots: [...imported.slots],
        summaries: { ...imported.summaries },
        reason: args.reason,
        ...(settings === undefined ? {} : { settings }),
      } satisfies StoredGeneration);
      await this.#private(sealed, record, args);

      await this.#commit({
        generation,
        signed,
        files: new Map(imported.files),
        slots: [...imported.slots],
        summaries: { ...imported.summaries },
        reason: args.reason,
        storedSet: true,
        ...(settings === undefined ? {} : { settings }),
        inForce: {
          generation,
          durable: true,
          set: imported.set,
          entities: imported.entities,
          slots: [...imported.slots],
          summaries: { ...imported.summaries },
        },
      });
      return { generation, signed, ...(document === undefined ? {} : { document }) };
    });
  }

  /**
   * Every generation of the boundary chain, as an archive carries it
   * (ADR-010 §3.7).
   *
   * Read **off the claim** and not out of this object's bookkeeping. A start that
   * loaded a chain fills `#records` and the slot maps and deliberately does not
   * re-materialise every generation's files, so an export built from memory would
   * be an export of whatever this process happened to apply — complete on a node
   * that has been running since generation 0 and silently thin on one that
   * restarted. The claim is the authority and this re-reads it.
   *
   * The signed `settings/<g>.json` travels beside the document for the
   * generations that moved the settings, so a reader of the archive checks one
   * signature over it rather than trusting the copy inside the generation slot.
   *
   * The officer's own words are the one field gated on `includePrivate`: a reason
   * is free text a person wrote, which is why the chain publishes its hash and
   * never it (§2.3).
   */
  async exportGenerations(options: { includePrivate: boolean }): Promise<ExportedGeneration[]> {
    const sealed = this.#sealed();
    const exported: ExportedGeneration[] = [];
    for (const signed of this.#records) {
      const generation = signed.record.generation;
      const stored = await sealed.get<StoredGeneration>(appliedPath(generation), generation);
      if (stored === undefined) {
        throw new Error(`generation ${generation} is in this chain and the state volume will not open it`);
      }
      const settings = stored.settings;
      const signedSettings =
        settings === undefined || settings.generation === 0
          ? undefined
          : await sealed.get<SignedSettings>(settingsPath(settings.generation), settings.generation);
      exported.push(
        exportedGenerationSchema.parse({
          generation,
          signed: stored.signed,
          ...(stored.files === undefined ? {} : { files: stored.files }),
          slots: stored.slots,
          summaries: stored.summaries,
          ...(settings === undefined ? {} : { settings }),
          ...(signedSettings === undefined ? {} : { signedSettings }),
          ...(options.includePrivate && stored.reason !== undefined ? { reason: stored.reason } : {}),
        } satisfies ExportedGeneration),
      );
    }
    return exported;
  }

  /**
   * The private store: the display names, and the tokens that authorized each
   * generation (ADR-010 §3.3, §3.7).
   *
   * Only ever reached through `?includePrivate=true`. The tokens are found by
   * walking the chain rather than by listing the directory, because what pairs a
   * token with a generation is the record that names its `jti`: the store is
   * keyed on the pair ({@link tokenPath}), and one token authorizes every change
   * of a console session, so a `jti` read off a file name says nothing about
   * which generations it authorized.
   *
   * A `jti` the chain names and the store does not hold is skipped and not an
   * error: `#putToken` declines a `jti` that is not a file name and says so, and
   * an archive is not the place to turn that into a failed export.
   */
  async exportPrivateStore(): Promise<Pick<ExportedPrivateStore, 'actors' | 'tokens'>> {
    const tokens: ExportedPrivateStore['tokens'] = [];
    for (const signed of this.#records) {
      const { generation, actor } = signed.record;
      if (actor?.tokenJti === undefined) continue;
      const token = await this.tokenOf(actor.tokenJti, generation);
      if (token === undefined) continue;
      tokens.push({ jti: actor.tokenJti, generation, token });
    }
    return {
      actors: Object.fromEntries([...this.#actors].map(([subjectHash, entry]) => [subjectHash, { ...entry }])),
      tokens,
    };
  }

  /**
   * Put a private store back after an import (ADR-010 §3.7).
   *
   * The display names are what the change history draws `appliedBy` from, and an
   * import that recovered the chain and not the names would hand the officer a
   * history of subject hashes — the published half of their own records, which is
   * the half they already had. The tokens go back under the generation they
   * authorized, which is the pairing the envelope binds.
   *
   * Merged and never replaced: this node has a private store of its own, and an
   * archive is older than it by construction. A name this node already knows wins,
   * because it was read off a token this deployment verified.
   */
  async importPrivateStore(store: ExportedPrivateStore): Promise<void> {
    const sealed = this.#sealed();
    for (const [subjectHash, actor] of Object.entries(store.actors)) {
      if (this.#actors.has(subjectHash)) continue;
      await this.#rememberActor(sealed, subjectHash, actor.displayName);
    }
    for (const entry of store.tokens) {
      await this.#putToken(sealed, entry.jti, entry.generation, entry.token);
    }
  }

  /**
   * Re-load one generation of an archive through the loader, and verify it
   * against the key the archive says signed it (ADR-010 §3.7).
   *
   * The same routine a start uses on the claim ({@link #materialise}), reached
   * from the import path so there is **one** way a stored policy set becomes a
   * loaded one. A second copy of it would be a second answer to "is this the set
   * the record names", and the import's whole job is to ask that question.
   *
   * `officer` is the pack's officer key at generation 0 and a signing key
   * otherwise, and the caller supplies both: an archive's generation 0 is checked
   * against **this** node's officer, which is where an archive another officer
   * signed is refused.
   */
  async materialiseImported(args: {
    generation: number;
    policyHash: string;
    files: ReadonlyMap<string, Buffer>;
    key: { kid: string; jwk: Record<string, unknown> };
    slots: readonly BoundarySlot[];
    summaries: Readonly<Record<string, string>>;
  }): Promise<GenerationInForce> {
    return await this.#load1(`generation ${args.generation} of the imported archive`, args);
  }

  /**
   * The public half of a signing key this node holds or has retired, for
   * verifying a policy set it signed.
   *
   * Exported for the import, which has to resolve the `kid` of every set an
   * archive carries after its keys have been adopted — and which must resolve it
   * through the same list a later start will, rather than against the archive's
   * own copy. An archive that agreed only with itself would prove nothing.
   */
  signingKeyFor(kid: string, label: string): { kid: string; jwk: Record<string, unknown> } {
    return signingJwkOf(this.keys, kid, label);
  }

  /** The pack's officer key, as `verifyPolicySet` takes it. */
  get officerKey(): { kid: string; jwk: Record<string, unknown> } {
    return { kid: this.config.officer.kid, jwk: this.config.officer.jwk as Record<string, unknown> };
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
   *
   * On the same lock as the appends: it rewrites a slot one of them wrote, and a
   * re-seal that interleaved with the next append would publish a chain from
   * halfway through this one.
   */
  async attachReceipt(generation: number, receiptSpanId: string): Promise<SignedRecord> {
    return await this.#serialise(async () => {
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
        // Re-signed by the key in force and not by the retired one, so a rotation
        // whose receipt span is attached afterwards keeps both halves of its
        // succession rather than losing the proof that the old key authorized it.
        ...(existing.previousSignature === undefined ? {} : { previousSignature: existing.previousSignature }),
      });
      await this.#sealed().put(appliedPath(generation), generation, {
        generation,
        // Absent on a generation whose slot carries no set of its own: the files
        // are the previous generation's, and writing this one's copy of them back
        // would turn a settings change into a second archived set on every
        // re-seal. Read off what the append actually wrote — see {@link #storedSet}.
        ...(this.#storedSet.has(generation)
          ? { files: Object.fromEntries([...stored.files].map(([name, bytes]) => [name, bytes.toString('base64')])) }
          : {}),
        signed,
        slots: [...(this.#slotsByGeneration.get(generation) ?? [])],
        summaries: { ...stored.summaries },
        reason: stored.reason,
        ...(this.#settings === null ? {} : { settings: this.#settings }),
      } satisfies StoredGeneration);

      this.#records[index] = signed;
      await this.ledger.publish(this.#records);
      return signed;
    });
  }

  /**
   * The settings change history the console draws, newest first.
   *
   * Only the generations that moved the settings: a boundary apply is on the
   * boundary screen's history and a reader of the settings screen is owed the
   * changes to the thing they are looking at. The section comes off the record
   * rather than off the span, because the span's key dies with its process.
   */
  settingsHistory(): SettingsChange[] {
    const entries: SettingsChange[] = [];
    for (const signed of this.#records) {
      const { record } = signed;
      if (record.name !== SPAN.settingsApplied || record.settingsSection === undefined) continue;
      entries.push({
        generation: record.generation,
        section: record.settingsSection,
        at: record.at,
        ...(record.actor === undefined ? {} : { actor: record.actor }),
        ...optional('appliedBy', this.#actors.get(record.actor?.subjectHash ?? '')?.displayName),
        ...(record.reasonHash === undefined ? {} : { reasonHash: record.reasonHash }),
        ...optional('reason', this.#reasons.get(record.generation)),
        ...(record.receiptSpanId === undefined ? {} : { receiptSpanId: record.receiptSpanId }),
      });
    }
    return entries.reverse();
  }

  /**
   * One append at a time, across every service that moves the counter.
   *
   * This is the lock, and it is **here** rather than in the apply services
   * because this object owns the generation counter. `BoundaryApplyService` and
   * `SettingsApplyService` each used to hold one of their own, which made two
   * applies of the same kind safe and two of different kinds not: both read
   * `inForce`, both awaited a signature, and both wrote `applied/<N+1>.json` —
   * the second over the first, leaving two records at one generation and the
   * counter one short. Nothing refused it; `verify` step 5a would have found it at
   * the next reader.
   *
   * A promise chain is enough: an append is one signature and two sealed writes,
   * there is one officer, and a queue of two is a correct outcome for both. The
   * compare-and-swap runs inside, so the second of the two is told the counter
   * moved rather than writing over the first.
   */
  async #serialise<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#appending.then(work, work);
    this.#appending = run.catch(() => undefined);
    return await run;
  }

  /**
   * Everything an append does to this process's own view, once the claim has it.
   *
   * One place, so the lock above has one body to protect and a new kind of
   * generation cannot be added with half the bookkeeping. Nothing here can fail
   * except the ledger publish, which is the last thing and is derived state.
   */
  async #commit(args: {
    generation: number;
    signed: SignedRecord;
    files: ReadonlyMap<string, Buffer>;
    slots: readonly BoundarySlot[];
    summaries: Readonly<Record<string, string>>;
    reason?: string;
    settings?: SettingsDocument;
    /** Whether this generation's own slot carries the policy set — see {@link #storedSet}. */
    storedSet?: boolean;
    inForce: GenerationInForce;
  }): Promise<void> {
    this.#records.push(args.signed);
    this.#generations.set(args.generation, {
      files: args.files,
      summaries: { ...args.summaries },
      reason: args.reason,
    });
    if (args.storedSet === true) this.#storedSet.add(args.generation);
    this.#filesInForce = args.files;
    // The sentence this generation is, so the change history can say what moved
    // between it and the one before it. Kept here as well as on a load, because a
    // generation applied in this process is never re-read off the volume.
    this.#slotsByGeneration.set(args.generation, [...args.slots]);
    if (args.reason !== undefined) this.#reasons.set(args.generation, args.reason);
    if (args.settings !== undefined) this.#settings = args.settings;
    this.#inForce = args.inForce;
    await this.ledger.publish(this.#records);
  }

  /** The private store's half of an append: the token and the display name (§3.3). */
  async #private(
    sealed: SealedState,
    record: AppliedRecord,
    args: { token?: string; displayName?: string },
  ): Promise<void> {
    if (args.token !== undefined && record.actor?.tokenJti !== undefined) {
      await this.#putToken(sealed, record.actor.tokenJti, record.generation, args.token);
    }
    if (args.displayName !== undefined && record.actor !== undefined) {
      await this.#rememberActor(sealed, record.actor.subjectHash, args.displayName);
    }
  }

  /**
   * Whether a token has already authorized this very change, and that change is
   * still the one in force (§6, replay row).
   *
   * The compare-and-swap on the base generation is what stops a replay that would
   * matter; this is what stops a retried request being recorded twice, or — which
   * is worse — answered with a 409 that tells a client its change did not happen
   * when it did. Read **inside** the lock, before the compare-and-swap, because a
   * retry and a stale screen send the same base and only this tells them apart.
   *
   * "And still in force" is the part that is easy to leave out. Without it an
   * officer who moved the floor 10 → 15 → 20 and then back to 15 inside one
   * token's five minutes would have the last change swallowed as a retry of the
   * first: nothing would apply, and the answer would report the older generation
   * as a success. A retry is a request whose effect is already the present state;
   * anything else is a change and goes through the compare-and-swap.
   *
   * What "the present state" is, is the **pair** — the meaning hash and the entity
   * set's hash — and not the meaning hash alone. The `classes` slot compiles into
   * `entities.json`, so two different narrowings of the catalogue produce two
   * generations with one meaning hash between them: keyed on the hash, the second
   * narrowing an officer made inside one token's five minutes was answered as a
   * duplicate of the first, nothing was written and the answer reported the
   * earlier generation as a success (SUP-1414). The pair is read off what is in
   * force rather than off the newest record, because a record carries the meaning
   * hash alone and the entity set in force is this object's own.
   */
  #alreadyApplied(
    replay: { tokenJti?: string; policyHash: string; entitiesHash: string } | undefined,
  ): SignedRecord | undefined {
    if (replay?.tokenJti === undefined) return undefined;
    const newest = this.#records.at(-1);
    if (newest?.record.actor?.tokenJti !== replay.tokenJti) return undefined;
    const inForce = this.inForce;
    return inForce.set.hash === replay.policyHash && inForce.entities.hash === replay.entitiesHash ? newest : undefined;
  }

  /**
   * The access token a generation was authorized by, for the organization's
   * auditor.
   *
   * Two paths, because the store used to file a token under its `jti` alone and
   * the organizations on the stand have files there still: the current name
   * carries the generation ({@link tokenPath}), and where it holds nothing the
   * older name is tried under the same pairing. An envelope that will not open
   * under it is one the collision this fixes already overwrote — the token itself
   * is gone and no later read can bring it back — so it is said out loud and
   * skipped, exactly as a `jti` the store never filed is (SUP-1445). The chain
   * still records the change and `actor.token_hash` still identifies the token;
   * refusing the whole archive over one unrecoverable entry is the failure this
   * issue was.
   */
  async tokenOf(jti: string, generation: number): Promise<string | undefined> {
    const sealed = this.keys.sealed;
    if (sealed === null) return undefined;
    const stored = await sealed.get<{ token: string }>(tokenPath(jti, generation), generation);
    if (stored !== undefined) return stored.token;

    try {
      return (await sealed.get<{ token: string }>(legacyTokenPath(jti), generation))?.token;
    } catch (cause) {
      if (!(cause instanceof SealedStateError)) throw cause;
      this.#log.warn(
        `the token that authorized generation ${generation} was filed under its jti alone and a later change of the same token sealed over it; the generation keeps its record and its token hash, and the token itself is not in the archive (SUP-1445)`,
      );
      return undefined;
    }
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
         gap — which is what `tokenOf` hands the archive for such a generation. */
      this.#log.warn(
        `generation ${generation} was authorized by a token whose jti is not a file name; it is recorded in the chain and the token itself is not kept`,
      );
      return;
    }
    await sealed.put(tokenPath(jti, generation), generation, { token });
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
    if (
      origin.signed.record.policyHash !== anchor.hash ||
      origin.signed.record.signerKid !== anchor.signerKid ||
      !(await this.#originEntitiesAreTheAnchors(origin))
    ) {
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
      // A generation with no files of its own did not move the boundary: the set
      // in force stays the one the previous generation materialised, and the
      // record's own `policyHash` is checked against it rather than taken on
      // trust — a settings generation whose record named another set would be a
      // chain whose link says the boundary moved and whose state says it did not.
      inForce =
        entry.files === undefined
          ? carriedForward(inForce, record.generation, record.policyHash)
          : await this.#materialise(entry, anchor);
      previousHash = record.policyHash;
      this.#records.push(entry.signed);
      this.#slotsByGeneration.set(record.generation, entry.slots);
      if (entry.reason !== undefined) this.#reasons.set(record.generation, entry.reason);
      if (entry.settings !== undefined) {
        this.#settings = await this.#verifiedSettings(sealed, entry);
      }
    }

    if (inForce === null) throw new Error('the state volume holds no generation this node could put in force');
    this.#inForce = inForce;
    this.#filesInForce = filesOf(inForce.set);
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

  /**
   * Whether generation 0 on the claim was built from **this** pack's entity store
   * (SUP-1428, from the stand repair on SUP-1417).
   *
   * The meaning hash and the officer kid answer the question for the policies and
   * for who signed them, and for a long time that was taken to be the whole of
   * "is this the same origin". It is not: `entities.json` is under the officer's
   * signature and outside the meaning hash, so a pack re-signed with a corrected
   * entity store was not a superseded anchor — it reached no engine at all on a
   * node with durable state, because generation 0 was rebuilt from the claim's own
   * copy. The five stand nodes each needed one no-op apply to pick up their
   * corrected stores, and that workaround is what this retires.
   *
   * What counts as a change is what the officer still signs: the organizations,
   * the datasets and the attribute classes. The derived agents are not in this
   * file and never make an origin new — which is the whole point of deriving them,
   * and why approving a version survives a restart with nothing re-anchored.
   *
   * A generation 0 carrying no readable entity store is treated as **not** this
   * pack's and re-anchors: generation 0 always stores the set's files, so bytes
   * that will not parse are not a chain this node wrote, and the alternative is
   * keeping an origin nothing can be compared against.
   */
  async #originEntitiesAreTheAnchors(origin: StoredGeneration): Promise<boolean> {
    const encoded = origin.files?.[POLICY_SET_FILE.entities];
    if (encoded === undefined) return false;
    try {
      const entities = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as CedarEntities;
      return (await buildStore(entities)).hash === (this.#anchorEntities as EntityStore).hash;
    } catch {
      return false;
    }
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
    this.#filesInForce = files;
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
    const files = new Map(
      Object.entries(entry.files ?? {}).map(([name, encoded]) => [name, Buffer.from(encoded, 'base64')]),
    );
    const label = `generation ${generation} of ${this.config.organization} on the state volume`;
    return await this.#load1(label, {
      generation,
      policyHash: entry.signed.record.policyHash,
      files,
      key: setKeyOf({
        config: this.config,
        anchor,
        generation,
        signerKid: entry.signed.record.signerKid,
        keys: this.keys,
        label,
      }),
      slots: entry.slots,
      summaries: entry.summaries,
    });
  }

  /**
   * Load a policy set out of stored bytes, hold it to the hash its record names,
   * and verify its signature with the key given.
   *
   * The one routine, reached from the claim ({@link #materialise}) and from an
   * import ({@link materialiseImported}). A second copy of it would be a second
   * answer to "is this the set the record names", which is the only question
   * either path is asking.
   */
  async #load1(
    label: string,
    args: {
      generation: number;
      policyHash: string;
      files: ReadonlyMap<string, Buffer>;
      key: { kid: string; jwk: Record<string, unknown> };
      slots: readonly BoundarySlot[];
      summaries: Readonly<Record<string, string>>;
    },
  ): Promise<GenerationInForce> {
    const unverified = await loadPolicySetFiles({
      organization: this.config.organization,
      files: inMemoryPolicySet(new Map(args.files), label),
    });
    if (unverified.hash !== args.policyHash) {
      throw new Error(`${label} means ${unverified.hash} and its record names ${args.policyHash}`);
    }
    const set = await verifyPolicySet(unverified, args.key);
    const entities = await buildStore(
      JSON.parse((args.files.get(POLICY_SET_FILE.entities) as Buffer).toString('utf8')) as CedarEntities,
    );
    return {
      generation: args.generation,
      durable: true,
      set,
      entities,
      slots: args.slots,
      summaries: args.summaries,
    };
  }

  /**
   * The settings document of a generation, with its own signature re-checked.
   *
   * The envelope proves only that whoever wrote it held the state key, which a
   * host operator with the Secret would too; what makes a settings document this
   * node's is the organization signing key over its canonical form. A generation
   * whose `settings/<g>.json` is missing or does not verify is a refusal to start,
   * the same no-degraded-mode rule as a broken chain — the alternative would be a
   * node running on a model endpoint or a dataset nobody signed.
   */
  async #verifiedSettings(sealed: SealedState, entry: StoredGeneration): Promise<SettingsDocument> {
    const generation = entry.signed.record.generation;
    const settings = settingsDocumentSchema.parse(entry.settings);
    // Generation 0's settings are the pack's own and are signed by nothing: the
    // pack carries the officer's signature over the values they came from and is
    // re-read at every start, so there is no second document to check.
    if (settings.generation === 0) return settings;

    const document = await sealed.get<SignedSettings>(settingsPath(settings.generation), settings.generation);
    if (document === undefined) {
      throw new Error(
        `generation ${generation} carries settings applied at generation ${settings.generation} and settings/${settings.generation}.json is not on the state volume`,
      );
    }
    const parsed = signedSettingsSchema.parse(document);
    if (jcs(parsed.settings as unknown as JsonValue) !== jcs(settings as unknown as JsonValue)) {
      throw new Error(
        `the settings of generation ${generation} are not the ones settings/${settings.generation}.json holds`,
      );
    }
    await this.#verifySignature(
      `the settings document of generation ${settings.generation}`,
      parsed.signature,
      jcs(parsed.settings as unknown as JsonValue),
    );
    return parsed.settings;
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
    const canonical = jcs(signed.record as unknown as JsonValue);
    await this.#verifySignature(label, signed.signature, canonical);

    // A rotation carries the retiring key's signature as well, and both halves
    // have to hold: the new key proves possession and the old one proves that
    // whoever held it authorized being succeeded (§5.5). A `key.rotated` record
    // with one signature is a succession nobody authorized, which is exactly what
    // a host operator who reached the volume would write.
    if (signed.record.name === SPAN.keyRotated) {
      if (signed.previousSignature === undefined) {
        throw new Error(`${label} retires a signing key and carries no signature from the key it retires`);
      }
      const retiring = await this.#verifySignature(
        `${label}, by the key it retires`,
        signed.previousSignature,
        canonical,
      );
      if (retiring !== signed.record.previousKid) {
        throw new Error(
          `${label} names ${String(signed.record.previousKid)} as the key it retires and is counter-signed by ${retiring}`,
        );
      }
    }
  }

  /**
   * One detached signature by a signing key this node holds or has retired, and
   * the key id it was made with.
   *
   * `record.signerKid` is the key that signed the **policy set** of a generation —
   * the officer's at generation 0 — while a record and a settings document are
   * always signed by this node's organization signing key, current or retired.
   * The JWS header is what says which, and `verifierFor` resolves it across both.
   */
  async #verifySignature(label: string, signature: string, canonical: string): Promise<string> {
    let header: { kid?: string };
    try {
      header = JSON.parse(Buffer.from(signature.split('.')[0] ?? '', 'base64url').toString('utf8')) as {
        kid?: string;
      };
    } catch {
      throw new Error(`${label} does not carry a readable JWS header`);
    }
    const verifier = header.kid === undefined ? undefined : this.keys.verifierFor(header.kid);
    if (verifier === undefined || header.kid === undefined) {
      throw new Error(
        `${label} is signed by ${String(header.kid)}, a signing key this node neither holds nor has retired`,
      );
    }
    try {
      const verified = await compactVerify(signature, verifier, { algorithms: ['ES256'] });
      if (new TextDecoder().decode(verified.payload) !== canonical) {
        throw new Error('the signature covers another document');
      }
    } catch (cause) {
      throw new Error(`${label} does not verify: ${messageOf(cause)}`);
    }
    return header.kid;
  }
}

/**
 * The fields of a record every append fills in, beside the ones the counter owns.
 *
 * Named once because three appends take it and the list of what
 * `OrganizationStateService` derives — the generation, both hashes, the policy
 * version, the signer — is the thing a caller must not be able to set.
 */
export type AppendedRecordFields = Omit<
  AppliedRecord,
  'version' | 'organization' | 'generation' | 'previousHash' | 'policyHash' | 'policyVersion' | 'signerKid'
>;

/** A boundary generation, as its caller asks for it. */
export interface AppendBoundary {
  /**
   * The compare-and-swap: the generation the officer's screen was drawn from,
   * checked inside the lock against the generation in force.
   */
  baseGeneration: number;
  /**
   * The token and the **pair** a retried request would produce — the meaning hash
   * and the entity set's hash — where the caller has them (§6, replay row). Absent
   * means "treat it as a change".
   */
  replay?: { tokenJti?: string; policyHash: string; entitiesHash: string };
  /**
   * Compile, sign and load the set for **this** generation.
   *
   * Called under the lock with the generation this append has taken, because the
   * generation is in the manifest's own `version`: a set compiled against a
   * predicted generation and written at another one would carry a version naming
   * a generation it is not.
   */
  build: (generation: number) => Promise<{
    files: ReadonlyMap<string, Buffer>;
    set: PolicySet;
    entities: EntityStore;
    slots: readonly BoundarySlot[];
    summaries: Readonly<Record<string, string>>;
  }>;
  record: AppendedRecordFields;
  /** The officer's own words, kept in the private store and never published. */
  reason?: string;
  /** The display name off the token, kept in the private store (§3.3). */
  displayName?: string;
  /** The access token that authorized it, for the organization's auditor (§3.3). */
  token?: string;
}

export interface AppendedBoundary {
  generation: number;
  signed: SignedRecord;
  /**
   * `true` where this was a retry of the generation already in force and nothing
   * was written — the caller answers with what it did rather than with a 409.
   */
  duplicate: boolean;
}

/** What a rotation's signer hands back: both signatures, and how to commit the key. */
export interface RotationSignatures {
  signature: string;
  previousSignature: string;
  /** Retire the old key and put the new one in force. Called after the record lands. */
  commit: () => Promise<void>;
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
  /**
   * The policy set's files, base64 inside the sealed envelope.
   *
   * **Absent on a generation that did not move the boundary** — a settings change
   * or a key rotation (ADR-010 §5). The set in force there is the previous
   * generation's, which a reload materialises once and carries forward, so a copy
   * here would be the same kilobytes under a second hash to keep in step.
   */
  files?: Record<string, string>;
  signed: SignedRecord;
  slots: BoundarySlot[];
  summaries: Record<string, string>;
  /** The officer's own words. Published as a hash and never as text. */
  reason?: string;
  /**
   * The settings in force at this generation (ADR-010 §3.3).
   *
   * Stored at every generation, moved or not, so "what was this run under?" is
   * one read and not a fold backwards over the chain. The signed copy a bundle
   * archives is `settings/<g>.json`; this is the node's own, which the same
   * envelope already covers.
   */
  settings?: SettingsDocument;
}

interface PrivateActor {
  displayName: string;
}

const ACTORS_PATH = `${STATE_VERSION}/private/actors.json`;

function appliedPath(generation: number): string {
  return `${STATE_VERSION}/applied/${generation}.json`;
}

function settingsPath(generation: number): string {
  return `${STATE_VERSION}/settings/${generation}.json`;
}

/**
 * Where the token that authorized a generation is filed (§3.3).
 *
 * **The generation is in the name**, not only in the envelope's additional
 * authenticated data. One access token authorizes every change an officer makes
 * inside its five minutes — the replay guard above exists precisely because it
 * does — so the store holds one entry per *pairing* and not one per token. Filed
 * under the `jti` alone, the second apply of a token's life sealed a new envelope
 * over the first one's file, and the export then found bytes that would not open
 * under the earlier generation and answered 500: every organization that had
 * applied more than one thing could no longer take the archive with the private
 * store, which is the archive the documented procedure asks for before a version
 * move (SUP-1445). {@link trustTokenPath} files the other chain's apart for the
 * same reason between chains.
 */
function tokenPath(jti: string, generation: number): string {
  return `${STATE_VERSION}/private/tokens/${generation}/${jti}.json`;
}

/**
 * Where the store filed a token before the generation was in the name.
 *
 * Read and never written: the deployments on the stand hold these, and for the
 * newest generation a token authorized the file is still the token (SUP-1445).
 */
function legacyTokenPath(jti: string): string {
  return `${STATE_VERSION}/private/tokens/${jti}.json`;
}

/**
 * The set in force at a generation that carries none of its own.
 *
 * A settings change or a rotation leaves the boundary exactly where it was, so
 * the generation moves and nothing else does. The record's own `policyHash` is
 * checked against the set being carried: a record that named a different set
 * would be a link claiming a boundary change the state does not hold, and
 * starting on it would put the console one generation out of step with the
 * engine.
 */
function carriedForward(previous: GenerationInForce | null, generation: number, policyHash: string): GenerationInForce {
  if (previous === null) {
    throw new Error(
      `generation ${generation} on the state volume carries no policy set and nothing before it does either: generation 0 is always the pack's own set`,
    );
  }
  if (previous.set.hash !== policyHash) {
    throw new Error(
      `generation ${generation} carries no policy set of its own and records ${policyHash} where the generation before it means ${previous.set.hash}`,
    );
  }
  return { ...previous, generation };
}

/** A loaded set's own bytes, as the sealed state stores them. */
function filesOf(set: PolicySet): ReadonlyMap<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (const name of set.files.list()) {
    const bytes = set.files.read(name);
    if (bytes !== undefined) files.set(name, bytes);
  }
  return files;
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

/**
 * The key a stored generation's policy set is verified against — the officer's or
 * a signing key's, decided by the `kid` the record names and not by the
 * generation number.
 *
 * **Generation 0 is not the only generation an officer can have signed the set
 * of** (SUP-1404, CTO review of #112). An import writes the archive's newest set
 * verbatim at a generation above 0, and a deployment that configured itself and
 * never edited its boundary — settings, peers, a rotation — has generation 0's
 * own set as the newest set there is. Importing it lands an officer-signed set at
 * generation N, and a selector keyed on `generation === 0` then resolved the
 * officer's `kid` through the signing keys, which it is not one of: the import
 * answered 200 and the next start refused the claim it had just recovered.
 *
 * Deciding on the `kid` is not a weakening. `verifyPolicySet` holds the
 * signature's own JWS header to the key id it is given *and* verifies against
 * that key's public half, so naming the officer here admits only a set the
 * officer really signed; and the record carrying the `kid` is itself signed by
 * this node's signing key, which is what a host operator rewriting the volume
 * does not have.
 */
function setKeyOf(args: {
  config: NodeConfig;
  anchor: PolicySet;
  generation: number;
  signerKid: string;
  keys: SigningKeyService;
  label: string;
}): { kid: string; jwk: Record<string, unknown> } {
  const { anchor, generation, signerKid } = args;
  /* `generation === 0` is kept beside the `kid` test and is not redundant to
     read: generation 0 **is** the pack, and `#load` has already re-anchored a
     chain whose origin names another officer before anything reaches here, so
     this arm says out loud what that comparison guarantees rather than leaving
     the origin's key to be inferred from a `kid` match. */
  if (generation === 0 || signerKid === anchor.signerKid) {
    return { kid: anchor.signerKid, jwk: args.config.officer.jwk as Record<string, unknown> };
  }
  return signingJwkOf(args.keys, signerKid, args.label);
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
