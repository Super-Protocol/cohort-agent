import type { RetiredPublicKey } from '@cohort-agent/peer-attestation';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { calculateJwkThumbprint, type JWK } from 'jose';

import type { SealedState } from './sealed-state.js';
import { SigningKeyService, STATE_VERSION } from './signing-key.service.js';

/**
 * The per-process keys this deployment has published, lifetime by lifetime
 * (SUP-1430, ADR-006 decision 3).
 *
 * The identity key and the receipt key are generated inside the process and die
 * with it, and that is the right rule for a key bound to a deployment's evidence:
 * a key that existed before the deployment did could not be bound to it
 * (ADR-001 item 3). What the rule did not anticipate is a **persistent** session
 * store (ADR-010 §3). A store that has outlived seven Pod lifetimes publishes
 * seven lifetimes' spans, every one of them signed by the receipt key of the
 * process that wrote it, and `identity.json` publishes exactly one. Six sevenths
 * of that store is then checked against a key nobody publishes any more, which is
 * the 340 failures of SUP-1417.
 *
 * So the **public** halves are kept. At the first start after a process ends,
 * what the claim records as the keys in force is moved into the retired lists
 * with the `instance` that published them and the `retiredAt` of this start, and
 * this process's own keys take their place. `identity.json` publishes the lists,
 * and a reader resolves a span's signer across the receipt keys and a proof's or
 * a passport's across the identity keys.
 *
 * Three things this deliberately does not do:
 *
 * - **No private half is ever kept.** A retired key verifies what it signed and
 *   signs nothing ever again, so there is nothing here to steal that a published
 *   document does not already carry. The keys stay per process, as ADR-001 and
 *   ADR-006 decided, and the only thing that outlives a process is what it
 *   published.
 * - **No deployment without a claim has a history.** Such a node's receipt store
 *   goes with its Pod, so there is nothing for an earlier key to verify, and a
 *   published empty list would be a claim about a past it does not have.
 * - **Nothing is dropped.** The lists grow by two keys per restart and are not
 *   capped, because a cap is a decision to make one lifetime's receipts
 *   unverifiable — exactly the defect this closes — and the cure for a store old
 *   enough for that to matter is the officer's export (§3.7), not a shorter list.
 *
 * ## Why the claim and not the store
 *
 * The keys have to be published by the node, which means they have to be known
 * before `identity.json` is built, which is before anything has read a receipt.
 * The sealed claim is already what the node refuses to start without when it
 * cannot open it, and that refusal is what makes the history something a host
 * operator cannot quietly shorten (ADR-010 §3.2).
 */
@Injectable()
export class ProcessKeyHistory {
  readonly #log = new Logger(ProcessKeyHistory.name);
  #retiredIdentity: RetiredPublicKey[] = [];
  #retiredReceipt: RetiredPublicKey[] = [];
  #opened: Promise<void> | null = null;

  constructor(@Inject(SigningKeyService) private readonly signing: SigningKeyService) {}

  /**
   * Record this process's keys and read the history they succeed. Idempotent.
   *
   * Called once, by the service that generates the keys, before it builds the
   * document that publishes them — and memoised rather than repeated, because
   * `rebuild()` re-publishes the same document after a signing-key rotation and a
   * second retirement there would retire this process's own keys while it is
   * still signing with them.
   */
  async ensure(keys: PublishedProcessKeys): Promise<void> {
    this.#opened ??= this.#open(keys);
    await this.#opened;
  }

  async #open(keys: PublishedProcessKeys): Promise<void> {
    const sealed = this.#sealed;
    if (sealed === null) return;

    await sealed.ensure(STATE_VERSION);
    const stored = await sealed.get<StoredProcessKeys>(PROCESS_KEYS_PATH, 0);
    const previous = stored?.current;

    this.#retiredIdentity = await verifiedList(stored?.retiredIdentity, 'retiredIdentity');
    this.#retiredReceipt = await verifiedList(stored?.retiredReceipt, 'retiredReceipt');

    if (previous !== undefined && previous.identity.kid !== keys.identity.kid) {
      // The process that published those keys is gone — this one holds neither
      // private half, and two ES256 keys with one thumbprint is not a thing that
      // happens, so a differing `kid` is a differing lifetime. `retiredAt` is
      // this start and not the end of that process: no later process can know
      // when an earlier one stopped, and a timestamp invented for it would be a
      // fact about something nobody observed.
      const retiredAt = new Date().toISOString();
      this.#retiredIdentity = [
        ...this.#retiredIdentity,
        { ...previous.identity, instance: previous.instance, retiredAt },
      ];
      this.#retiredReceipt = [...this.#retiredReceipt, { ...previous.receipt, instance: previous.instance, retiredAt }];
      this.#log.log(
        `the keys of instance ${previous.instance} (identity ${previous.identity.kid}, receipt ${previous.receipt.kid}) are retired and published, so the receipts that process signed stay checkable`,
      );
    }

    await sealed.put(PROCESS_KEYS_PATH, 0, {
      current: { instance: keys.instance, identity: keys.identity, receipt: keys.receipt },
      retiredIdentity: this.#retiredIdentity,
      retiredReceipt: this.#retiredReceipt,
    } satisfies StoredProcessKeys);
  }

  /**
   * The state volume, or `null` on a deployment that has none.
   *
   * The signing key's own answer, read through the service that owns it rather
   * than re-derived from the configuration: "this deployment holds applied state"
   * is one decision, taken from the officer's signature over
   * `trust.identityProvider`, and two places deciding it separately is how a node
   * ends up with half a claim.
   */
  get #sealed(): SealedState | null {
    return this.signing.sealed;
  }

  /** The public halves `identity.json` publishes (ADR-006 decision 3, SUP-1430). */
  get published(): { retiredIdentity: RetiredPublicKey[]; retiredReceipt: RetiredPublicKey[] } {
    return { retiredIdentity: [...this.#retiredIdentity], retiredReceipt: [...this.#retiredReceipt] };
  }
}

/** One process's published keys: public halves and the instance that served them. */
export interface PublishedProcessKeys {
  instance: string;
  identity: { kid: string; publicJwk: JWK };
  receipt: { kid: string; publicJwk: JWK };
}

export const PROCESS_KEYS_PATH = `${STATE_VERSION}/process-keys.json`;

interface StoredProcessKeys {
  /** The keys in force when this was written. Absent only before the first start. */
  current?: PublishedProcessKeys;
  retiredIdentity: RetiredPublicKey[];
  retiredReceipt: RetiredPublicKey[];
}

/**
 * A stored list, with every key held to the id it travels under.
 *
 * The claim is sealed, so these bytes are this deployment's own — but the node
 * refuses to start on state it cannot read, and a `kid` that is not the
 * thumbprint of the key beside it is state it cannot read: publishing it would
 * make `identity.json` vouch for a signature the key it names cannot have made.
 * The same check {@link SigningKeyService} makes of a sealed signing key, for the
 * same reason.
 */
async function verifiedList(
  stored: readonly RetiredPublicKey[] | undefined,
  field: string,
): Promise<RetiredPublicKey[]> {
  const keys: RetiredPublicKey[] = [];
  for (const entry of stored ?? []) {
    const thumbprint = await calculateJwkThumbprint(entry.publicJwk, 'sha256');
    if (thumbprint !== entry.kid) {
      throw new Error(
        `the sealed ${field} key ${entry.kid} is not the thumbprint of the key it labels (${thumbprint}); the node will not start on state it cannot read`,
      );
    }
    keys.push(entry);
  }
  return keys;
}
