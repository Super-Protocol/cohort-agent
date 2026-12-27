import { CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { SessionStore } from '../session/session.store.js';

/** The header an admitted caller presents on every later request. */
export const SESSION_HEADER = 'x-cohort-session';

/**
 * Nothing reaches `node` without a session the gate admitted.
 *
 * A session is only created after the caller's evidence verified and it proved possession of
 * its identity key, so this guard is where "the gate admits nothing before both checks pass"
 * is enforced for every request that is not part of the handshake itself.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(SessionStore) private readonly sessions: SessionStore) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request & { cohortSession?: unknown }>();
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
