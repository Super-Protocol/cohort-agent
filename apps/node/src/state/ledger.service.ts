import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createReceiptRecorder, exportBundle, jcs, MANIFEST_FILE, type ReceiptRecorder } from '@cohort-agent/receipts';
import type { Provenance, SignedRecord, SignedTrustRecord } from '@cohort-agent/schemas';
import { provenanceSchema } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import type { NodeReceiptSpan } from '../receipts/receipts.port.js';
import { RECEIPT_RECORDER } from '../receipts/receipts.port.js';
import { TracerReceipts } from '../receipts/tracer-receipts.js';
import { SigningKeyService } from './signing-key.service.js';

/**
 * The organization ledger, published at `/.well-known/cohort-agent/ledger/`
 * (ADR-010 §3.8).
 *
 * Organization-level receipts are filed **beside** the session stores and not
 * under the receipts root, and that placement is load-bearing: the receipts index
 * at `/.well-known/cohort-agent/receipts/` keeps listing sessions only, newest
 * first, because `discoverSession` in `apps/verify` takes its first entry — a
 * ledger in that list would make `verify --from <host>` resolve to the ledger and
 * never to a session.
 *
 * It is unauthenticated for the reason the session bundle is: "every change to
 * this boundary is a receipt" is a claim a peer must be able to check, and a
 * sceptic who has to be admitted first is not the sceptic the claim is addressed
 * to. It carries hashes, opaque subject hashes, roles and timestamps, and nothing
 * a person is identified by.
 *
 * ## Two halves, and why
 *
 * - **`spans/` and `signatures/` are this process's receipts.** A span is signed
 *   by the receipt key, which exists only in the process that wrote it (ADR-006
 *   item 3) and is published in `identity.json` by that same process. Keeping a
 *   journal across restarts would publish spans signed by keys no document lists
 *   — signatures nobody can check, which is worse than an absence. So the store
 *   is emptied at start, and what it holds is what this deployment has recorded
 *   since.
 * - **`provenance.json` is the durable chain.** Every generation's record, signed
 *   by the *organization signing key*, which is persisted (§2.1). That is what
 *   survives a restart, what a session bundle copies so it stays self-contained,
 *   and what `verify` step 5a walks.
 */
