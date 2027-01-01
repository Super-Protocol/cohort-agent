import type { ConsoleBoundary, ConsolePeers, SessionReceipt, SessionSummary } from '@cohort-agent/schemas';
import type { BoardState } from '@/lib/session';
import { type StreamSubscriptionOptions, subscribeToStream } from '@/lib/stream';
import type { VerifyReportRead } from '@/lib/verify-report';
import type { BundleSpan } from '@/server/bundle';

/**
 * Everything the product surface renders, as one read of this node.
 *
 * Five documents from the node (`docs/product-surface-contract.md`), the session
 * bundle it publishes, and the verify report the chart handed this container.
 * The session is the one that decides whether there is a screen at all; the rest
 * are each present or absent on their own, and each screen renders its own
 * absence rather than the whole surface going dark.
 */
export interface ProductState {
  /** The session, composed exactly as the audit board composes it (SUP-1249). */
  board: BoardState;
  /** One entry per receipt this node wrote, in the order it wrote them. */
  receipts: SessionReceipt[];
  /** The signed boundary: the sentence's slots and the Cedar files behind them. */
  boundary?: ConsoleBoundary;
  /** The peers the officer approved, and what this node observed of each. */
  peers?: ConsolePeers;
  /** The sessions this organization took part in. */
  sessions: SessionSummary[];
  /**
   * The spans of the published bundle, for the attributes and durations the
   * receipts view renders verbatim. Empty when the node publishes no bundle.
   */
  spans: BundleSpan[];
  /**
   * The organizations the published bundle carries, out of its own manifest.
   *
   * What a `verify` report a reader loads in the browser is matched against,
   * beside the session id: the anchor is per-organization, so a report that does
   * not name the organizations whose receipts are on this screen is a verdict
   * over somebody else's bundle (SUP-1355). Empty when the node publishes none.
   */
  participants: string[];
  /**
   * When the published bundle's receipts begin, out of the same manifest.
   *
   * The other half of the match: a report whose bundle had closed before this
   * instant is not a verdict over anything on this screen, whatever the session is
   * called — which is what stops a tab open across a redeploy from keeping
   * yesterday's verdict (SUP-1355). Empty when the node publishes no bundle.
   */
  bundleStartedAt: string;
  /** The last `verify` over this session, when one has been handed to this deployment. */
  verify?: VerifyReportRead;
}

/**
 * One state of the product stream, or the reason there is none.
 *
 * The same rule as the board's `BoardRead`: nothing is cached between reads, so
 * a node that goes away takes its screen with it rather than leaving the last
 * state up.
 */
export type ProductRead = { product: ProductState } | { unavailable: Unavailable };

/**
 * Why the screen has no state to render.
 *
 * Four facts, not one, because the screen does something different with each and
 * three of them are about the **person** rather than about the node:
 *
 * - `unreachable` — the node did not answer.
 * - `signed-out` — this browser's session has ended: the access token expired and
 *   could not be refreshed, or somebody signed out in another tab. ADR-010 §1.5
 *   answers that with the sign-in page and not with an error.
 * - `no-role` — the node verified the token and the account holds none of the
 *   three roles. The person needs an officer in the identity provider, and the
 *   sign-in screen says so (SUP-1389's `noRole`). It is the most common thing
 *   SUP-1384 will meet: a Keycloak account with only `default-roles-<realm>`.
 * - `rejected` — the node refused the token itself. The deployment's issuer
 *   settings and the provider disagree.
 * - `provider-unattested` — the node will read no key from this provider: its own
 *   deployment does not attest to the version this organization approved, which
 *   is the replaced Keycloak ADR-010 §6 refuses the way a replaced peer is
 *   refused (SUP-1422). Nobody's token is accepted until an officer approves the
 *   running version or the running version is taken down.
 *
 * The last three used to arrive as `unreachable`, about a node that was answering
 * (CTO review of PR #97, SUP-1422).
 */
export type Unavailable = 'unreachable' | 'signed-out' | 'no-role' | 'rejected' | 'provider-unattested';

export type ProductSubscriptionOptions = Omit<StreamSubscriptionOptions<ProductRead>, 'unreachable'>;

/**
 * Subscribes to the product stream and keeps the subscription alive.
 *
 * @returns the unsubscribe: cancels any pending retry and closes the connection.
 */
export function subscribeToProduct(options: ProductSubscriptionOptions): () => void {
  return subscribeToStream<ProductRead>({ ...options, unreachable: { unavailable: 'unreachable' } });
}
