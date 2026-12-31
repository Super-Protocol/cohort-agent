import type { ConsoleRole } from '@cohort-agent/schemas';
import { applyDecorators, SetMetadata } from '@nestjs/common';

export const REQUIRED_ROLE = 'cohort:required-role';
export const REQUIRES_FRESH_AUTH = 'cohort:requires-fresh-auth';
export const PUBLIC_ON_LOOPBACK = 'cohort:public-on-loopback';

/**
 * The role a route needs, and whether it needs a fresh authentication with it.
 *
 * On the handler, next to the route, because the appendix of ADR-010 names a role
 * per path and a table in a second file would be a second answer to the same
 * question. The guard reads it; the dashboard's own copy of the same table
 * (`apps/dashboard/src/lib/operator.ts`) is a convenience that decides which
 * control to draw and never what the node allows.
 *
 * `fresh` is ADR-010 §1.2's step-up: an officer's **write** needs an `auth_time`
 * inside ten minutes, which a silent refresh does not move. It is not on a read,
 * including an officer's read: a person looking at a screen has authorized
 * nothing.
 */
export function RequiresRole(role: ConsoleRole, options: { fresh?: boolean } = {}) {
  return applyDecorators(
    SetMetadata(REQUIRED_ROLE, role),
    ...(options.fresh === true ? [SetMetadata(REQUIRES_FRESH_AUTH, true)] : []),
  );
}

/**
 * A console route that is served without a token, on loopback, by design.
 *
 * There is exactly one — `GET /internal/console/identity-provider` — and it has
 * to be, because a sign-in page cannot be drawn before anybody is signed in
 * without knowing which provider to send them to (ADR-010 §1.3). What it
 * discloses is what the pack's signed trust section already discloses to every
 * container of this Pod: an issuer, a client id and a display name. The client
 * secret is not in that section and is never served here.
 *
 * The marker is explicit so that forgetting `@RequiresRole` on a new console
 * route does not open it: everything under `/internal/console` and
 * `/internal/session` that carries neither decorator is refused by the guard.
 */
export function PublicOnLoopback() {
  return SetMetadata(PUBLIC_ON_LOOPBACK, true);
}
