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
 * `trust/cloud-0123456789ab.root.pem`, `handshake/lab-a-0123456789ab.prove.jws`).
 *
 * An allowlist rather than a denylist of `..`, because the thing being defended
 * against is every spelling of a path separator and every encoding of a dot, and
 * those are unbounded while the names a bundle actually holds are not.
 */
export const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/**
 * The deepest path the bundle layout has, counting the session id the receipts
 * surface puts in front of it:
 * `<session-id>/policies/<organization>/g<generation>/boundary.cedar` — a
 * generation an officer applied, archived beside generation 0 (ADR-010 §2.2).
 */
const MAX_BUNDLE_DEPTH = 5;
