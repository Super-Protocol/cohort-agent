import { type JsonValue, jcs, sha256OfText } from '@cohort-agent/boundary';
import type { PackTrust } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type {
  AppliedTrust,
  ClosedAgreement,
  ExportedPrivateStore,
  ExportedTrustGeneration,
  ImportedRoot,
  PeersApply,
  SignedTrustRecord,
  TrustChange,
  TrustRecord,
} from '@cohort-agent/schemas';
import {
  appliedTrustSchema,
  exportedTrustGenerationSchema,
  signedTrustRecordSchema,
  trustRecordSchema,
} from '@cohort-agent/schemas';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { compactVerify } from 'jose';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { ADMITTED_EXCHANGE_TTL_MS } from '../handshake/admitted-exchange.store.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';
import { LedgerService } from './ledger.service.js';
import { type SealedState, SealedStateError } from './sealed-state.js';
import { SigningKeyService, STATE_VERSION } from './signing-key.service.js';

/**
 * Who may ask this organization anything, and under which version — the applied
 * trust chain (ADR-010 §3.3 and §4.4).
 *
 * The second chain of the sealed state, beside the boundary's
 * ({@link OrganizationStateService}), and deliberately a second one rather than
 * more rows in the first. The two are checked against different documents: a
 * boundary generation is checked against a policy set's meaning hash, a trust
 * generation against the canonical form of a trust section, and `verify` step 5a
 * walks the boundary chain by `previousHash` over policy hashes. A reader handed
 * one merged list would have to decide per entry which document a link is about,
 * which is how a chain stops being a chain.
 *
 * ## Generation 0 is the pack, and stays the anchor
 *
 * The officer-signed `trust` section this deployment was mounted with, verbatim,
 * with the officer's own `trustSignature` on it: the node re-signs nothing it did
 * not change. Every later generation is a section this node signed with the
 * organization signing key on an officer's authorized request, linked to the one
 * before it by `previousHash`. A pack re-signed with a different officer key or a
 * different origin section is a deliberate reset and **wins** — the old chain is
 * archived under `superseded/<timestamp>/` and a new generation 0 is built from
 * the pack, the same rule the boundary chain follows (§3.4).
 *
 * ## What it puts in force
 *
 * One object: `config.trust`. The node's own `PeerVerifier` and every reader of
 * "who are my peers" hold that instance, so a generation is in force the moment
 * {@link TrustStore.replace} returns. The gate holds its own store and **pulls**
 * {@link AppliedTrustService.document} over loopback (§4.4) — nothing is pushed
 * to it and it gains no route.
 *
 * A deployment whose pack names no identity provider has no chain at all: the
 * trust in force is the pack's, the generation is 0, nothing is sealed and
 * nothing is signed by this node. That is every deployment before stage 2.
 */
/**
 * What one generation of this chain changed.
 *
 * The three a peers apply names, plus the root an import pins: the roots are in
 * the same signed section the peers are (ADR-001 item 4), so importing one is a
 * generation of this very chain rather than a side table, and a delta that could
 * not carry it would produce a link whose record says nothing happened.
 */
export type TrustDelta = Pick<PeersApply, 'add' | 'approve' | 'revoke'> & { pinnedRoot?: ImportedRoot };

