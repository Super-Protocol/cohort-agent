import { describe, expect, it } from 'vitest';

import { declaredChainRefusal } from '../verify.js';

/** A chain as a message carries one: opaque tokens, root first. */
const ADMITTED = ['root.for.task', 'leaf.for.lab-a'] as const;

/**
 * The comparison a receiver makes between the chain a message declares and the chain it admitted
 * at prove time (SUP-1401).
 *
 * No token is read here, which is the point: the only chain an admitted exchange may be driven
 * under is the one that was already verified when it was presented, so the question is identity
 * with that chain. Every refusal is one reason — `passport.chain-not-admitted` — because the
 * receiver's answer is the same whichever way the chain differs.
 */
describe('a declared passport chain, against the admitted one', () => {
  it('accepts the chain that was admitted', () => {
    expect(declaredChainRefusal([...ADMITTED], [...ADMITTED])).toBeUndefined();
  });

  it('refuses another peer’s chain of the same length, and names the link that differs', () => {
    const refusal = declaredChainRefusal(['root.for.task', 'leaf.for.lab-b'], [...ADMITTED]);

    expect(refusal?.reason).toBe('passport.chain-not-admitted');
    expect(refusal?.stage).toBe('binding');
    // The leaf, which is the link addressed to a workload and therefore the one a pass of
    // handshakes issues a different token for per peer (SUP-1399).
    expect(refusal?.link).toBe(1);
  });

  it('refuses a chain that is a prefix of the admitted one, and one that extends it', () => {
    expect(declaredChainRefusal(['root.for.task'], [...ADMITTED])?.reason).toBe('passport.chain-not-admitted');
    expect(declaredChainRefusal([...ADMITTED, 'one.more.link'], [...ADMITTED])?.reason).toBe(
      'passport.chain-not-admitted',
    );
  });

  /**
   * Fail-closed where there is nothing to compare against: a receiver that holds no chain for an
   * exchange has no basis for the one a message declares, so it refuses rather than passes. Both
   * directions of "no chain" refuse — the same direction `request-basis` fails in on the sending
   * side.
   */
  it('refuses every chain when none was admitted, and an empty chain against an admitted one', () => {
    expect(declaredChainRefusal([...ADMITTED], [])?.reason).toBe('passport.chain-not-admitted');
    expect(declaredChainRefusal([], [])?.reason).toBe('passport.chain-not-admitted');
    expect(declaredChainRefusal([], [...ADMITTED])?.reason).toBe('passport.chain-not-admitted');
  });
});
