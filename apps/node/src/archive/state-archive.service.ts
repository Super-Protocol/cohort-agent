import { type JsonValue, jcs, sha256OfText, signedAgents } from '@cohort-agent/boundary';
import { type PackTrust, TrustStore } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type {
  ChangeActor,
  ConsoleExport,
  ExportedGeneration,
  ExportedSigningKey,
  ExportedTrustGeneration,
  ImportedSource,
  SetImported,
  SettingsDocument,
  SignedSettings,
} from '@cohort-agent/schemas';
import { consoleExportSchema, setImportedSchema, signedSettingsSchema } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { calculateJwkThumbprint, compactVerify, importJWK, type JWK } from 'jose';

import type { ConsoleActor } from '../auth/console-actor.js';
import { authenticationIsFresh } from '../auth/token-validator.js';
import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { SessionBundleService } from '../receipts/session-bundle.service.js';
import { AppliedTrustService } from '../state/applied-trust.service.js';
import { LedgerService } from '../state/ledger.service.js';
import { OrganizationStateService } from '../state/organization-state.service.js';
import { SigningKeyService } from '../state/signing-key.service.js';

/**
 * The export and the import of an organization's applied state
 * (ADR-010 §3.7, §3.7a).
 *
 * ## Why this exists at all
 *
 * §3.1 is explicit about what the state claim does **not** survive: a listing
 * version move, which is a new namespace and a new empty claim, and a boot of the
 * confidential VM, whose state disk the platform `luksFormat`s with a random key
 * every time. SUP-1390's survey found no durable StorageClass on the recording
 * clouds — every PVC is `local-path` on that same disk. So this archive is the
 * only way an organization's applied boundary, its peers and its history come
 * back after either event, and SUP-1384 moves the listing version.
 *
 * ## What an export is
 *
 * One JSON document (§3.7a) carrying the whole of both chains: every generation's
 * signed policy set, every trust section with its signature, the public halves of
 * every signing key those signatures resolve against, the two published
 * provenance documents, the ledger bundle as it is served, and — only with
 * `?includePrivate=true` — the private store, which is where the access tokens
 * that authorized each change are kept.
 *
 * No private key material crosses it. A retired key verifies what it signed and
 * signs nothing ever again, so the public half is all an import needs and the
 * schema refuses a JWK carrying a `d`.
 *
 * ## What an import is, and what it is anchored on
 *
 * **The officer, not a signing-key id.** An archive is accepted when generation 0
 * of its boundary chain verifies against the officer key of the pack *this* node
 * runs with — the signature over the policy set the officer signed, checked the
 * same way a start checks the mounted pack. An archive another officer signed is
 * refused with the reason: changing officers is a re-signed pack (§3.4), which
 * wins by archiving the chain and re-anchoring, and that is a different act from
 * an import.
 *
 * Then, in order, with nothing in force until the last step:
 *
 *  1. **Every key the archive carries is held to its own thumbprint**, because a
 *     `kid` is a claim about a JWK and an archive is a file somebody uploads.
 *  2. **Every record's signature** is verified against those keys and against the
 *     keys this node already holds — one resolver over the union, because an
 *     archive spanning a rotation carries records under both halves of it.
 *  3. **Every link of the chain**, `previousHash` against the hash before it, on
 *     both chains. A hole or a fork is a refusal.
 *  4. **Every generation's policy set** is loaded through the same loader a start
 *     uses, held to the meaning hash its record names, and verified against the
 *     key that record says signed it.
 *  5. **The keys are adopted as retired** and `identity.json` republished, so the
 *     documents they signed keep verifying here — at this start and at every
 *     later one, because `keys.json` now holds them.
 *  6. **The newest generation of each chain is applied as a new generation
 *     here**, the boundary set verbatim and the trust section re-signed, with a
 *     `set.imported` record naming the source deployment and its last generation.
 *
 * The order is the apply paths' own: everything that can fail runs before
 * anything is in force, and the receipt is emitted only once the generation is on
 * the claim — so a published `set.imported` is always a receipt of state that
 * **is** in force.
 */