@Injectable()
export class AppliedTrustService implements OnModuleInit {
  readonly #log = new Logger(AppliedTrustService.name);
  /** The one start, shared by every caller of {@link AppliedTrustService.ensure}. */
  #opened: Promise<void> | null = null;
  #inForce: TrustGenerationInForce | null = null;
  #records: SignedTrustRecord[] = [];
  /**
   * One change to this chain at a time, whoever is making it.
   *
   * The compare-and-swap is over the generation in force, and {@link append} has
   * several awaits between reading it and assigning the next one — so two
   * changes that both read generation N would both pass the swap and both write
   * N+1, over one sealed slot and one published chain. A queue per *service*
   * does not close that: a peers apply and a root import are two services and
   * one chain, which is exactly the pair that used to race (CTO review of
   * SUP-1419). It lives here because this object is the chain.
   *
   * A promise chain is enough — a change is one signature and a handful of
   * writes, there is one officer, and a queue of two is a correct outcome for
   * both.
   */
  #changing: Promise<unknown> = Promise.resolve();
  #reasons = new Map<number, string>();
  #found = false;
  /**
   * The agreements an applied revoke closed, for the document the gate pulls.
   *
   * Kept for the life of this process and no longer, which is exactly as long as
   * it can matter: the gate whose sessions these are is the other container of
   * this Pod and restarts with it, so a closure that outlived the process would
   * name sessions no gate holds. The durable record of *why* they closed is the
   * `session.closed` receipt in the published ledger.
   */
  readonly #closed: { entry: ClosedAgreement; at: number }[] = [];

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(SigningKeyService) private readonly keys: SigningKeyService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
  ) {}

  /**
   * Open the chain, once, whoever asks first.
   *
   * `BoundaryService` asks before it builds its engine, because since SUP-1428 the
   * `Cohort::Agent` entities it evaluates against are derived from the section in
   * force: an engine built while this still held the pack's section would be
   * missing every version an officer has approved since, and every such peer would
   * be refused at the pre-check as an unknown principal. Idempotent for the same
   * reason `SigningKeyService.ensure` is — three services need each other's
   * start-up to have happened and the container does not order `@Global()`
   * providers by their dependency graph.
   */
  async ensure(): Promise<void> {
    this.#opened ??= this.#open();
    await this.#opened;
  }

  async onModuleInit(): Promise<void> {
    await this.ensure();
  }

  async #open(): Promise<void> {
    // Both are idempotent and both are needed before a generation can be read or
    // written: the same reason `OrganizationStateService` calls them explicitly
    // rather than trusting Nest to order two `@Global()` providers.
    await this.keys.ensure();
    await this.ledger.ensure();

    const anchor = await this.#anchorGeneration();
    const sealed = this.keys.sealed;
    if (sealed === null || !this.keys.durable) {
      // No identity provider: the pack's section is in force and this node applies
      // nothing to it. ADR-009's product, unchanged.
      this.#inForce = anchor;
      return;
    }
    await this.#load(sealed, anchor);
    // The generation this session's digest decisions were taken under, archived
    // the moment it is known rather than at export time: a bundle exported from a
    // node that fell over mid-session should still carry what it trusted.
    await this.#archiveInForce();
  }

  /** The trust section in force, with its generation, signature and hash. */
  get inForce(): TrustGenerationInForce {
    if (this.#inForce === null) throw new Error('the applied trust was read before it was opened');
    return this.#inForce;
  }

  get generation(): number {
    return this.inForce.generation;
  }

  /** `true` on a deployment that holds an applied trust chain. */
  get durable(): boolean {
    return this.#inForce?.durable === true;
  }

  /** Whether this start found a chain on the claim. */
  get found(): boolean {
    return this.#found;
  }

  /** Every record of the chain, generation 0 first. */
  get records(): readonly SignedTrustRecord[] {
    return this.#records;
  }

  /**
   * The change history the console draws, newest first.
   *
   * The published half of every entry comes from the chain; the display name and
   * the reason come from this node's private store and are served to the console
   * and to nothing else — a published record carries the opaque subject hash and
   * the hash of the reason, and nothing a person is identified by (§2.3).
   */
  history(displayNameOf: (subjectHash: string) => string | undefined): TrustChange[] {
    return this.#records
      .map((signed) => ({
        generation: signed.record.generation,
        at: signed.record.at,
        trustHash: signed.record.trustHash,
        ...(signed.record.previousHash === undefined ? {} : { previousHash: signed.record.previousHash }),
        signerKid: signed.record.signerKid,
        ...(signed.record.actor === undefined ? {} : { actor: signed.record.actor }),
        ...optional('appliedBy', displayNameOf(signed.record.actor?.subjectHash ?? '')),
        ...(signed.record.reasonHash === undefined ? {} : { reasonHash: signed.record.reasonHash }),
        ...optional('reason', this.#reasons.get(signed.record.generation)),
        ...(signed.record.receiptSpanId === undefined ? {} : { receiptSpanId: signed.record.receiptSpanId }),
        ...(signed.record.added === undefined ? {} : { added: signed.record.added }),
        ...(signed.record.approved === undefined ? {} : { approved: signed.record.approved }),
        ...(signed.record.revoked === undefined ? {} : { revoked: signed.record.revoked }),
        ...(signed.record.pinnedRoot === undefined ? {} : { pinnedRoot: signed.record.pinnedRoot }),
      }))
      .reverse();
  }

  /**
   * The generation that approved the version of this peer that is **still** in
   * force, for the console's "approved by, when" column.
   *
   * The chain read backwards and stopped at the first revoke of that peer, which
   * is the part that is easy to leave out: a search for the newest `approved`
   * record would keep naming the officer who approved a version their colleague
   * has since withdrawn, with a receipt id for a change that is no longer in
   * force. A revoke that names one digest stops the search only for that digest;
   * a revoke of the whole peer stops it outright.
   *
   * The chain backwards rather than a second index: there is one officer and a
   * handful of generations, and an index would be a second answer to a question
   * the chain already answers.
   */
  approvalOf(hostname: string): SignedTrustRecord | undefined {
    // The digests a **later** generation withdrew, collected on the way back: a
    // revoke and the approval it withdraws are two generations, so a walk that
    // only looked for the two inside one record would keep reporting the officer
    // who approved a version their colleague has since taken away.
    const withdrawn = new Set<string>();
    for (const signed of [...this.#records].reverse()) {
      const { approved, added, revoked } = signed.record;
      if (revoked?.hostname === hostname) {
        if (revoked.digest === undefined) return undefined;
        withdrawn.add(revoked.digest.toLowerCase());
      }
      if (approved?.hostname === hostname && !withdrawn.has(approved.digest.toLowerCase())) return signed;
      if (added?.hostname === hostname) return signed;
    }
    return undefined;
  }

  /**
   * The generation that added this peer, where a generation of this console's own
   * did rather than the pack it was mounted with.
   *
   * Separate from {@link approvalOf} because the two answer different questions:
   * which document a peer **came in on** does not change when a version of it is
   * approved, and a page that read the approval for both would relabel a
   * pack-carried peer as applied the first time anybody approved a build for it.
   */
  additionOf(hostname: string): SignedTrustRecord | undefined {
    return this.#records.find((signed) => signed.record.added?.hostname === hostname);
  }

  /**
   * `GET /internal/trust/applied` — what the gate reads instead of the mounted
   * pack (ADR-010 §4.4).
   *
   * The section in force, its signature, the chain behind it and the agreements
   * closed since the previous generation. Parsed on the way out like every other
   * document this node serves: a gate that fails closed on a document it cannot
   * parse deserves a node that never serves one it cannot.
   */
  document(now = Date.now()): AppliedTrust {
    const { generation, trust, trustHash, signature, signerKid } = this.inForce;
    return appliedTrustSchema.parse({
      version: '1',
      organization: this.config.organization,
      generation,
      trust,
      trustHash,
      signature,
      signerKid,
      records: [...this.#records],
      closed: this.#liveClosures(now),
      /* No `satisfies`: `trust` is a `PackTrust`, an interface, and the schema's
         field is a loose object, which infers an index signature an interface
         does not satisfy. The structural check is this `parse` — the one that
         runs in production and not only in the compiler. */
    });
  }

  /**
   * File the generation in force, and the chain behind it, into every session's
   * bundle (SUP-1452).
   *
   * Through {@link SessionRecorders} and not into one bundle, which is the defect
   * this replaced: both writes went to the bootstrap bundle alone, so a session a
   * hello or the console opened **after** an officer applied a generation carried
   * the officer pack's trust section and nothing else. Such a session is admitted
   * or refused by the trust actually in force, and `verify` over it checked the
   * exchange against the pack — which reads a correct refusal as unexplained and a
   * correct admission as a defect of the bundle.
   *
   * Two documents and not one: the section of the generation in force, named after
   * it so a session that saw an apply carries both halves of its own digest
   * decisions, and the chain, which is what tells a reader a generation was in
   * force at all.
   */
  async #archiveInForce(): Promise<void> {
    await this.recorders.recordAppliedTrust(this.document());
    await this.recorders.recordTrustChain(this.#records);
  }

  /** Record what a revoke closed, so the gate drops those sessions on its next read. */
  noteClosed(closed: readonly ClosedAgreement[], now = Date.now()): void {
    for (const entry of closed) this.#closed.push({ entry, at: now });
  }

  /**
   * The closures still worth naming, newest first dropped from the list as they
   * age out.
   *
   * Bounded by the lifetime of the thing they are about: a gate session lives for
   * `ADMITTED_EXCHANGE_TTL_MS` and a closure older than that names a session no
   * gate still holds. Unbounded, this list would be copied into a document the
   * gate pulls roughly once a second for the life of the Pod, and the gate's own
   * "already dropped" set would grow beside it. The durable record of why a
   * session closed is its `session.closed` receipt, which is not in this list.
   */
  #liveClosures(now = Date.now()): ClosedAgreement[] {
    const live = this.#closed.filter((closed) => now - closed.at < ADMITTED_EXCHANGE_TTL_MS);
    if (live.length !== this.#closed.length) this.#closed.splice(0, this.#closed.length, ...live);
    return live.map((closed) => closed.entry);
  }

  /**
   * Run one change to this chain with nothing else changing it.
   *
   * Everything from reading {@link inForce} for the compare-and-swap to the
   * {@link append} that moves it has to be inside `run`: the swap is only a swap
   * if nothing can land between the two.
   */
  async change<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#changing.then(run, run);
    this.#changing = next.catch(() => undefined);
    return await next;
  }

  /**
   * Append a generation: the new trust section, signed, with the record that
   * links it to the one before it.
   *
   * Written to the claim **before** the caller puts it in force, for the reason
   * the boundary chain is: a section in force and not on the claim would come
   * back as the previous one after a restart — a trust list that narrowed and
   * then quietly widened again. The record carries no receipt span id yet;
   * {@link attachReceipt} fills it in, so a published receipt is only ever a
   * receipt of a generation that is on the claim (§2.2).
   */
  async append(args: {
    trust: PackTrust;
    change: TrustDelta;
    record: Pick<TrustRecord, 'name' | 'at' | 'actor' | 'reasonHash' | 'importedFrom'>;
    /** The officer's own words, kept in the private store and never published. */
    reason?: string;
    /** The access token that authorized it, for the organization's auditor (§3.3). */
    token?: string;
  }): Promise<{ generation: number; signed: SignedTrustRecord }> {
    const sealed = this.#sealed();
    const previous = this.inForce;
    const generation = previous.generation + 1;
    const canonical = jcs(args.trust as unknown as JsonValue);
    const trustHash = await sha256OfText(canonical);
    const signature = await this.keys.sign(canonical);
    const signerKid = this.keys.key.kid;

    const record = trustRecordSchema.parse({
      version: '1',
      organization: this.config.organization,
      generation,
      trustHash,
      previousHash: previous.trustHash,
      signerKid,
      ...args.record,
      ...(args.change.add === undefined ? {} : { added: args.change.add }),
      ...(args.change.approve === undefined ? {} : { approved: args.change.approve }),
      ...(args.change.revoke === undefined ? {} : { revoked: args.change.revoke }),
      ...(args.change.pinnedRoot === undefined ? {} : { pinnedRoot: args.change.pinnedRoot }),
    } satisfies TrustRecord);
    const signed = signedTrustRecordSchema.parse({
      record,
      signature: await this.keys.sign(jcs(record as unknown as JsonValue)),
    });

    await sealed.put(trustPath(generation), generation, {
      generation,
      trust: args.trust,
      trustHash,
      signature,
      signerKid,
      signed,
      reason: args.reason,
    } satisfies StoredTrustGeneration);

    if (args.token !== undefined && record.actor?.tokenJti !== undefined) {
      await this.#putToken(sealed, record.actor.tokenJti, generation, args.token);
    }

    this.#records.push(signed);
    if (args.reason !== undefined) this.#reasons.set(generation, args.reason);
    this.#inForce = { generation, durable: true, trust: args.trust, trustHash, signature, signerKid };
    await this.ledger.publishTrust(this.#records);
    return { generation, signed };
  }

  /**
   * Name the receipt a generation was emitted as, once it has been.
   *
   * Re-signs and re-seals the same slot, exactly as the boundary chain does: the
   * record is the signed half of a receipt, so a record that names the span is a
   * record whose signature covers the link.
   */
  async attachReceipt(generation: number, receiptSpanId: string): Promise<SignedTrustRecord> {
    const index = this.#records.findIndex((entry) => entry.record.generation === generation);
    const existing = this.#records[index];
    const inForce = this.inForce;
    if (existing === undefined || inForce.generation !== generation) {
      throw new Error(`trust generation ${generation} is not the one this process just appended`);
    }

    const record = trustRecordSchema.parse({ ...existing.record, receiptSpanId });
    const signed = signedTrustRecordSchema.parse({
      record,
      signature: await this.keys.sign(jcs(record as unknown as JsonValue)),
    });
    await this.#sealed().put(trustPath(generation), generation, {
      generation,
      trust: inForce.trust,
      trustHash: inForce.trustHash,
      signature: inForce.signature,
      signerKid: inForce.signerKid,
      signed,
      reason: this.#reasons.get(generation),
    } satisfies StoredTrustGeneration);

    this.#records[index] = signed;
    await this.ledger.publishTrust(this.#records);
    // Only now, with the span named: the archived document is the one a reader of
    // the ledger can line up with the receipt that applied it.
    await this.#archiveInForce();
    return signed;
  }

  /**
   * Whether a token has already applied this very change, and that change is
   * still the newest generation (§6, replay row).
   *
   * The compare-and-swap on the base generation is what stops a replay that would
   * matter; this is what stops a retried request being recorded twice or — which
   * is worse — answered with a 409 that tells a client its change did not happen
   * when it did. "And still the newest" is the part that is easy to leave out: an
   * officer who revokes a digest and approves it again inside one token's life
   * would otherwise have the second change swallowed as a retry of nothing.
   */
  alreadyApplied(args: { tokenJti?: string; change: TrustDelta }): SignedTrustRecord | undefined {
    if (args.tokenJti === undefined) return undefined;
    const newest = this.#records.at(-1);
    if (newest === undefined || newest.record.actor?.tokenJti !== args.tokenJti) return undefined;
    const recorded = {
      ...(newest.record.added === undefined ? {} : { add: newest.record.added }),
      ...(newest.record.approved === undefined ? {} : { approve: newest.record.approved }),
      ...(newest.record.revoked === undefined ? {} : { revoke: newest.record.revoked }),
      ...(newest.record.pinnedRoot === undefined ? {} : { pinnedRoot: newest.record.pinnedRoot }),
    };
    return jcs(recorded as unknown as JsonValue) === jcs(args.change as unknown as JsonValue) ? newest : undefined;
  }

  /**
   * The access token a generation was authorized by, for the organization's
   * auditor.
   *
   * Two paths, for the reason `OrganizationStateService.tokenOf` has two: the
   * current name carries the generation, the older one did not, and an envelope
   * under the older name that will not open is one a later change of the same
   * token sealed over — unrecoverable, so it is said out loud and skipped rather
   * than failing the archive (SUP-1445).
   */
  async tokenOf(jti: string, generation: number): Promise<string | undefined> {
    const sealed = this.keys.sealed;
    if (sealed === null) return undefined;
    const stored = await sealed.get<{ token: string }>(trustTokenPath(jti, generation), generation);
    if (stored !== undefined) return stored.token;

    try {
      return (await sealed.get<{ token: string }>(legacyTrustTokenPath(jti), generation))?.token;
    } catch (cause) {
      if (!(cause instanceof SealedStateError)) throw cause;
      this.#log.warn(
        `the token that authorized trust generation ${generation} was filed under its jti alone and a later change of the same token sealed over it; the generation keeps its record and its token hash, and the token itself is not in the archive (SUP-1445)`,
      );
      return undefined;
    }
  }

  /**
   * Every generation of the trust chain, as an archive carries it
   * (ADR-010 §3.7).
   *
   * Read off the claim for the reason the boundary chain's export is: a start
   * loads the chain into `#records` and keeps only the section in force, so an
   * export assembled from memory would carry one trust section and a list of
   * records about sections it had dropped.
   */
  async exportGenerations(options: { includePrivate: boolean }): Promise<ExportedTrustGeneration[]> {
    const sealed = this.#sealed();
    const exported: ExportedTrustGeneration[] = [];
    for (const signed of this.#records) {
      const generation = signed.record.generation;
      const stored = await sealed.get<StoredTrustGeneration>(trustPath(generation), generation);
      if (stored === undefined) {
        throw new Error(`trust generation ${generation} is in this chain and the state volume will not open it`);
      }
      exported.push(
        exportedTrustGenerationSchema.parse({
          generation,
          trust: stored.trust,
          trustHash: stored.trustHash,
          signature: stored.signature,
          signerKid: stored.signerKid,
          signed: stored.signed,
          ...(options.includePrivate && stored.reason !== undefined ? { reason: stored.reason } : {}),
          /* No `satisfies`: `trust` is a `PackTrust`, an interface whose fields are
             wider than the schema's loose object, and a second description of it
             here would be one more thing to keep in step. The `parse` is the check. */
        }),
      );
    }
    return exported;
  }

  /**
   * The tokens that authorized a trust change, for `?includePrivate=true`.
   *
   * Walked off the chain rather than listed, for the reason the boundary chain's
   * are: the record is what pairs a `jti` with the generation its envelope is
   * bound to.
   */
  async exportTokens(): Promise<ExportedPrivateStore['trustTokens']> {
    const tokens: ExportedPrivateStore['trustTokens'] = [];
    for (const signed of this.#records) {
      const { generation, actor } = signed.record;
      if (actor?.tokenJti === undefined) continue;
      const token = await this.tokenOf(actor.tokenJti, generation);
      if (token === undefined) continue;
      tokens.push({ jti: actor.tokenJti, generation, token });
    }
    return tokens;
  }

  /** Put the trust half of an imported private store back (ADR-010 §3.7). */
  async importTokens(tokens: ExportedPrivateStore['trustTokens']): Promise<void> {
    const sealed = this.#sealed();
    for (const entry of tokens) {
      await this.#putToken(sealed, entry.jti, entry.generation, entry.token);
    }
  }

  /**
   * The pack's own section: generation 0, as the officer signed it.
   *
   * The hash is taken over the **parsed** section, which is the very object
   * `TrustStore.load` compared the officer's signature against; a hash over a
   * re-assembled copy would be the hash of a second document. The signature is
   * the officer's `trustSignature`, carried through verbatim — the node re-signs
   * nothing it did not change, so generation 0 of this chain is checkable
   * against the officer key alone.
   */
  async #anchorGeneration(): Promise<TrustGenerationInForce> {
    const raw = this.config.packDocument as { trustSignature?: string };
    return {
      generation: 0,
      durable: false,
      trust: this.config.trust.trust,
      trustHash: await this.#anchorHash(),
      signature: String(raw.trustSignature ?? ''),
      signerKid: this.config.officer.kid,
    };
  }

  async #anchorHash(): Promise<string> {
    return await sha256OfText(jcs(this.config.trust.trust as unknown as JsonValue));
  }

  /**
   * Read the chain off the claim, or build generation 0 from the pack.
   *
   * Every signature is re-checked here and nothing is taken on the strength of
   * having been written by this deployment: a volume is outside the TEE, and the
   * sealed envelope proves only that whoever wrote it held the state key.
   */
  async #load(sealed: SealedState, anchor: TrustGenerationInForce): Promise<void> {
    await sealed.ensure(`${STATE_VERSION}/trust`);
    const anchorHash = anchor.trustHash;
    const generations = (await sealed.list(`${STATE_VERSION}/trust`))
      .map((name) => Number(name.replace(/\.json$/, '')))
      .filter((value) => Number.isInteger(value) && value >= 0)
      .sort((left, right) => left - right);

    if (generations.length === 0) {
      await this.#bootstrap(sealed, anchor, anchorHash, 'state.absent');
      return;
    }

    const stored: StoredTrustGeneration[] = [];
    for (const [index, generation] of generations.entries()) {
      if (generation !== index) {
        throw new Error(
          `the state volume holds trust generation ${generation} where generation ${index} should be: the chain has a hole in it and the node will not start on it`,
        );
      }
      const entry = await sealed.get<StoredTrustGeneration>(trustPath(generation), generation);
      if (entry === undefined) {
        throw new Error(`trust generation ${generation} is listed on the state volume and will not open`);
      }
      stored.push(entry);
    }

    const origin = stored[0] as StoredTrustGeneration;
    if (origin.trustHash !== anchorHash || origin.signerKid !== this.config.officer.kid) {
      this.#log.warn(
        `the pack this deployment was mounted with is not the one trust generation 0 on the state volume was built from; archiving the applied trust chain and re-anchoring`,
      );
      await this.#archive(sealed, generations);
      await this.#bootstrap(sealed, anchor, anchorHash, 'pack.superseded');
      return;
    }

    let previousHash: string | undefined;
    for (const entry of stored) {
      const { record } = entry.signed;
      if (record.previousHash !== previousHash) {
        throw new Error(
          `trust generation ${record.generation} on the state volume follows ${String(record.previousHash)} where generation ${record.generation - 1} means ${String(previousHash)}: the chain is broken and the node will not start on it`,
        );
      }
      await this.#verifyGeneration(entry);
      previousHash = record.trustHash;
      this.#records.push(entry.signed);
      if (entry.reason !== undefined) this.#reasons.set(record.generation, entry.reason);
    }

    const newest = stored.at(-1) as StoredTrustGeneration;
    this.#inForce = {
      generation: newest.generation,
      durable: true,
      trust: newest.trust,
      trustHash: newest.trustHash,
      signature: newest.signature,
      signerKid: newest.signerKid,
    };
    this.#found = true;
    // Only now, and only once: the section this node verified is the one its
    // verifier uses. A `replace` before the chain was checked would be a trust
    // list a host operator wrote.
    if (newest.generation > 0) await this.config.trust.replace(newest.trust);
    await this.ledger.publishTrust(this.#records);
    this.#log.log(
      `loaded trust generation ${newest.generation} of ${this.config.organization} from the state volume (${newest.trustHash}, signed by ${newest.signerKid})`,
    );
  }

  /**
   * Generation 0 from the pack: the officer's own section, verbatim, with the
   * officer's own signature on it.
   *
   * No receipt. The organization-level "this start found no applied state" is
   * already one receipt, written once by the boundary chain's own bootstrap
   * (`console.initialised` with `state.found`), and a second span for the same
   * start would be a reader counting two restores where there was one start.
   */
  async #bootstrap(
    sealed: SealedState,
    anchor: TrustGenerationInForce,
    anchorHash: string,
    reason: 'state.absent' | 'pack.superseded',
  ): Promise<void> {
    const record = trustRecordSchema.parse({
      version: '1',
      organization: this.config.organization,
      name: reason === 'state.absent' ? SPAN.consoleInitialised : SPAN.stateRestored,
      generation: 0,
      at: new Date().toISOString(),
      trustHash: anchorHash,
      signerKid: this.config.officer.kid,
      reason,
    } satisfies TrustRecord);
    const signed = signedTrustRecordSchema.parse({
      record,
      signature: await this.keys.sign(jcs(record as unknown as JsonValue)),
    });

    const generation0: StoredTrustGeneration = {
      generation: 0,
      trust: anchor.trust,
      trustHash: anchorHash,
      signature: anchor.signature,
      signerKid: this.config.officer.kid,
      signed,
    };
    await sealed.put(trustPath(0), 0, generation0);

    this.#records = [signed];
    this.#inForce = { ...generation0, durable: true };
    await this.ledger.publishTrust(this.#records);
    this.#log.log(`trust generation 0 of ${this.config.organization} was rebuilt from the pack (${reason})`);
  }

  /** Move a chain the officer superseded under `superseded/<timestamp>/`, never delete it. */
  async #archive(sealed: SealedState, generations: readonly number[]): Promise<void> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const generation of generations) {
      await sealed.reseal(trustPath(generation), `superseded/${stamp}/trust-${generation}.json`, generation);
    }
    this.#log.warn(`the applied trust chain of ${this.config.organization} was archived under superseded/${stamp}`);
  }

  /**
   * One stored generation: its record's signature, and that the section on the
   * claim is the section the record is about.
   *
   * Both halves, because they are two different claims. The signature says a
   * holder of this node's signing key wrote the record; the hash says the record
   * is about the bytes beside it. A volume a host can rewrite needs the second as
   * much as the first — moving a later section under an earlier record is the one
   * edit that leaves every signature intact.
   */
  async #verifyGeneration(entry: StoredTrustGeneration): Promise<void> {
    const label = `the record of trust generation ${entry.generation}`;
    const canonical = jcs(entry.trust as unknown as JsonValue);
    const hash = await sha256OfText(canonical);
    if (hash !== entry.signed.record.trustHash || hash !== entry.trustHash) {
      throw new Error(
        `${label} names ${entry.signed.record.trustHash} and the section beside it canonicalises to ${hash}`,
      );
    }
    if (entry.generation === 0) {
      /* Generation 0 is the officer's, and `#load` has already compared its hash
         with the section the pack carries — which is the comparison that matters:
         a pack whose officer section differs is a re-anchor, not a bad record. */
      await this.#verifyRecordSignature(entry.signed, label);
      return;
    }
    await this.#verifyRecordSignature(entry.signed, label);
    const verifier = this.keys.verifierFor(entry.signerKid);
    if (verifier === undefined) {
      throw new Error(
        `trust generation ${entry.generation} is signed by ${entry.signerKid}, a signing key this node neither holds nor has retired`,
      );
    }
    try {
      const verified = await compactVerify(entry.signature, verifier, { algorithms: ['ES256'] });
      if (new TextDecoder().decode(verified.payload) !== canonical) {
        throw new Error('the signature covers another section');
      }
    } catch (cause) {
      throw new Error(`the applied trust of generation ${entry.generation} does not verify: ${messageOf(cause)}`);
    }
  }

  /**
   * A record's own signature, against the signing key its JWS header names.
   *
   * Two keys are in play and conflating them is the mistake worth naming:
   * `record.signerKid` is the key that signed the trust **section** of that
   * generation — the officer's at generation 0 — while the record itself is always
   * signed by this node's organization signing key, current or retired.
   */
  async #verifyRecordSignature(signed: SignedTrustRecord, label: string): Promise<void> {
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

  async #putToken(sealed: SealedState, jti: string, generation: number, token: string): Promise<void> {
    if (!/^[A-Za-z0-9._:-]{1,120}$/.test(jti)) {
      /* The `jti` becomes a file name, so a token whose provider spells it with
         anything else is not filed. Said out loud rather than dropped: the chain
         still records the change and `actor.token_hash` still identifies the
         token, so what is missing is the token itself. */
      this.#log.warn(
        `trust generation ${generation} was authorized by a token whose jti is not a file name; it is recorded in the chain and the token itself is not kept`,
      );
      return;
    }
    await sealed.put(trustTokenPath(jti, generation), generation, { token });
  }

  #sealed(): SealedState {
    const sealed = this.keys.sealed;
    if (sealed === null) {
      throw new Error('this deployment holds no applied trust: its pack names no identity provider');
    }
    return sealed;
  }
}

