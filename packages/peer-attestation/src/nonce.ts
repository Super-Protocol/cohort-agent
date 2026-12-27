import { randomBytes } from './webcrypto.js';

/**
 * Gate nonces: single use, short lived, and never issued to a caller twice.
 *
 * A nonce is the callee's contribution to the handshake proof. Replay protection is the whole
 * point, so a used nonce is deleted the moment it is spent rather than marked.
 *
 * Whatever the callee learned while it was verifying the caller travels in `context`, under the
 * same expiry. A second map beside this one would be a map nothing prunes: a caller that is
 * verified and then never proves would leave its entry there for the life of the process.
 */
export interface NonceRecord<T = undefined> {
  nonce: string;
  callerHost: string;
  callerKeyId: string;
  exchangeHash: string;
  issuedAt: number;
  expiresAt: number;
  context: T;
}

export const DEFAULT_NONCE_TTL_MS = 60_000;

export type NonceClaim<T = undefined> =
  | { ok: true; record: NonceRecord<T> }
  | { ok: false; reason: 'unknown' | 'expired' };

export class NonceStore<T = undefined> {
  readonly #records = new Map<string, NonceRecord<T>>();
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_NONCE_TTL_MS;
    this.#now = options.now ?? (() => Date.now());
  }

  issue(params: { callerHost: string; callerKeyId: string; exchangeHash: string; context: T }): NonceRecord<T> {
    this.prune();
    const issuedAt = this.#now();
    const record: NonceRecord<T> = {
      nonce: Buffer.from(randomBytes(32)).toString('base64url'),
      callerHost: params.callerHost,
      callerKeyId: params.callerKeyId,
      exchangeHash: params.exchangeHash,
      issuedAt,
      expiresAt: issuedAt + this.#ttlMs,
      context: params.context,
    };
    this.#records.set(record.nonce, record);
    return record;
  }

  /** Spends a nonce. A second attempt with the same value reports it as unknown. */
  claim(nonce: string): NonceClaim<T> {
    const record = this.#records.get(nonce);
    if (!record) return { ok: false, reason: 'unknown' };
    this.#records.delete(nonce);
    if (this.#now() > record.expiresAt) return { ok: false, reason: 'expired' };
    return { ok: true, record };
  }

  /** Drops expired records. Called on every issue, so the store cannot grow unbounded. */
  prune(): void {
    const now = this.#now();
    for (const [nonce, record] of this.#records) {
      if (now > record.expiresAt) this.#records.delete(nonce);
    }
  }

  get size(): number {
    return this.#records.size;
  }
}