@Injectable()
export class StateArchiveService {
  readonly #log = new Logger(StateArchiveService.name);

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
    @Inject(AppliedTrustService) private readonly applied: AppliedTrustService,
    @Inject(SigningKeyService) private readonly keys: SigningKeyService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
    @Inject(SessionBundleService) private readonly bundle: SessionBundleService,
  ) {}

  /**
   * The archive (ADR-010 §3.7).
   *
   * `actor` is `undefined` on the scheduled export (§5.4), which no person asked
   * for: the step-up below is about a human downloading access tokens, and a timer
   * is not one. The schedule's own `includePrivate` is an officer's signed
   * setting, which is the authorization for that path.
   */
  async export(options: { includePrivate: boolean; actor?: ConsoleActor }): Promise<ConsoleExport> {
    if (!this.state.durable) throw new ArchiveUnavailable();
    /* The private store is a file of bearer credentials, and an officer who
       downloads one is making a decision of the same weight as an apply — so it
       needs the same step-up an officer write needs (§1.2). It cannot be on the
       route: `includePrivate` is a query parameter and a route decorator cannot
       see one, exactly as `SettingsApplyService` cannot put the section's role on
       its route. The answer is the shape the guard produces, so a caller cannot
       tell which half of the node refused. */
    if (options.includePrivate && options.actor !== undefined && !authenticationIsFresh(options.actor)) {
      throw new PrivateExportForbidden();
    }

    const includePrivate = options.includePrivate;
    const ledger = await this.#part('ledger', includePrivate, async () => {
      // Flushed before the bundle is taken, so the ledger the archive carries ends
      // at the span the chain's newest record names rather than one short of it.
      await this.ledger.flush();
      return await this.ledger.export();
    });
    const generations = await this.#part(
      'generations',
      includePrivate,
      async () => await this.state.exportGenerations({ includePrivate }),
    );
    const trust = await this.#part(
      'trust',
      includePrivate,
      async () => await this.applied.exportGenerations({ includePrivate }),
    );
    const store = includePrivate
      ? await this.#part('private', includePrivate, async () => ({
          ...(await this.state.exportPrivateStore()),
          trustTokens: await this.applied.exportTokens(),
        }))
      : undefined;

    const document = {
      version: '1',
      organization: this.config.organization,
      exportedAt: new Date().toISOString(),
      source: {
        hostname: this.config.hostname,
        evidenceDigest: this.config.boundary.evidenceDigest,
        /* Taken off the chains this export actually carries, not off what is in
           force a moment later. Nothing here holds a lock — an export is a read
           and queueing it behind an apply would be queueing a read behind a
           signature — so an apply that lands mid-export would otherwise leave a
           document whose `source` names one generation and whose `generations`
           hold another. A reader is owed a self-consistent archive; which of two
           instants it is an archive of does not matter. */
        generation: (generations.at(-1) as (typeof generations)[number]).generation,
        trustGeneration: (trust.at(-1) as (typeof trust)[number]).generation,
      },
      officerKid: this.config.officer.kid,
      keys: {
        ...(this.keys.kid === undefined ? {} : { signing: { kid: this.keys.kid, publicJwk: this.keys.key.publicJwk } }),
        retiredSigning: this.keys.retired.map((entry) => ({
          kid: entry.kid,
          publicJwk: entry.publicJwk,
          retiredAt: entry.retiredAt,
        })),
      },
      generations,
      trust,
      provenance: this.ledger.provenance ?? { version: '1', organization: this.config.organization, records: [] },
      trustProvenance: this.ledger.trustProvenance ?? {
        version: '1',
        organization: this.config.organization,
        records: [],
      },
      ledger: Object.fromEntries([...ledger].map(([name, bytes]) => [name, bytes.toString('base64')])),
      includesPrivate: includePrivate,
      ...(store === undefined ? {} : { private: store }),
      /* No `satisfies`, for the reason `AppliedTrustService.append` has none: the
         trust sections and the JWKs here come from interfaces (`PackTrust`,
         jose's `JWK`) whose fields are wider than the schema's, and a `satisfies`
         would be a second description of them that has to be kept in step. The
         `parse` below is the check. */
    };
    const archive = await this.#part('archive', includePrivate, () => consoleExportSchema.parse(document));

    this.#log.log(
      `exported ${this.config.organization} at generation ${archive.source.generation} / trust ${archive.source.trustGeneration}${includePrivate ? ' with the private store' : ''}`,
    );
    return archive;
  }

  /**
   * One part of the assembly, with a failure named rather than thrown bare
   * (SUP-1449).
   *
   * Everything above reads the claim and parses what it finds, and every one of
   * those reads can fail on state this node did not write: a slot a host operator
   * removed, an envelope a build before SUP-1445 sealed over, a record whose
   * private field is outside the bound the archive carries it under. Thrown as
   * itself, each of them left the route answering Nest's own `500 Internal server
   * error` — which is what the officer of Laboratory A saw, and what made one
   * unreadable token in a private store indistinguishable from a chain that is
   * gone (SUP-1445).
   *
   * So the cause is **logged here, whole** — it names sealed paths and, on a Zod
   * failure over the private store, the values themselves, none of which belongs
   * in an answer — and what crosses the wire is the part that failed and what the
   * officer can do about it.
   */
  async #part<T>(field: ArchiveNotBuilt['field'], includePrivate: boolean, read: () => T | Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (cause) {
      if (cause instanceof ArchiveUnavailable || cause instanceof PrivateExportForbidden) throw cause;
      this.#log.error(
        `the state archive of ${this.config.organization}${includePrivate ? ' with the private store' : ''} could not be assembled at ${field} — ${messageOf(cause)}`,
      );
      throw new ArchiveNotBuilt(field, { cause });
    }
  }

  /**
   * Import an archive: verify it whole, adopt its keys, apply its newest
   * generation (ADR-010 §3.7).
   *
   * Serialised with nothing here, because the two appends it makes are each
   * serialised by the service that owns their counter — and the compare-and-swap
   * is read inside those locks, so two officers importing at once have the second
   * told the generation moved rather than writing over the first.
   */
  async import(args: { archive: ConsoleExport; actor: ConsoleActor; token?: string }): Promise<SetImported> {
    const { archive, actor } = args;
    if (!this.state.durable || !this.applied.durable) throw new ArchiveUnavailable();
    if (archive.organization !== this.config.organization) {
      throw new ArchiveRefused(
        'organization',
        `this archive was exported from ${archive.organization} and this deployment is ${this.config.organization}`,
      );
    }

    const verified = await this.#verify(archive);
    const previousGeneration = this.state.inForce.generation;
    const previousTrustGeneration = this.applied.generation;
    const previousHash = this.state.inForce.set.hash;
    const source: ImportedSource = {
      organization: archive.organization,
      generation: archive.source.generation,
      hostname: archive.source.hostname,
      evidenceDigest: archive.source.evidenceDigest,
    };
    const reason = `imported from ${archive.source.hostname} at generation ${archive.source.generation}`;
    const reasonHash = await sha256OfText(reason);

    /* The keys first, and before either append. The boundary generation's record
       names the source's `signerKid`, and `#verifyRecord` at the next start
       resolves that id through `keys.json` — so a node that appended the
       generation and then failed to adopt the key would be a node that refuses to
       start on the state it just imported. Adopting first costs nothing if the
       append then fails: a retired public half verifies documents and authorizes
       nothing. */
    const adoptedKeys = await this.keys.adoptRetired(verified.keys);
    // The document a peer reads this node's keys out of, republished: the retired
    // list has just grown, and a peer holding the previous copy could not check a
    // record signed by a key that list does not name (§2.1, §5.5).
    if (adoptedKeys.length > 0) await this.identity.rebuild();

    const { generation, document } = await this.state.appendImport({
      baseGeneration: previousGeneration,
      imported: {
        files: verified.newest.files,
        set: verified.newest.inForce.set,
        entities: verified.newest.inForce.entities,
        slots: verified.newest.inForce.slots,
        summaries: verified.newest.inForce.summaries,
      },
      ...(verified.newestSettings === undefined ? {} : { settings: verified.newestSettings }),
      source,
      record: {
        name: SPAN.setImported,
        at: new Date().toISOString(),
        actor: changeActorOf(actor),
        reasonHash,
      },
      reason,
      ...(actor.displayName === undefined ? {} : { displayName: actor.displayName }),
      ...(args.token === undefined ? {} : { token: args.token }),
    });

    /* The trust chain's own generation, re-signed by the key in force: a trust
       section is a value this node applies and not a document an officer signed,
       so the signature over it is this node's and carrying the source's would be
       carrying a signature the next start resolves to a retired key for no gain.

       **The two appends are not one transaction** (§3a item 7). A failure here
       leaves the boundary chain imported and the trust chain where it was, and a
       retry then imports the set a second time on top — a second generation with
       the same meaning hash, which is what a rollback already is and which history
       never rewinds. Both chains are valid in that state and the node starts on
       it; what is wrong is that they disagree about what was recovered, and the
       officer is owed that fact in words rather than having to infer it from two
       generation numbers. Hence the log line, and not a rollback: undoing an
       append would mean deleting a generation, which is the one thing this design
       does not do. */
    let trust: { generation: number };
    try {
      trust = await this.applied.append({
        trust: verified.newestTrust,
        change: {},
        record: {
          name: SPAN.setImported,
          at: new Date().toISOString(),
          actor: changeActorOf(actor),
          reasonHash,
          importedFrom: source,
        },
        reason,
        ...(args.token === undefined ? {} : { token: args.token }),
      });
    } catch (cause) {
      this.#log.error(
        `the import of ${this.config.organization} put generation ${generation} of the boundary chain in force and failed to append the trust generation that belongs with it: the two chains now disagree about what was recovered, the applied trust is still generation ${previousTrustGeneration}, and importing the same archive again will take a second boundary generation — ${messageOf(cause)}`,
      );
      throw cause;
    }
    /* The section this node verifies against, put in force with no `await`
       between it and the append — the peers apply's own rule: `append` has already
       moved what `GET /internal/trust/applied` serves, so a verifier replaced
       three awaits later would leave the gate holding one list and this node's
       outbound check the other. */
    await this.config.trust.replace(verified.newestTrust);

    // Only now: both generations are on the claim and in force, so this receipt is
    // a receipt of state that **is** in force. The records are then re-sealed
    // naming the span, so a reader of either chain can find the very receipt.
    const spanId = this.ledger.emit({
      name: SPAN.setImported,
      attributes: {
        'policy.previous_hash': previousHash,
        'policy.hash': verified.newest.inForce.set.hash,
        'policy.version': verified.newest.inForce.set.manifest.version,
        'policy.signer_kid': verified.newest.inForce.set.signerKid,
        'change.generation': generation,
        'change.reason_hash': reasonHash,
        'trust.hash': this.applied.inForce.trustHash,
        'import.source_host': archive.source.hostname,
        'import.source_evidence_digest': archive.source.evidenceDigest,
        'import.source_generation': archive.source.generation,
        'import.generations': archive.generations.length,
        'import.adopted_kids': adoptedKeys,
        ...attributesOf(actor),
      },
    });
    await this.state.attachReceipt(generation, spanId);
    await this.applied.attachReceipt(trust.generation, spanId);

    // The private store, after the chains it belongs to. A failure here leaves the
    // applied state recovered and the display names missing, which is the right
    // thing to lose if anything has to be lost.
    if (archive.private !== undefined) {
      await this.state.importPrivateStore(archive.private);
      await this.applied.importTokens(archive.private.trustTokens);
    }

    await this.boundary.replace({
      set: verified.newest.inForce.set,
      entities: verified.newest.inForce.entities,
      generation,
    });
    if (document !== undefined) await this.bundle.recordSettings(document.settings);
    await this.bundle.recordProvenance(this.state.records);
    await this.ledger.flush();
    this.#log.log(
      `generation ${generation} of ${this.config.organization} was imported from ${archive.source.hostname} generation ${archive.source.generation} (receipt ${spanId})`,
    );

    return setImportedSchema.parse({
      generation,
      previousGeneration,
      trustGeneration: trust.generation,
      previousTrustGeneration,
      policyHash: verified.newest.inForce.set.hash,
      previousHash,
      source,
      adoptedKeys,
      receiptSpanId: spanId,
    } satisfies SetImported);
  }

  /**
   * Everything an archive has to be before a byte of it is applied.
   *
   * Nothing here writes and nothing here is in force. What it answers with is the
   * newest generation of each chain, materialised and verified, and the keys to
   * adopt — so the apply path below has nothing left to decide.
   */
  async #verify(archive: ConsoleExport): Promise<VerifiedArchive> {
    const keys = [
      ...(archive.keys.signing === undefined ? [] : [archive.keys.signing]),
      ...archive.keys.retiredSigning,
    ];
    /* A `kid` is a thumbprint and an archive is a file somebody uploads, so every
       key is recomputed against the id it travels under. Without this an archive
       could name a `kid` the chain's records resolve to and hand over a key of its
       own author's choosing — and every signature in it would then check. */
    const verifiers = new Map<string, Awaited<ReturnType<typeof importJWK>>>();
    for (const key of keys) {
      const thumbprint = await calculateJwkThumbprint(key.publicJwk as JWK, 'sha256');
      if (thumbprint !== key.kid) {
        throw new ArchiveRefused(
          'keys',
          `the archive carries a key labelled ${key.kid} which is the thumbprint of ${thumbprint}`,
        );
      }
      verifiers.set(key.kid, await importJWK({ ...(key.publicJwk as JWK), kid: undefined }, 'ES256'));
    }
    /* The keys this node already holds go in beside them. An archive taken from a
       deployment that rotated after this node's own last rotation carries records
       under keys from both sides of the line, and a resolver over the archive
       alone would refuse a record this node can check perfectly well. */
    for (const kid of [this.keys.kid, ...this.keys.retired.map((entry) => entry.kid)]) {
      if (kid === undefined || verifiers.has(kid)) continue;
      const verifier = this.keys.verifierFor(kid);
      if (verifier !== undefined) verifiers.set(kid, verifier);
    }

    if (archive.generations[0]?.generation !== 0) {
      throw new ArchiveRefused('generations', 'the archive does not begin at generation 0');
    }
    /* The signed settings documents, by the generation they were applied at, so
       the inline copy every generation carries can be held to the one with a
       signature on it — which is the claim's own rule (`#verifiedSettings`) and
       the reason both travel. Built before the walk because a generation carries
       forward the settings of an *earlier* one. */
    const signedSettingsAt = new Map<number, SignedSettings>();
    for (const entry of archive.generations) {
      if (entry.signedSettings !== undefined) signedSettingsAt.set(entry.generation, entry.signedSettings);
    }
    if (archive.trust[0]?.generation !== 0) {
      throw new ArchiveRefused('trust', 'the archive’s trust chain does not begin at generation 0');
    }

    // ---- the boundary chain
    let previousHash: string | undefined;
    let newest:
      | {
          files: ReadonlyMap<string, Buffer>;
          inForce: Awaited<ReturnType<OrganizationStateService['materialiseImported']>>;
        }
      | undefined;
    let carried: Awaited<ReturnType<OrganizationStateService['materialiseImported']>> | undefined;
    let carriedFiles: ReadonlyMap<string, Buffer> | undefined;
    let newestSettings: ConsoleExport['generations'][number]['settings'];

    for (const [index, entry] of archive.generations.entries()) {
      const { record } = entry.signed;
      if (entry.generation !== index || record.generation !== index) {
        throw new ArchiveRefused(
          'generations',
          `the archive holds generation ${entry.generation} where generation ${index} should be: its chain has a hole in it`,
        );
      }
      if (record.previousHash !== previousHash) {
        throw new ArchiveRefused(
          'generations',
          `generation ${record.generation} of the archive follows ${String(record.previousHash)} where generation ${record.generation - 1} means ${String(previousHash)}: its chain is broken`,
        );
      }
      await this.#verifyRecord(verifiers, entry.signed, `the record of generation ${entry.generation}`);

      if (entry.files === undefined) {
        /* A generation that moved no boundary: a settings change or a rotation.
           The set is the previous generation's and the record's own `policyHash`
           is checked against it rather than taken on trust, which is the claim's
           `carriedForward` rule applied to an archive. */
        if (carried === undefined || carriedFiles === undefined) {
          throw new ArchiveRefused(
            'generations',
            `generation ${entry.generation} of the archive carries no policy set and nothing before it does either`,
          );
        }
        if (carried.set.hash !== record.policyHash) {
          throw new ArchiveRefused(
            'generations',
            `generation ${entry.generation} of the archive carries no set of its own and records ${record.policyHash} where the generation before it means ${carried.set.hash}`,
          );
        }
      } else {
        const files = new Map(
          Object.entries(entry.files).map(([name, encoded]) => [name, Buffer.from(encoded, 'base64')] as const),
        );
        /* **The anchor.** Generation 0 is verified against the officer key of the
           pack *this* node runs with, so an archive whose origin set another
           officer signed is refused here and nowhere else. The signature, not the
           key id: `verifyPolicySet` checks both, and comparing ids alone would
           accept a set signed by a key that merely claims the officer's `kid`.

           A generation **above** 0 whose record names that same officer kid takes
           the officer key too (SUP-1404, CTO review of #112). That is an archive
           taken from a deployment which was itself recovered this way: an import
           writes the source's newest set verbatim, and where the source never
           edited its boundary that set is generation 0's own, officer-signed, now
           filed at a generation above 0. Resolving its `kid` through the signing
           keys alone made recovery work once and not twice.

           Generation 0 stays an arm of its own rather than folding into the `kid`
           test, because it is what produces the `officer` refusal below: an
           archive whose origin another officer signed names a `kid` this pack's
           officer does not have, and it is owed that answer rather than "a key the
           archive does not list". */
        const key =
          entry.generation === 0 || record.signerKid === this.state.officerKey.kid
            ? this.state.officerKey
            : this.#signingKeyFor(verifiers, keys, record.signerKid);
        let loaded: Awaited<ReturnType<OrganizationStateService['materialiseImported']>>;
        try {
          loaded = await this.state.materialiseImported({
            generation: entry.generation,
            policyHash: record.policyHash,
            files,
            key,
            slots: entry.slots,
            summaries: entry.summaries,
          });
        } catch (cause) {
          if (entry.generation === 0) {
            throw new ArchiveRefused(
              'officer',
              `generation 0 of this archive does not verify against the officer key ${this.config.officer.kid} of the pack this deployment runs with, so it was exported from a deployment another officer signed; changing officers is a re-signed pack, not an import — ${messageOf(cause)}`,
            );
          }
          throw new ArchiveRefused('generations', messageOf(cause));
        }
        /* An archive exported before SUP-1428, whose sets restate the agents of the
           digests their trust section already carries. Refused here, before
           anything is written, rather than at the swap that follows: the agents are
           derived now, so a generation carrying both statements reaches no engine —
           and an archive that landed on the claim and then failed would be a claim
           the next start refuses to come up on. The answer is an export taken from
           a deployment running this version. */
        const restated = signedAgents(loaded.entities);
        if (restated.length > 0) {
          throw new ArchiveRefused(
            'generations',
            `generation ${entry.generation} of this archive names ${restated.length === 1 ? 'the agent' : 'the agents'} ${restated.join(', ')} in its entity store; since SUP-1428 the agents are derived from the approved digests and a signed store names none, so this archive was exported from an earlier version of this application — export again from a deployment running this one`,
          );
        }
        carried = loaded;
        carriedFiles = files;
      }

      if (entry.settings !== undefined) {
        await this.#verifySettings(verifiers, signedSettingsAt, entry.generation, entry.settings);
        newestSettings = entry.settings;
      }
      previousHash = record.policyHash;
      newest = { files: carriedFiles as ReadonlyMap<string, Buffer>, inForce: carried as NonNullable<typeof carried> };
    }
    if (newest === undefined) {
      throw new ArchiveRefused('generations', 'the archive holds no generation this node could put in force');
    }

    // ---- the trust chain
    let previousTrustHash: string | undefined;
    for (const [index, entry] of archive.trust.entries()) {
      const { record } = entry.signed;
      if (entry.generation !== index || record.generation !== index) {
        throw new ArchiveRefused(
          'trust',
          `the archive holds trust generation ${entry.generation} where generation ${index} should be: its chain has a hole in it`,
        );
      }
      if (record.previousHash !== previousTrustHash) {
        throw new ArchiveRefused(
          'trust',
          `trust generation ${record.generation} of the archive follows ${String(record.previousHash)} where generation ${record.generation - 1} means ${String(previousTrustHash)}: its chain is broken`,
        );
      }
      const canonical = jcsOf(entry.trust);
      const hash = await sha256OfText(canonical);
      if (hash !== entry.trustHash || hash !== record.trustHash) {
        throw new ArchiveRefused(
          'trust',
          `trust generation ${entry.generation} of the archive names ${entry.trustHash} and the section beside it canonicalises to ${hash}`,
        );
      }
      await this.#verifyRecord(verifiers, entry.signed, `the record of trust generation ${entry.generation}`);
      if (entry.generation > 0) {
        /* Generation 0's section carries the **officer's** own `trustSignature`
           and is checked by its hash against the chain, exactly as a start checks
           it: the pack is the anchor there, and a section whose officer signature
           this node could not resolve is an archive from another officer — which
           generation 0 of the boundary chain has already refused above. */
        await this.#verifyDetached(
          verifiers,
          entry.signature,
          canonical,
          `the applied trust of generation ${entry.generation}`,
        );
      }
      previousTrustHash = record.trustHash;
    }

    /* `source` is the archive's own account of where it came from, and it is the
       only field in it that nothing else checks — it travels onto the
       `set.imported` record and into `verify`'s headline for that generation, so
       an archive that over-claimed its last generation would have this node sign
       a record naming a generation the archive does not carry. Held to the chains
       beside it rather than trusted (CTO review of #112). */
    if (archive.source.generation !== (archive.generations.at(-1) as ExportedGeneration).generation) {
      throw new ArchiveRefused(
        'generations',
        `this archive says it was taken at generation ${archive.source.generation} and carries generations up to ${(archive.generations.at(-1) as ExportedGeneration).generation}`,
      );
    }
    if (archive.source.trustGeneration !== (archive.trust.at(-1) as ExportedTrustGeneration).generation) {
      throw new ArchiveRefused(
        'trust',
        `this archive says it was taken at trust generation ${archive.source.trustGeneration} and carries trust generations up to ${(archive.trust.at(-1) as ExportedTrustGeneration).generation}`,
      );
    }

    /* The one check `replace` would make at apply time, made here instead: the
       roots' fingerprints and their quote verdicts. `TrustStore.applied` runs the
       very assertions `replace` runs and answers with a store this throws away, so
       a section whose roots do not hold is refused before either chain moves —
       rather than after, which is all `PeersApplyService` can do with a section it
       built from the one already in force. */
    const newestTrust = (archive.trust.at(-1) as (typeof archive.trust)[number]).trust as unknown as PackTrust;
    try {
      await TrustStore.applied(newestTrust, this.config.officer.kid);
    } catch (cause) {
      throw new ArchiveRefused(
        'trust',
        `the archive’s newest trust section cannot be put in force: ${messageOf(cause)}`,
      );
    }

    return {
      keys: keys.map((key) => ({
        kid: key.kid,
        publicJwk: key.publicJwk as JWK,
        ...(key.retiredAt === undefined ? {} : { retiredAt: key.retiredAt }),
      })),
      newest,
      newestTrust,
      ...(newestSettings === undefined ? {} : { newestSettings }),
    };
  }

  /** The key a record names, resolved through the union, with the archive's reason. */
  #signingKeyFor(
    verifiers: ReadonlyMap<string, unknown>,
    keys: readonly ExportedSigningKey[],
    kid: string,
  ): { kid: string; jwk: Record<string, unknown> } {
    const fromArchive = keys.find((key) => key.kid === kid);
    if (fromArchive !== undefined) return { kid, jwk: fromArchive.publicJwk as Record<string, unknown> };
    if (!verifiers.has(kid)) {
      throw new ArchiveRefused(
        'keys',
        `the archive carries a policy set signed by ${kid}, a key it does not list and this node neither holds nor has retired`,
      );
    }
    // Held by this node already: resolved through `keys.json`, which is where a
    // later start will resolve it too.
    return this.state.signingKeyFor(kid, `a policy set of the imported archive`);
  }

  /** One signed record of either chain, against the key its JWS header names. */
  async #verifyRecord(
    verifiers: ReadonlyMap<string, Awaited<ReturnType<typeof importJWK>>>,
    signed: { record: unknown; signature: string; previousSignature?: string },
    label: string,
  ): Promise<void> {
    const canonical = jcsOf(signed.record);
    await this.#verifyDetached(verifiers, signed.signature, canonical, label);
    const record = signed.record as { name?: string; previousKid?: string };
    if (record.name !== SPAN.keyRotated) return;
    /* A rotation carries the retiring key's signature as well, and both halves
       have to hold here for the reason they do on the claim: a `key.rotated`
       record with one signature is a succession nobody authorized (§5.5). An
       archive is exactly where somebody would write one. */
    if (signed.previousSignature === undefined) {
      throw new ArchiveRefused('generations', `${label} retires a signing key and carries no signature from it`);
    }
    const retiring = await this.#verifyDetached(
      verifiers,
      signed.previousSignature,
      canonical,
      `${label}, by the key it retires`,
    );
    if (retiring !== record.previousKid) {
      throw new ArchiveRefused(
        'generations',
        `${label} names ${String(record.previousKid)} as the key it retires and is counter-signed by ${retiring}`,
      );
    }
  }

  /**
   * The settings a generation of the archive carries, held to the signed document
   * the archive carries beside them.
   *
   * Two checks and not one, which is the claim's own rule (`#verifiedSettings`):
   * the signature says a holder of the signing key wrote that document, and the
   * canonical comparison says the copy inside this generation **is** that
   * document. An archive is a file somebody uploads, and carrying a signed
   * `settings/<g>.json` beside an inline copy that says something else is the one
   * edit that leaves every signature intact.
   *
   * Generation 0's settings are the pack's own and are signed by nothing: the
   * pack carries the officer's signature over the values they came from and is
   * re-read at every start, so there is no second document to check.
   */
  async #verifySettings(
    verifiers: ReadonlyMap<string, Awaited<ReturnType<typeof importJWK>>>,
    signedSettingsAt: ReadonlyMap<number, SignedSettings>,
    generation: number,
    settings: SettingsDocument,
  ): Promise<void> {
    if (settings.generation === 0) return;
    const document = signedSettingsAt.get(settings.generation);
    if (document === undefined) {
      throw new ArchiveRefused(
        'generations',
        `generation ${generation} of the archive carries settings applied at generation ${settings.generation} and the archive carries no signed settings document for it`,
      );
    }
    const parsed = signedSettingsSchema.parse(document);
    if (jcsOf(parsed.settings) !== jcsOf(settings)) {
      throw new ArchiveRefused(
        'generations',
        `the settings of generation ${generation} of the archive are not the ones its own settings/${settings.generation}.json holds`,
      );
    }
    await this.#verifyDetached(
      verifiers,
      parsed.signature,
      jcsOf(parsed.settings),
      `the settings document the archive carries at generation ${settings.generation}`,
    );
  }

  /** One detached compact JWS over a canonical form, and the key id it was made with. */
  async #verifyDetached(
    verifiers: ReadonlyMap<string, Awaited<ReturnType<typeof importJWK>>>,
    signature: string,
    canonical: string,
    label: string,
  ): Promise<string> {
    let header: { kid?: string };
    try {
      header = JSON.parse(Buffer.from(signature.split('.')[0] ?? '', 'base64url').toString('utf8')) as {
        kid?: string;
      };
    } catch {
      throw new ArchiveRefused('signatures', `${label} does not carry a readable JWS header`);
    }
    const verifier = header.kid === undefined ? undefined : verifiers.get(header.kid);
    if (verifier === undefined || header.kid === undefined) {
      throw new ArchiveRefused(
        'signatures',
        `${label} is signed by ${String(header.kid)}, a key the archive does not list and this node neither holds nor has retired`,
      );
    }
    try {
      const verified = await compactVerify(signature, verifier, { algorithms: ['ES256'] });
      if (new TextDecoder().decode(verified.payload) !== canonical) {
        throw new Error('the signature covers another document');
      }
    } catch (cause) {
      throw new ArchiveRefused('signatures', `${label} does not verify: ${messageOf(cause)}`);
    }
    return header.kid;
  }
}

