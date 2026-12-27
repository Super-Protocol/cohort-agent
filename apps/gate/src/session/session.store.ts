import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';

/**
 * Sessions the gate admitted.
 *
 * A session exists only after the caller's evidence verified and it proved possession of the
 * key its identity document lists, so holding one is the gate's record of "both checks passed
 * for this exact exchange request". The passport issued at ADMITTED (SUP-1247) replaces this
 * as the thing a caller presents; until then the session id is what `/a2a` requires.
 */
export interface AdmittedSession {
  id: string;
  callerHost: string;
  callerKeyId: string;
  exchangeHash: string;
  admittedAt: number;
  expiresAt: number;
}

@Injectable()
export class SessionStore {
  readonly #sessions = new Map<string, AdmittedSession>();

  constructor(private readonly ttlMs = 15 * 60_000) {}

  admit(params: { callerHost: string; callerKeyId: string; exchangeHash: string }, now = Date.now()): AdmittedSession {
    const session: AdmittedSession = {
      id: randomBytes(24).toString('base64url'),
      callerHost: params.callerHost,
      callerKeyId: params.callerKeyId,
      exchangeHash: params.exchangeHash,
      admittedAt: now,
      expiresAt: now + this.ttlMs,
    };
    this.#sessions.set(session.id, session);
    return session;
  }

  find(id: string | undefined, now = Date.now()): AdmittedSession | null {
    if (!id) return null;
    const session = this.#sessions.get(id);
    if (!session) return null;
    if (now > session.expiresAt) {
      this.#sessions.delete(id);
      return null;
    }
    return session;
  }

  forget(id: string): void {
    this.#sessions.delete(id);
  }

  /**
   * Every session this gate currently holds.
   *
   * `find` can only answer about an id somebody already has, so it cannot say
   * "this handshake admitted nothing" — a refused handshake hands back no id, and
   * a lookup of one that was never issued passes whatever the store does. This
   * is the store's own state, which is what that claim is about; the gate's
   * request path does not read it, the suites do, and the session budget (Q13,
   * SUP-1244) is what will.
   */
  live(now = Date.now()): readonly AdmittedSession[] {
    return [...this.#sessions.values()].filter((session) => now <= session.expiresAt);
  }
}
