/**
 * A bundle path, or `null` for one this gate will not relay.
 *
 * Percent-encoding each segment is **not** enough, and that is the whole of this
 * function: `encodeURIComponent('..')` is `'..'`, and `new URL()` normalises it —
 * so `…/ledger/..%2Fconsole%2Fboundary` would reach `/internal/console/boundary`,
 * which on a node whose pack names no identity provider is served without a
 * token. The node's own controller answers only a path its manifest names, so
 * this is the second of two locks rather than the only one, and it is a
 * structural one: a segment is a file name or it is nothing.
 */
export function relayPath(path: string | string[]): string | null {
  const segments = (Array.isArray(path) ? path : [path]).join('/').split('/');
  if (segments.length === 0 || segments.length > MAX_BUNDLE_DEPTH) return null;
  for (const segment of segments) {
    if (!SAFE_SEGMENT.test(segment)) return null;
  }
  return segments.join('/');
}

/**
 * What a file of a bundle may be called: letters, digits and the three
 * punctuation marks the layout uses (`spans/clinic.otlp.json`,
 * `trust/cloud-0123456789ab.root.pem`, `handshake/lab-a-0123456789ab.prove.jws`),
 * excluding `.` and `..` by name.
 *
 * An allowlist rather than a denylist of `..`, because the thing being defended
 * against is every spelling of a path separator and every encoding of a dot, and
 * those are unbounded while the characters a bundle name uses are not.
 *
 * It deliberately allows a **leading** dot, dash or underscore. `tokens/<jti>.jwt`
 * is named after a `jti` a *caller* chose — `jtiOf` in
 * `apps/node/src/receipts/session-bundle.service.ts` accepts `[A-Za-z0-9._-]`, and
 * a passport is archived before it is verified — so a stricter first character
 * would let one crafted passport put a key in a published manifest that this gate
 * then refuses to serve, turning the session's verdict FAILED from the outside.
 * The two dot-only segments are the ones that mean something to a path resolver,
 * and they are the two this refuses.
 */
export const SAFE_SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/;
/**
 * A bound on how deep a relayed path may go.
 *
 * The deepest the layout actually has is five, counting the session id the
 * receipts surface puts in front of it —
 * `<session-id>/policies/<organization>/g<generation>/boundary.cedar`, a
 * generation an officer applied (ADR-010 §2.2). This is deliberately not that
 * number: the defence is `SAFE_SEGMENT`, and a bound set to the exact current
 * depth would make the next directory the layout grows a bundle the gate silently
 * stops publishing. It is here to stop a pathological path and nothing else.
 */
const MAX_BUNDLE_DEPTH = 8;
