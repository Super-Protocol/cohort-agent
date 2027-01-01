import { hexDigest, type IdentityProviderTrust } from '@cohort-agent/peer-attestation';

import { digestHandle, fit } from '../brief.js';
import type { StepRecorder } from '../report.js';

/**
 * What this run can say about the provider that authorized an applied change
 * (ADR-010 §2.5 step 5a, §6a.1).
 *
 * One function for both chains — the boundary's (step 5a) and the applied
 * trust's (step 3a) — because the two say the same sentence about the same
 * record field, and the first version of this said it in two places and
 * compared nothing in either (CTO review of PR #128).
 *
 * Three answers, and the middle one is the whole point:
 *
 * 1. **The record names no digest.** The organization pinned no evidence for its
 *    provider, nothing was checked, and the line says so — `not attested`, as it
 *    has since 0.2.0.
 * 2. **It names one and it is the pin this bundle holds.** Then it is a pass, and
 *    the pass is earned: the digest is on the record because the node verified
 *    the provider's own Deployment Evidence on a pinned channel before it read
 *    the key that verified the officer's token, and `verify` has now re-checked
 *    the number against the officer-signed section.
 * 3. **It names one that is not that pin.** Not a pass and not a failure. Three
 *    things produce it and this tool cannot tell them apart from the bundle: a
 *    record written before 0.2.2, where the digest was copied out of the settings
 *    rather than observed; an officer who moved the pin through the console
 *    afterwards, which moves the settings document and not the signed trust
 *    section; and a node that recorded a number it never saw. So the line names
 *    both values and says which claim is unproven, which is what `notProven` is
 *    for — calling it FAILED would fail a legitimate bundle for the first two.
 *
 * `pinned` is the identity provider of the **trust section in force** — the
 * officer's own where the organization applied no trust generation, and the
 * applied one otherwise, which carries it forward unchanged.
 */
export function reportIdentityProvider(args: {
  step: StepRecorder;
  /** The organization, as the line names it, and as the camera does. */
  organization: string;
  name: string;
  /** `actor.idpEvidenceDigest` off the newest record of the chain. */
  observed: string | undefined;
  pinned: IdentityProviderTrust | null;
  /** Which document this chain is: "the applied trust chain" or "the chain". */
  chain: string;
}): void {
  const { step, organization, name, chain } = args;
  const observed = args.observed === undefined ? undefined : hexDigest(args.observed);
  const pinned = args.pinned === null ? undefined : hexDigest(args.pinned.digest);

  if (observed === undefined) {
    step.notProven(
      `${organization}: ${chain} names no approved deployment digest for its identity provider, so which provider authorized the change is not attested`,
      undefined,
      fit(`${name}: identity provider: not attested`),
    );
    return;
  }

  if (pinned === undefined) {
    step.notProven(
      `${organization}: ${chain} names provider deployment ${digestHandle(observed)} and the trust section in force pins no evidence for the identity provider, so there is nothing here to hold that number to`,
      undefined,
      fit(`${name}: identity provider: a version nothing in this bundle pins`),
    );
    return;
  }

  if (observed !== pinned) {
    step.notProven(
      `${organization}: ${chain} names provider deployment ${digestHandle(observed)} and the trust section in force pins ${digestHandle(pinned)} for its identity provider — a record written before 0.2.2 carries the digest the settings declared rather than one the node observed, and an officer may have moved the pin since, so which deployment authorized the change is not attested`,
      undefined,
      fit(`${name}: identity provider: attested to another version than the one pinned`),
    );
    return;
  }

  step.pass(
    `${organization}: the provider that authorized this change attested to deployment ${digestHandle(observed)}, which is the version ${organization} pins for it in the trust section in force`,
  );
}
