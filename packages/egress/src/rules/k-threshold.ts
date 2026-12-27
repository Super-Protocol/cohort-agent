/**
 * Rule 4, first half (architecture 5.2): a count below the admitted `k` is not reported at all.
 *
 * This file holds that one decision and nothing else, because the Lab C demo version of the
 * application (ADR-007 decision 7) is exactly one changed line here, and the diff between the
 * honest listing version and the demo one is what appears on screen. The unit tests in
 * `test/k-threshold.test.ts` are what make the demo branch fail CI, as ADR-004 requires.
 *
 * `k` is the admitted `minSampleSize` from the handshake decision; it never comes from the
 * message being checked.
 */
export function isSuppressed(count: number, k: number): boolean {
  return count < k;
}
