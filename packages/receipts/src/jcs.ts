import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';

/** RFC 8785 JCS. Throws on a value JCS cannot represent, which is a fail-closed outcome. */
export function jcs(value: unknown): string {
  const canonical = canonicalize(value);
  if (canonical === undefined) throw new TypeError('value is not canonicalisable JSON');
  return canonical;
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}
