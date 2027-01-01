import { describe, expect, it } from 'vitest';

import { PUBLIC_RECEIPTS_PATH, publicProofsOf } from './public-proofs';

/**
 * Where a signed-out reader is sent (SUP-1418).
 *
 * The bug this file is the guard for was not a broken link — `/receipts` resolved
 * perfectly, to a `302` to the sign-in page the button was on. So the assertions
 * are about the **shape** of the destination rather than about a string: an
 * absolute URL, on a hostname that is not this console's, under the node's public
 * well-known surface. A relative path passes none of them, which is the point.
 */
describe('the public proofs a screen in front of the door may offer', () => {
  const hostname = 'cohort-rec-clinic.conf-apps.superprotocol.dev';

  it('points at the node hostname and not at a path on the console', () => {
    const proofs = publicProofsOf(hostname);

    const url = new URL(proofs.href);
    expect(url.protocol).toBe('https:');
    expect(url.host).toBe(hostname);
    expect(url.pathname).toBe(PUBLIC_RECEIPTS_PATH);
    expect(proofs.href).toBe(`https://${hostname}/.well-known/cohort-agent/receipts`);
  });

  it('carries the hostname a screen has to be able to name', () => {
    expect(publicProofsOf(hostname).hostname).toBe(hostname);
  });

  /**
   * The board hostname is the console, and the console is behind the door — the
   * gate redirects a signed-out browser off every path of it. The node's
   * hostname is the protocol surface, and these three documents are what it
   * serves to anybody who asks.
   */
  it('stays under the node well-known surface the gate serves unauthenticated', () => {
    expect(PUBLIC_RECEIPTS_PATH.startsWith('/.well-known/cohort-agent/')).toBe(true);
  });

  it('does not add a trailing slash the gate would have to normalise', () => {
    expect(publicProofsOf(hostname).href.endsWith('/')).toBe(false);
  });
});
