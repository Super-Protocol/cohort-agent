import { describe, expect, it } from 'vitest';
import { NonceStore } from '../nonce.js';

const caller = { callerHost: 'clinic.example', callerKeyId: 'kid-1', exchangeHash: 'sha256/abc' };

describe('NonceStore', () => {
  it('issues a nonce bound to the caller that asked for it', () => {
    const store = new NonceStore();
    const record = store.issue(caller);
    expect(record.nonce).toHaveLength(43);
    expect(record.callerHost).toBe('clinic.example');
    expect(record.exchangeHash).toBe('sha256/abc');
  });

  it('spends a nonce exactly once', () => {
    const store = new NonceStore();
    const { nonce } = store.issue(caller);
    expect(store.claim(nonce).ok).toBe(true);
    const replay = store.claim(nonce);
    expect(replay).toEqual({ ok: false, reason: 'unknown' });
  });

  it('refuses a nonce older than its window and does not leave it claimable', () => {
    let now = 1_000;
    const store = new NonceStore({ ttlMs: 60_000, now: () => now });
    const { nonce } = store.issue(caller);
    now += 60_001;
    expect(store.claim(nonce)).toEqual({ ok: false, reason: 'expired' });
    expect(store.claim(nonce)).toEqual({ ok: false, reason: 'unknown' });
  });

  it('does not know a nonce it never issued', () => {
    expect(new NonceStore().claim('made-up')).toEqual({ ok: false, reason: 'unknown' });
  });

  it('prunes what has expired', () => {
    let now = 0;
    const store = new NonceStore({ ttlMs: 1_000, now: () => now });
    store.issue(caller);
    store.issue(caller);
    now = 2_000;
    store.prune();
    expect(store.size).toBe(0);
  });
});
