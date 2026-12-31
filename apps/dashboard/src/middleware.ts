import { type NextRequest, NextResponse } from 'next/server';

import { PATHNAME_HEADER } from '@/server/request-path';

/**
 * The one thing the middleware does: tell the server components which path they
 * are rendering.
 *
 * It does **not** decide who may in. That was the first shape of this file and it
 * was wrong: whether this console has a door at all is the node's signed pack's
 * answer (`trust.identityProvider`), and ADR-010's last consequence is that a
 * deployment whose pack names none behaves exactly as it did before stage 2. A
 * middleware that redirected every browser without a cookie put a sign-in page in
 * front of the recording stand, which has no provider and no sign-in to offer.
 *
 * Next runs middleware on the edge runtime, where neither the session store nor a
 * read of the node is available — the store mints identifiers with `node:crypto`
 * and reads the pack from disk — so the decision belongs where those are, in the
 * Node.js runtime. `src/server/console-gate.ts` makes it once, in the root layout,
 * in front of every page; the API routes that serve the screens make it for
 * themselves, because an API route answers a fetch with a status rather than a
 * page.
 *
 * Next does not give a layout the path it is rendering, which is why this header
 * exists: the gate has to let the sign-in page itself through, and a gate that
 * could not tell which page it was in front of would redirect it to itself.
 */
export function middleware(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  headers.set(PATHNAME_HEADER, request.nextUrl.pathname);
  return NextResponse.next({ request: { headers } });
}

/**
 * Everything but the assets and the probe.
 *
 * `/api/healthz` is the chart's probe and must answer while nobody is signed in,
 * or the Pod never becomes ready; `/_next/*` and the favicon are what the sign-in
 * page is drawn from. Neither needs a path header, and keeping them out of the
 * matcher keeps a request for a font from running any of this.
 */
export const config = {
  matcher: ['/((?!api/healthz|_next/|favicon.ico).*)'],
};
