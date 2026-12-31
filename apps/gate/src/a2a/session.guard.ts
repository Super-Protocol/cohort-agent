import { CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { SessionStore } from '../session/session.store.js';
import { AppliedTrustReader } from '../trust/applied-trust.service.js';

/** The header an admitted caller presents on every later request. */
export const SESSION_HEADER = 'x-cohort-session';

/**
 * Nothing reaches `node` without a session the gate admitted.
 *
 * A session is only created after the caller's evidence verified and it proved possession of
 * its identity key, so this guard is where "the gate admits nothing before both checks pass"
 * is enforced for every request that is not part of the handshake itself.
 *
 * Since ADR-010 §4.4 it is also where a revoked peer's session stops being one:
 * the applied trust is pulled from the node on every request, and the closures
 * that document lists are what empties the store. The gate has no route anybody
 * could push a closure to — it binds `0.0.0.0` — so pulling is the only direction
 * this can work in.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(SessionStore) private readonly sessions: SessionStore,
    @Inject(AppliedTrustReader) private readonly appliedTrust: AppliedTrustReader,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { cohortSession?: unknown }>();
    /* The applied trust is read before the session is looked up, not after: a
       revoke closes that peer's sessions, and the closures travel in the document
       this read fetches (ADR-010 §4.4). Looking the session up first would find a
       session the very read about to happen is there to drop. */
    const unavailable = await this.appliedTrust.refresh();
    if (unavailable !== null) {
      throw new ForbiddenException({
        outcome: 'ERROR',
        stage: 'pre-check',
        reason: 'engine.failure',
        detail: unavailable,
      });
    }
    const session = this.sessions.find(headerValue(request.headers[SESSION_HEADER]));
    if (!session) {
      throw new ForbiddenException({
        outcome: 'BLOCKED',
        stage: 'proof',
        reason: 'proof.nonce-unknown',
        detail: 'this request carries no session admitted by this gate',
      });
    }
    request.cohortSession = session;
    return true;
  }
}

function headerValue(raw: string | string[] | undefined): string | undefined {
  if (Array.isArray(raw)) return raw[0];
  return raw;
}