@Injectable()
export class LedgerService {
  readonly #log = new Logger(LedgerService.name);
  #recorder: ReceiptRecorder | null = null;
  #receipts: TracerReceipts | null = null;
  #provenance: Provenance | null = null;
  #trustProvenance: TrustProvenance | null = null;
  #opened: Promise<void> | null = null;

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPT_RECORDER) private readonly session: ReceiptRecorder,
    @Inject(SigningKeyService) private readonly keys: SigningKeyService,
  ) {}

  /** Open the ledger store. Idempotent, for the reason `SigningKeyService.ensure` is. */
  async ensure(): Promise<void> {
    this.#opened ??= this.#open();
    await this.#opened;
  }

  async #open(): Promise<void> {
    await this.keys.ensure();
    const { stateDirectory } = this.config;
    if (!this.keys.durable || stateDirectory === null) return;

    const root = join(stateDirectory, LEDGER_DIRECTORY);
    // Emptied rather than appended to: see the class comment. The directory is
    // this node's own and holds no durable claim — the chain is `provenance.json`,
    // which is re-published from the sealed state a moment later.
    await rm(root, { recursive: true, force: true });

    this.#recorder = await createReceiptRecorder({
      root,
      node: this.config.organization,
      // The receipt key of this process, so a ledger span and the
      // `identity.json` that names its key stand or fall together.
      receiptKey: this.session.receiptKey,
      facts: {
        sessionId: LEDGER_SESSION_ID,
        spiffeId: `spiffe://${this.config.hostname}/cohort-agent/node/${this.config.boundary.evidenceDigest.slice(0, 12)}`,
        evidenceDigest: this.config.boundary.evidenceDigest,
        cloudBuild: this.config.boundary.cloudBuild,
        evidenceHost: this.config.hostname,
      },
    });
    this.#receipts = new TracerReceipts(this.#recorder);
  }

  /** `true` where this deployment publishes a ledger at all. */
  get enabled(): boolean {
    return this.#receipts !== null;
  }

  /**
   * Record an organization-level receipt and answer the span id it was written
   * under.
   *
   * The span id is what a change record names and what the console puts on screen
   * as "This change is receipt `<span id>`" (§2.6), so a reader can find the very
   * span in the published ledger.
   */
  emit(span: NodeReceiptSpan): string {
    const receipts = this.#receipts;
    if (receipts === null) {
      throw new Error('this deployment publishes no ledger: its pack names no identity provider');
    }
    return receipts.emit(span);
  }

  /** The chain, as the session bundle and the ledger publish it. */
  get provenance(): Provenance | null {
    return this.#provenance;
  }

  /**
   * Re-publish the chain after it moved.
   *
   * Written to the ledger bundle with the store's `writeDerived`, which is the
   * one write the append-only store allows to be replaced: `provenance.json` is
   * derived from the sealed state, which stays the authority, so re-publishing it
   * after a generation was appended cannot lose a record.
   */
  async publish(records: readonly SignedRecord[]): Promise<void> {
    const recorder = this.#recorder;
    const provenance = provenanceSchema.parse({
      version: '1',
      organization: this.config.organization,
      records: [...records],
    } satisfies Provenance);
    this.#provenance = provenance;
    if (recorder === null) return;
    await recorder.store.writeDerived(PROVENANCE_FILE, `${jcs(provenance as never)}\n`);
  }

  /** The applied trust chain, as the ledger publishes it beside the boundary's. */
  get trustProvenance(): TrustProvenance | null {
    return this.#trustProvenance;
  }

  /**
   * Re-publish the applied **trust** chain after it moved (ADR-010 §3.3).
   *
   * A second derived file rather than more records in `provenance.json`, and the
   * reason is the reason the chains are two: `verify` step 5a walks
   * `provenance.json` link by link over policy hashes, and a trust record whose
   * `previousHash` is a trust hash would be a link that step cannot follow. A
   * reader of the published ledger gets both files and knows which is which from
   * their names.
   */
  async publishTrust(records: readonly SignedTrustRecord[]): Promise<void> {
    const recorder = this.#recorder;
    const provenance: TrustProvenance = {
      version: '1',
      organization: this.config.organization,
      records: [...records],
    };
    this.#trustProvenance = provenance;
    if (recorder === null) return;
    await recorder.store.writeDerived(TRUST_PROVENANCE_FILE, `${jcs(provenance as never)}\n`);
  }

  /**
   * The identity document, copied into the ledger bundle.
   *
   * The same document the session bundle carries, and for the same reason: the
   * signatures over the ledger's spans are checked against the receipt key it
   * lists, and the signing key the chain is checked against is the one it
   * publishes beside it (§2.5 step 3a).
   */
  async recordIdentity(document: unknown): Promise<void> {
    const recorder = this.#recorder;
    if (recorder === null) return;
    try {
      // Replaceable for the reason the session bundle's copy is: the document
      // moves on a signing-key rotation, and a later copy strictly contains an
      // earlier one (ADR-010 §5.5).
      await recorder.store.writeDerived(
        join('identity', `${this.config.organization}.json`),
        `${jcs(document as never)}\n`,
      );
    } catch (cause) {
      this.#log.warn(`the identity document could not be filed in the ledger: ${messageOf(cause)}`);
    }
  }

  /**
   * The ledger as one consistent capture, the way the session bundle is served.
   *
   * The manifest and the bytes its hashes were taken over come from one export,
   * so a reader cannot be handed a span file newer than the manifest it checked
   * it against.
   */
  async export(): Promise<ReadonlyMap<string, Buffer>> {
    const recorder = this.#recorder;
    if (recorder === null) return new Map();
    await recorder.flush();
    const result = await exportBundle(recorder.store, { participants: [this.config.organization] });
    const files = new Map<string, Buffer>();
    for (const key of [MANIFEST_FILE, ...Object.keys(result.manifest.files)]) {
      const bytes = await readFileOf(result.bundleDir, key);
      if (bytes !== undefined) files.set(key, bytes);
    }
    return files;
  }

  async flush(): Promise<void> {
    await this.#recorder?.flush();
  }
}

/** The ledger's own directory under the state claim, beside `receipts/`. */
export const LEDGER_DIRECTORY = 'ledger';
/**
 * The session id the ledger's spans carry.
 *
 * Not a session: it is the id the OTLP Resource names, and it is `ledger` so that
 * a reader of a merged directory can tell an organization-level receipt from a
 * session's at a glance. `verify --session` never resolves to it, because the
 * ledger is not in the receipts index (see the class comment).
 */
export const LEDGER_SESSION_ID = 'ledger';
export const PROVENANCE_FILE = 'provenance.json';
/** The applied trust chain, beside it (ADR-010 §3.3). */
export const TRUST_PROVENANCE_FILE = 'trust-provenance.json';

/**
 * `trust-provenance.json` — the applied trust chain a bundle carries.
 *
 * The same shape as `provenanceSchema` with trust records in it. Declared here
 * rather than in `packages/schemas` because nothing parses it on the way in yet:
 * `verify` reads the applied trust **document** out of `trust/<org>.applied-trust.json`,
 * which carries its own copy of the chain, and this file is the ledger's published
 * view of the same records for a reader who has no session bundle.
 */
export interface TrustProvenance {
  version: '1';
  organization: string;
  records: SignedTrustRecord[];
}

/**
 * One file of the exported bundle, or `undefined` where it is gone.
 *
 * Read off disk rather than held in memory, and absent rather than thrown: what
 * `exportBundle` wrote is what a reader hashes, and a file that vanished between
 * the manifest being written and this read is a 404 on one path rather than a
 * failed export of the whole ledger.
 */
async function readFileOf(dir: string, key: string): Promise<Buffer | undefined> {
  try {
    return await readFile(join(dir, ...key.split('/')));
  } catch {
    return undefined;
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
