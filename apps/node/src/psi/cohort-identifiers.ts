import { createHash } from 'node:crypto';

/**
 * The identifier space the two sides of a PSI run share (architecture 5.4, SUP-1246).
 *
 * A Clinic note carries the Clinic's own local reference and a laboratory's set carries a
 * pseudonym; the protocol can only intersect them if both derive from the same patient by the same
 * rule. That rule is here, in one place, applied by whichever side is computing — the Clinic over
 * the references of the notes its agent matched, the laboratory over the identifiers its set
 * already lists.
 *
 * Two steps, and they are different things:
 *
 *  1. **Pseudonymisation.** `spid:<24 hex>` over a domain-separated local reference. It is what a
 *     laboratory's file holds, so that neither organization's file carries the other's local
 *     reference, and the separator keeps an identifier from this demonstration useless anywhere
 *     else. In production this is the pseudonymisation scheme the two organizations agreed on
 *     out of band; here it is the one the synthetic corpus was generated with, and the test that
 *     reproduces the committed laboratory set from the Clinic's notes is what keeps the two from
 *     drifting apart.
 *  2. **Hashing for the protocol.** `PsiParty` accepts a lower-case sha-256 digest and nothing
 *     else, so a pseudonym is hashed again before it reaches the library. The second hash is not
 *     privacy — the pseudonym is already one — it is the party's input contract, which exists so
 *     a raw record number cannot reach the protocol by accident.
 */

/** The domain separator the demonstration corpus was generated under. */
const PSEUDONYM_DOMAIN = 'cohort-agent-demo';

/** `spid:` followed by 24 lower-case hex characters. */
export const PSEUDONYM = /^spid:[0-9a-f]{24}$/;

/**
 * The pseudonymous identifier a laboratory would hold for the same patient.
 *
 * Mirrors `pseudonym()` in `data/synthetic/generate.mjs`; `cohort-identifiers.spec.ts` asserts the
 * two agree by reproducing identifiers of the committed laboratory set from the committed notes,
 * which is the only check that catches a drift in either file.
 */
export function pseudonymOf(localReference: string): string {
  const digest = createHash('sha256').update(`${PSEUDONYM_DOMAIN}:${localReference}`).digest('hex');
  return `spid:${digest.slice(0, 24)}`;
}

/** The protocol input for one pseudonym: a lower-case sha-256 digest, as `PsiParty` requires. */
export function hashedIdentifier(pseudonym: string): string {
  return createHash('sha256').update(pseudonym).digest('hex');
}

/**
 * The PSI inputs for a set of the Clinic's own note references.
 *
 * Deduplicated over the **references**, because a party refuses a set that is not distinct and a
 * reference can reach this twice. It is not a per-patient deduplication: two references for one
 * patient derive to two pseudonyms, and nothing here could tell. The demonstration corpus is one
 * note per patient, so the two coincide; a corpus that was not would need the deduplication where
 * the notes are read, not here.
 *
 * Sorted so a run is reproducible; the protocol does not care about order and a reader comparing
 * two runs does.
 */
export function identifiersForReferences(localReferences: Iterable<string>): string[] {
  const identifiers = new Set<string>();
  for (const reference of localReferences) identifiers.add(hashedIdentifier(pseudonymOf(reference)));
  return [...identifiers].sort();
}