/** What `#verify` answers with: nothing in force, everything checked. */
interface VerifiedArchive {
  keys: { kid: string; publicJwk: JWK; retiredAt?: string }[];
  newest: {
    files: ReadonlyMap<string, Buffer>;
    inForce: Awaited<ReturnType<OrganizationStateService['materialiseImported']>>;
  };
  newestTrust: PackTrust;
  newestSettings?: ConsoleExport['generations'][number]['settings'];
}

/** This deployment holds no applied state: its pack names no identity provider. */
export class ArchiveUnavailable extends Error {
  readonly reason = 'no-identity-provider';
  constructor() {
    super(
      'this organization pack names no trust.identityProvider, so this deployment holds no applied state to export or import',
    );
    this.name = 'ArchiveUnavailable';
  }
}

/**
 * The archive is not one this deployment can import, and the field says where it
 * failed (422).
 *
 * `officer` is the one every reader is owed in plain words: an archive whose
 * generation 0 another officer signed is refused by design, because changing
 * officers is a re-signed pack (§3.4) and not an import.
 */
export class ArchiveRefused extends Error {
  constructor(
    readonly field: 'organization' | 'officer' | 'keys' | 'generations' | 'trust' | 'signatures',
    message: string,
  ) {
    super(message);
    this.name = 'ArchiveRefused';
  }
}

