'use client';

import { useEffect, useState } from 'react';

import { type ProductRead, subscribeToProduct, type Unavailable } from '@/lib/product/stream';

/**
 * Which `?state=` the sign-in page should draw, per reason there is no screen.
 *
 * `unreachable` is deliberately absent: it is the one reason that is about the
 * node rather than the person, and the screen waits it out.
 */
const SIGN_IN_STATE: Partial<Record<Unavailable, string>> = {
  'signed-out': 'signedOut',
  'no-role': 'noRole',
  rejected: 'rejected',
  'provider-unattested': 'providerUnattested',
};

/**
 * This node's product state, for as long as the screen is open.
 *
 * `null` is "nothing yet" — the first read has not arrived — and is a different
 * state from `unavailable`, which is the node having failed to answer. Neither is
 * ever a stale state: nothing is kept across a drop, so a node that goes away
 * takes its screen with it instead of leaving the last one up (SUP-1294).
 *
 * The subscription is shared by every product screen, which is why there is one
 * stream and not one per screen: the Session Room, the console and the receipts
 * view read the same five documents on the same tick, and a rail a second ahead
 * of the perimeter it belongs to would be two answers to one question.
 *
 * Four of the five `unavailable` states are acted on here rather than returned
 * for a screen to render, because all four are answered by a **screen in front
 * of the door** and none of them is the node failing:
 *
 * | state | the sign-in screen it needs |
 * |---|---|
 * | `signed-out` | the session ended under an open screen (ADR-010 §1.5) |
 * | `no-role` | the account holds none of the three roles — an officer grants one |
 * | `rejected` | the node refused the token: issuer settings against the provider |
 * | `provider-unattested` | the provider's own deployment is not the approved version (§6) |
 *
 * Sending every screen there from one place is what keeps it from being a decision
 * six components make differently, and it is why the `noRole` screen SUP-1389
 * designed is now reachable at all. The state is returned as well, so the screen
 * says something true for the moment the navigation takes rather than saying
 * nothing.
 *
 * `unreachable` stays a screen: the node is expected back, the subscription keeps
 * retrying, and there is nowhere to send anybody.
 */
export function useProduct(source = '/api/product'): ProductRead | null {
  const [read, setRead] = useState<ProductRead | null>(null);

  useEffect(() => subscribeToProduct({ source, open: (url) => new EventSource(url), onRead: setRead }), [source]);

  useEffect(() => {
    if (read === null || !('unavailable' in read)) return;
    const state = SIGN_IN_STATE[read.unavailable];
    if (state !== undefined) window.location.assign(`/sign-in?state=${state}`);
  }, [read]);

  return read;
}
