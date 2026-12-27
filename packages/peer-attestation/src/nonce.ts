import { randomBytes } from './webcrypto.js';

/**
 * Gate nonces: single use, short lived, and never issued to a caller twice.
 *
 * A nonce is the callee's contribution to the handshake proof. Replay protection is the whole
 * point, so a used nonce is deleted the moment it is spent rather than marked.
 */
export interface NonceRecord {
  nonce: string;
  callerHost: string;
  callerKeyId: string;
  exchangeHash: string;
  issuedAt: number;
  expiresAt: number;
}

export const DEFAULT_NONCE_TTL_MS = 60_000;

export type NonceClaim = { ok: true; record: NonceRecord } | { ok: false; reason: 'unknown' | 'expired' };

export class NonceStore {
  readonly #records = new Map<string, NonceRecord>();
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_NONCE_TTL_MS;
    this.#now = options.now ?? (() => Date.now());
  }

  issue(params: { callerHost: string; callerKeyId: string; exchangeHash: string }): NonceRecord {
    const issuedAt = this.#now();
    const record: NonceRecord = {
      nonce: Buffer.from(randomBytes(32)).toString('base64url'),
      callerHost: params.callerHost,
      callerKeyId: params.callerKeyId,
      exchangeHash: params.exchangeHash,
      issuedAt,
      expiresAt: issuedAt + this.#ttlMs,
    };
    this.#records.set(record.nonce, record);
    return record;
  }

  /** Spends a nonce. A second attempt with the same value reports it as unknown. */
  claim(nonce: string): NonceClaim {
    const record = this.#records.get(nonce);
    if (!record) return { ok: false, reason: 'unknown' };
    this.#records.delete(nonce);
    if (this.#now() > record.expiresAt) return { ok: false, reason: 'expired' };
    return { ok: true, record };
  }

  /** Drops expired records. Cheap to call on every issue; nothing depends on it running. */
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