export interface TrustGenerationInForce {
  readonly generation: number;
  /** `false` on a deployment with no state volume, where the pack's section is in force. */
  readonly durable: boolean;
  readonly trust: PackTrust;
  /** `sha256/<base64url>` over the canonical form of `trust`. Empty only before a load. */
  readonly trustHash: string;
  /** The officer's `trustSignature` at generation 0, the signing key's after it. */
  readonly signature: string;
  readonly signerKid: string;
}

interface StoredTrustGeneration {
  generation: number;
  trust: PackTrust;
  trustHash: string;
  signature: string;
  signerKid: string;
  signed: SignedTrustRecord;
  reason?: string;
}

function trustPath(generation: number): string {
  return `${STATE_VERSION}/trust/${generation}.json`;
}

/**
 * The tokens that authorized a **trust** change, filed apart from the boundary's
 * and under the generation they authorized.
 *
 * Apart, because the two chains number their generations independently: one
 * access token can authorize a boundary apply and a peers apply inside its five
 * minutes, and one slot would have the second write make the first unreadable
 * (§3.2). Under the generation, because that is the same collision *within* one
 * chain — two peers applies by one token — and filing by `jti` alone let the
 * second seal over the first, which is what made the private archive answer 500
 * on every organization that had applied more than one thing (SUP-1445).
 */
function trustTokenPath(jti: string, generation: number): string {
  return `${STATE_VERSION}/private/trust-tokens/${generation}/${jti}.json`;
}

/** Where this store filed a token before the generation was in the name (SUP-1445). */
function legacyTrustTokenPath(jti: string): string {
  return `${STATE_VERSION}/private/trust-tokens/${jti}.json`;
}

/** A field is present or absent, never present and undefined. */
function optional<K extends string, V>(key: K, value: V | null | undefined): Record<K, V> | Record<string, never> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
