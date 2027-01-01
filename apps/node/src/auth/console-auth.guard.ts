import { CONSOLE_ROLES, type ConsoleRole } from '@cohort-agent/schemas';
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { CONSOLE_ACTOR } from './console-actor.js';
import { PUBLIC_ON_LOOPBACK, REQUIRED_ROLE, REQUIRES_FRESH_AUTH } from './require-role.decorator.js';
import { authenticationIsFresh, type TokenRefusal, type TokenValidator } from './token-validator.js';
import { CONSOLE_TOKEN_VALIDATOR } from './token-validator.provider.js';

/** The two prefixes ADR-010 §1.5 puts behind the login, including for `viewer`. */
const GUARDED_PREFIXES = ['/internal/console', '/internal/session'] as const;

/** The ladder, as a rank, so a 403 can name the role the path needs. */
const RANK: Record<ConsoleRole, number> = { viewer: 0, operator: 1, officer: 2 };

/**
 * The door in front of the operator console, and the node's only one
 * (ADR-010 §1.2).
 *
 * It is a global guard rather than one applied per controller, and that is the
 * decision this class is: **a console route that carries no decorator is
 * refused**, not served. `/internal/*` holds two surfaces in the same namespace —
 * the console and the session the dashboard reads, which are a person's, and the
 * handshake, the exchange and `/internal/a2a`, which are this Pod's own gate's
 * and carry no human token at all. A guard that opted routes in would have left
 * the next console route open until somebody remembered the decorator; this one
 * leaves it closed until somebody declares a role for it.
 *
 * ## A node whose pack names no identity provider
 *
 * It allows everything, exactly as `main` did before stage 2. That is ADR-010's
 * last consequence and it is what keeps the recording stand valid while the
 * console is built: the writes on such a node still only record proposals, and
 * there is no provider to authenticate anybody against. The decision is the
 * **signed pack's** — `trust.identityProvider` — and not an environment variable,
 * so a deployment cannot turn the door off.
 */
@Injectable()
export class ConsoleAuthGuard implements CanActivate {
  readonly #log = new Logger(ConsoleAuthGuard.name);

  constructor(
    @Inject(CONSOLE_TOKEN_VALIDATOR) private readonly validator: TokenValidator | null,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<{ url?: string; headers?: Record<string, unknown> }>();
    const path = pathOf(request.url);
    if (!GUARDED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return true;

    const handler = context.getHandler();
    if (this.reflector.get<boolean>(PUBLIC_ON_LOOPBACK, handler) === true) return true;
    // No provider: this deployment is the read-only product of ADR-009 and every
    // route behaves as it did before stage 2.
    if (this.validator === null) return true;

    const required = this.reflector.get<ConsoleRole>(REQUIRED_ROLE, handler);
    if (required === undefined) {
      /* Not a 403: nobody can obtain the role that would open it, because there
         is no role. It is a defect in this node, and it says so rather than
         implying the caller could have sent something better. */
      this.#log.error(`${path} declares neither a role nor @PublicOnLoopback; refusing it closed`);
      throw new HttpException({ status: 'no-role-declared', path }, HttpStatus.INTERNAL_SERVER_ERROR);
    }

    const verdict = await this.validator.verify(bearerOf(request.headers));
    if (!verdict.ok) throw refusal(verdict.refusal, required);

    const { actor } = verdict;
    if (RANK[actor.role] < RANK[required]) {
      throw new ForbiddenException({ status: 'forbidden', reason: 'role', requiredRole: required, role: actor.role });
    }
    if (this.reflector.get<boolean>(REQUIRES_FRESH_AUTH, handler) === true && !authenticationIsFresh(actor)) {
      /* The person holds the role and the token is current; what is stale is the
         authentication behind it. The dashboard re-authenticates with
         `prompt=login` and comes back (ADR-010 §6), so the answer names the fact
         rather than the role. */
      throw new ForbiddenException({
        status: 'forbidden',
        reason: 'stale-auth',
        requiredRole: required,
        role: actor.role,
      });
    }

    (request as Record<string, unknown>)[CONSOLE_ACTOR] = actor;
    return true;
  }
}

/**
 * The status code each refusal is.
 *
 * 401 for everything about the token itself, 403 for a token that verified and
 * carries no authority, and 503 for the two about the identity provider — which
 * are the node's own answer about the provider and not anything the caller can
 * fix by sending a different token. The sign-in screen draws a different screen
 * for each (SUP-1389, SUP-1422), which is why the reason travels with the code.
 *
 * The two provider answers are kept apart all the way to the screen. An
 * unreachable provider is an outage somebody waits out; a provider whose own
 * deployment is not the version this organization approved is a replaced
 * Keycloak, and the person who can do something about it is an officer. One 503
 * would have sent both to the same page and told the second one to wait.
 */
function refusal(reason: TokenRefusal, requiredRole: ConsoleRole): HttpException {
  if (reason === 'no-role') {
    return new ForbiddenException({ status: 'forbidden', reason, requiredRole, roles: [...CONSOLE_ROLES] });
  }
  if (reason === 'provider-unreachable') {
    return new HttpException({ status: 'identity-provider-unreachable' }, HttpStatus.SERVICE_UNAVAILABLE);
  }
  if (reason === 'provider-unattested') {
    return new HttpException({ status: 'identity-provider-unattested' }, HttpStatus.SERVICE_UNAVAILABLE);
  }
  return new UnauthorizedException({ status: 'unauthorized', reason });
}

/** The bearer token, by the one spelling RFC 6750 gives it. */
function bearerOf(headers: Record<string, unknown> | undefined): string | undefined {
  const header = headers?.authorization;
  if (typeof header !== 'string') return undefined;
  const match = /^Bearer (.+)$/i.exec(header.trim());
  return match?.[1];
}

function pathOf(url: string | undefined): string {
  const path = (url ?? '').split('?')[0] ?? '';
  // Express hands the guard the path as the request line carried it; a trailing
  // slash is the same route and must not slip past a prefix comparison.
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}
