import { rootFingerprintFromPem } from './cert-chain.js';
import { fail } from './errors.js';
import { fingerprintsEqual } from './fingerprint.js';
import type { TrustedRoot, VerifyErr, VerifyStage } from './types.js';

export interface MatchedRoot {
  name: string;
  fingerprint: string;
}

export type TrustedRootMatch = { ok: true; matchedRoot: MatchedRoot } | { ok: false; err: VerifyErr };

/**
 * Require a validated chain's terminal root to be one the caller trusts.
 *
 * Shared by `verifyHostname` and `verifyStatement` so the two cannot drift:
 * this is the only place trust is established in the library, and a difference
 * between the two entry points would mean one of them accepts a root the other
 * rejects.
 *
 * `stage` differs between the callers only in the `failedStage` a parse error
 * is reported under; a root that simply is not in the store always fails at
 * `'untrusted-root'`.
 */
export async function matchTrustedRoot(
  rootFingerprint: string,
  trustedRoots: TrustedRoot[],
  failedStage: VerifyStage = 'untrusted-root',
): Promise<TrustedRootMatch> {
  for (const root of trustedRoots) {
    let fingerprint: string;
    try {
      fingerprint = await rootFingerprintFromPem(root.pem);
    } catch (err) {
      return {
        ok: false,
        err: fail(failedStage, `failed to parse trusted root "${root.name}": ${(err as Error).message}`),
      };
    }
    if (fingerprintsEqual(fingerprint, rootFingerprint)) {
      return { ok: true, matchedRoot: { name: root.name, fingerprint } };
    }
  }
  return { ok: false, err: fail('untrusted-root', `${rootFingerprint} not in trusted store`) };
}
