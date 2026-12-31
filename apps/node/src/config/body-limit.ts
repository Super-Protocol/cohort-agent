/**
 * How large a JSON body this node accepts (ADR-010 §3.7).
 *
 * Express defaults to 100 kB, which is ample for every console write there has
 * ever been — a boundary apply is a sentence and a settings apply is five
 * numbers — and is **smaller than an archive**. `POST /internal/console/import`
 * takes the whole of both chains with every generation's signed policy set in it:
 * the Clinic's own archive after four generations is already 118 kB, and an
 * organization that has applied a boundary fifty times carries fifty copies of a
 * signed set. A node that refused its own export with a 413 would be a node whose
 * recovery path works until the first organization uses it.
 *
 * 16 MB, and the figure is here rather than at the call site because it is a
 * decision and not a default: it is roughly two orders of magnitude above a
 * present-day archive, so the claim's own 1 Gi and the prune of §3.1 run out long
 * before this does, and it is still a bound — an unbounded body on a route that
 * parses officer-supplied JSON *inside the enclave* would be an allocation a
 * caller chooses the size of.
 *
 * What makes the wider limit affordable on every other route is where the node
 * listens: `127.0.0.1` only, with every request from a peer arriving through the
 * gate and every `/internal/console/*` route behind a verified access token
 * (ADR-010 §1.2). The surface this widens is the Pod's own.
 */
export const JSON_BODY_LIMIT = '16mb';
