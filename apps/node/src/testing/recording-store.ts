import type { ReceiptStore } from '@cohort-agent/receipts';

/**
 * The receipt store a unit test hands to a service under test.
 *
 * It writes nothing: the real store is an append-only directory inside the
 * workload, and a unit test of the egress gateway has none. What a suite asserts
 * on is **which** store was written to, which is the whole of SUP-1437 — a
 * payload filed under one session while its `egress.message` span is filed under
 * another leaves `verify` with a span citing a file that is in somebody else's
 * bundle.
 *
 * The one rule it does keep is the one the real store keeps: re-putting the same
 * hash with other bytes is a violation, so a spec cannot pass by overwriting.
 */
export class RecordingStore {
  /** The messages this store was handed, by `message.hash`, in order. */
  readonly messages = new Map<string, unknown>();

  constructor(readonly sessionId: string) {}

  async putMessage(hash: string, payload: unknown): Promise<void> {
    const existing = this.messages.get(hash);
    if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(payload)) {
      throw new Error(`messages/${hash}.json is already in the bundle with other bytes`);
    }
    this.messages.set(hash, payload);
  }

  /** The hashes written here, which is what a spec compares against the spans. */
  get hashes(): string[] {
    return [...this.messages.keys()];
  }

  /** `ReceiptStore` carries private fields, so the cast is the only way to pass this. */
  get asStore(): ReceiptStore {
    return this as unknown as ReceiptStore;
  }
}
