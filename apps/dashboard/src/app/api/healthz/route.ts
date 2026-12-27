/**
 * Liveness, for the chart's probe and for the image smoke test.
 *
 * Deliberately says nothing about the node: the dashboard is up when it can
 * serve, and whether the node behind it is answering is what the board itself
 * reports. A health check that failed because a node was down would take the
 * screen off the air exactly when it has something to say.
 */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json({ status: 'ok', component: 'dashboard' });
}
