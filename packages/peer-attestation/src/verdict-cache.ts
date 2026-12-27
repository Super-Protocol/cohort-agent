import type { VerifiedEndpoint, VerifiedPeer } from './types.js';

/**
 * Successful verdicts, reused for a few seconds.
 *
 * Entries are keyed `host::digest` like the marketplace gatekeeper's cache, so a deployment
 * republished against a different digest is judged at once rather than coasting on the previous
 * answer. The pinned fingerprint is stored in the entry and compared on every read: a verdict
 * reached over one channel says nothing about a peer reached over another, and reusing it
 * there would reintroduce exactly the time-of-check/time-of-use gap the pinned channel closes.
 */
export class VerdictCache<T extends VerifiedEndpoint = VerifiedPeer> {
  readonly #entries = new Map<string, { at: number; peer: T }>();
  readonly #ttlMs: number;

  constructor(ttlMs = 30_000) {
    this.#ttlMs = ttlMs;
  }

  /** The live verdict for this host reached on this very channel, if there is one. */
  find(hostname: string, tlsFingerprint: string, now: number): T | null {
    const prefix = `${hostname}::`;
    for (const [entryKey, entry] of this.#entries) {
      if (!entryKey.startsWith(prefix)) continue;
      if (now - entry.at >= this.#ttlMs) {
        this.#entries.delete(entryKey);
        continue;
      }
      if (entry.peer.tlsFingerprint === tlsFingerprint) return entry.peer;
    }
    return null;
  }

  set(peer: T, now: number): void {
    this.#entries.set(`${peer.hostname}::${peer.evidenceDigest}`, { at: now, peer });
  }

  forget(hostname: string): void {
    const prefix = `${hostname}::`;
    for (const entryKey of [...this.#entries.keys()]) {
      if (entryKey.startsWith(prefix)) this.#entries.delete(entryKey);
    }
  }

  clear(): void {
    this.#entries.clear();
  }
}