/**
 * The archive could not be assembled, and the answer says which part and what is
 * still there (500, SUP-1449).
 *
 * A 500 because it is: nothing the officer sent is wrong and nothing they can
 * retry differently will change it — what failed is this deployment reading its
 * own claim. But a 500 is not a reason to answer *Internal server error*, which
 * is what this route answered on Laboratory A while one envelope of its private
 * token store would not open (SUP-1445). An officer who clicks *Download it with
 * the private store* and is told nothing has no next step; one who is told that
 * the private store is the part that failed takes the published archive instead,
 * which is the half that carries the durability, and hands the sentence to
 * whoever operates the deployment.
 *
 * What it deliberately does **not** carry is the cause's own message: it names
 * sealed paths, and a Zod failure over the private store quotes the value it
 * refused — a display name, or an access token. That goes to the node's log.
 */
export class ArchiveNotBuilt extends Error {
  readonly reason = 'archive-failed' as const;
  constructor(
    /** Which part of the assembly failed — the vocabulary the answer carries. */
    readonly field: 'ledger' | 'generations' | 'trust' | 'private' | 'archive',
    options: { cause: unknown },
  ) {
    super(
      field === 'private'
        ? 'this deployment could not assemble the private store of its state archive; the published archive does not read it at all — the same file without ?includePrivate=true carries every generation and signature — so take that one, and give this sentence to whoever operates the deployment'
        : `this deployment could not assemble its state archive at ${field}; nothing applied has been lost — the chain is on the state volume and in the published ledger — and the node's log names what failed, so give this sentence to whoever operates the deployment`,
      options,
    );
    this.name = 'ArchiveNotBuilt';
  }
}

/** The private store was asked for behind an authentication older than ten minutes (403). */
export class PrivateExportForbidden extends Error {
  readonly requiredRole = 'officer' as const;
  readonly reason = 'stale-auth' as const;
  constructor() {
    super(
      'an export carrying the private store is downloaded by an officer whose authentication is inside ten minutes',
    );
    this.name = 'PrivateExportForbidden';
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * The canonical form a signature covers.
 *
 * One helper because every signature in an archive is a detached JWS over
 * `jcs(...)` of a document, and the casts to {@link JsonValue} are noise at nine
 * call sites.
 */
function jcsOf(value: unknown): string {
  return jcs(value as JsonValue);
}

/** The actor, as the published receipt carries them (§2.3). */
function attributesOf(actor: ConsoleActor): Record<string, string | number | boolean | string[]> {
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
    ...(actor.idpEvidenceDigest === undefined ? {} : { 'idp.evidence_digest': actor.idpEvidenceDigest }),
  };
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
