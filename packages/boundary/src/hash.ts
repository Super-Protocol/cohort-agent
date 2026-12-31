import { createHash } from 'node:crypto';

import { type JsonValue, jcs, sha256Of, sha256OfJson, sha256OfText } from '@cohort-agent/peer-attestation';

/**
 * The hashes this package takes, in the one framing the repository uses.
 *
 * Canonicalisation and `sha256/<base64url>` come from
 * `@cohort-agent/peer-attestation` rather than from a copy here: the exchange
 * hash travels inside the handshake proof that package defines and the gate
 * compares against its own computation, so a second implementation of either
 * would be a second answer to the same question (ADR-001 item 2).
 */
export { type JsonValue, jcs, sha256Of, sha256OfJson, sha256OfText };

/** `sha256/<base64url>` over bytes, for the file manifest of a policy set. */
export function bytesDigest(bytes: Buffer): string {
  return `sha256/${createHash('sha256').update(bytes).digest('base64url')}`;
}
