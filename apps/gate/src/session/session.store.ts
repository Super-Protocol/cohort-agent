import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';

/**
 * Sessions the gate admitted.
 *
 * A session exists only after the caller's evidence verified, it proved possession of the key
 * its identity document lists, and the node accepted the passport chain it presented — so
 * holding one is the gate's record of "every check passed for this exact exchange request".
 * `passportJti` is the link the node admitted it under, so a later A2A request can be tied to
 * the chain a session budget counts against (Q13) without the gate reading a token.
 */
export interface AdmittedSession {
  id: string;
  callerHost: string;
  callerKeyId: string;
  exchangeHash: string;
  /** `jti` of the passport this session was admitted under, when the node reported one. */
  passportJti?: string;
  admittedAt: number;
  expiresAt: number;
}

@Injectable()
export class SessionStore {
  readonly #sessions = new Map<string, AdmittedSession>();

  constructor(private readonly ttlMs = 15 * 60_000) {}

  admit(
    params: { callerHost: string; callerKeyId: string; exchangeHash: string; passportJti?: string },
    now = Date.now(),
  ): AdmittedSession {
    const session: AdmittedSession = {
      id: randomBytes(24).toString('base64url'),
      callerHost: params.callerHost,
      callerKeyId: params.callerKeyId,
      exchangeHash: params.exchangeHash,
      ...(params.passportJti === undefined ? {} : { passportJti: params.passportJti }),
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
   * SUP-1244) is what will — keyed by the passport chain each session records.
   */
  live(now = Date.now()): readonly AdmittedSession[] {
    return [...this.#sessions.values()].filter((session) => now <= session.expiresAt);
  }
}
