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
  /**
   * The session the caller is running, where its hello named one
   * (ADR-010 §5.1).
   *
   * Recorded beside the caller's hostname because the pair is what
   * {@link SessionStore.callerOf} holds a reuse to: an id is caller-chosen and
   * sits outside the proof's binding until Q23, so one caller may not file under
   * an id another caller is already filing under.
   */
  requesterSessionId?: string;
  admittedAt: number;
  expiresAt: number;
}

@Injectable()
export class SessionStore {
  readonly #sessions = new Map<string, AdmittedSession>();

  constructor(private readonly ttlMs = 15 * 60_000) {}

  admit(
    params: {
      callerHost: string;
      callerKeyId: string;
      exchangeHash: string;
      passportJti?: string;
      requesterSessionId?: string;
    },
    now = Date.now(),
  ): AdmittedSession {
    const session: AdmittedSession = {
      id: randomBytes(24).toString('base64url'),
      callerHost: params.callerHost,
      callerKeyId: params.callerKeyId,
      exchangeHash: params.exchangeHash,
      ...(params.passportJti === undefined ? {} : { passportJti: params.passportJti }),
      ...(params.requesterSessionId === undefined ? {} : { requesterSessionId: params.requesterSessionId }),
      admittedAt: now,
      expiresAt: now + this.ttlMs,
    };
    this.#sessions.set(session.id, session);
    return session;
  }

  /**
   * Which caller is already filing under a requester session id, if any
   * (ADR-010 §5.1).
   *
   * The id travels outside the `HandshakeProve` binding until Q23, so it is a
   * caller's claim and not a proven fact. What this makes checkable is the one
   * thing that matters without the binding: an id belongs to **one** caller for as
   * long as a live session carries it. A second caller naming the same id is
   * refused — not because the id is precious, but because two peers' receipts
   * merged under one session would be a bundle whose spans contradict each other
   * and whose reader has no way to tell which half to believe.
   *
   * Expired sessions are not consulted: the id is free again once the session that
   * held it is gone, which is what lets a deployment re-run a study after the gate
   * session lifetime without inventing a new id.
   *
   * **Checked at the hello, held at the prove.** A session is recorded when the
   * proof admits, so two callers racing the same id between their helloes are both
   * challenged and both admitted. That is accepted rather than locked: the id is a
   * filing hint no decision depends on, a lock across a two-round protocol would be
   * a lock a caller can hold by not finishing, and what the race costs is two
   * callers filing into one store — which the Q23 binding closes properly by making
   * the id part of the proof (CTO review of SUP-1403).
   */
  callerOf(requesterSessionId: string, now = Date.now()): string | null {
    const holder = this.live(now).find((session) => session.requesterSessionId === requesterSessionId);
    return holder?.callerHost ?? null;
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
