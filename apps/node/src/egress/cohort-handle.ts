/**
 * The cohort handle of an exchange.
 *
 * Derived from the exchange hash rather than drawn at random, because both sides have to arrive at
 * the same handle without a message carrying one: the responder is the side that prepares a PSI
 * party under it, and the requester is the side that names it in a round. It is an identifier and
 * not a capability — it is in the published session bundle, and `PsiSessionService` binds a round
 * to the session the gate admitted rather than to the handle for exactly that reason — so deriving
 * it leaks nothing the bundle does not already publish.
 *
 * Its own file, and not the controller's or the session's, because both the inbound path and the
 * driver need it and a shared import between those two would be a cycle.
 *
 * `common.schema.json#/$defs/cohortHandle` admits 32 to 64 hex; this is the first 32 of the 64 the
 * exchange hash has.
 */
export function cohortHandleFor(exchangeHash: string): string {
  return exchangeHash.slice(0, 32);
}
