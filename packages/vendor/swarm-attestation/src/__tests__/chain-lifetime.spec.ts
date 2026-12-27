import { describe, expect, it } from 'vitest';
import { validateChain } from '../cert-chain.js';
import { verifyHostname } from '../verify.js';
import { buildBundle, buildPki, makeFetcher, type Pki } from './fixtures.js';

/**
 * A swarm's whole certificate chain is generated once, on its bootstrap node, and
 * nothing renews it. The published evidence chain is therefore exactly as old as the
 * cloud, and the lifetime the bootstrap node stamped on the evidence subroot is the
 * date every host served by that cloud silently loses its confidential badge — the
 * verifier rejects an expired certificate before it looks at a single signature.
 *
 * These lifetimes mirror sp-vm
 * `src/rootfs/files/configs/pki-service/conf/cert-gen-config-template.yaml`. Keep them
 * in step with that file: it is what a real cloud is built from.
 */
const ROOT_LIFETIME_DAYS = 3650;
const SUBROOT_LIFETIME_DAYS = 3650;
/** What the subroots shipped with before SUP-653, and the cliff it put 90 days out. */
const RETIRED_SUBROOT_LIFETIME_DAYS = 90;

const DAY_MS = 24 * 60 * 60_000;
const HOSTNAME = 'aged-cloud.example.test';

interface AgedCloudOptions {
  /** How long ago the cloud's bootstrap node generated the chain. */
  bootstrappedDaysAgo: number;
  subrootLifetimeDays?: number;
}

/**
 * Mirrors what a cloud actually publishes: a two-certificate chain of the evidence
 * subroot and the `basic` root, with the JWS signed by the subroot's key
 * (`attestation-bundle-sync-worker.service.ts` builds exactly this pair from
 * `pki_subroot_evidence_basic_cert` and `pki_root_basic_cert`).
 */
async function publishedByCloudBootstrapped(options: AgedCloudOptions) {
  const bootstrappedAt = new Date(Date.now() - options.bootstrappedDaysAgo * DAY_MS);
  const pki: Pki = await buildPki(HOSTNAME, {
    rootOverrides: { notBefore: bootstrappedAt, lifetimeDays: ROOT_LIFETIME_DAYS },
    intermediateOverrides: {
      notBefore: bootstrappedAt,
      lifetimeDays: options.subrootLifetimeDays ?? SUBROOT_LIFETIME_DAYS,
    },
  });
  const { bundle, observedTlsFingerprint } = await buildBundle({
    hostname: HOSTNAME,
    pki,
    certChainOverride: [pki.intermediate.pem, pki.root.pem],
    signWith: pki.intermediate.privateKey,
  });
  return { bundle, pki, observedTlsFingerprint };
}

describe('a bundle published by a long-running cloud', () => {
  it('verifies 120 days after the cloud was bootstrapped', async () => {
    const { bundle, pki, observedTlsFingerprint } = await publishedByCloudBootstrapped({
      bootstrappedDaysAgo: 120,
    });

    const result = await verifyHostname({
      hostname: HOSTNAME,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'aged-cloud-root', pem: pki.root.pem }],
      fetcher: makeFetcher(bundle),
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.channelBinding).toBe('observed');
  });

  it('verifies 5 years after the cloud was bootstrapped', async () => {
    const { bundle, pki, observedTlsFingerprint } = await publishedByCloudBootstrapped({
      bootstrappedDaysAgo: 5 * 365,
    });

    const result = await verifyHostname({
      hostname: HOSTNAME,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'aged-cloud-root', pem: pki.root.pem }],
      fetcher: makeFetcher(bundle),
    });

    expect(result.ok).toBe(true);
  });

  it('fails the cert-chain stage once the subroot has a shorter life than the cloud', async () => {
    // The pre-SUP-653 regression, kept as a test so the failure mode stays recognisable:
    // a 90-day subroot under a 3650-day root, read 120 days after bootstrap.
    const { bundle, pki, observedTlsFingerprint } = await publishedByCloudBootstrapped({
      bootstrappedDaysAgo: 120,
      subrootLifetimeDays: RETIRED_SUBROOT_LIFETIME_DAYS,
    });

    const result = await verifyHostname({
      hostname: HOSTNAME,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'aged-cloud-root', pem: pki.root.pem }],
      fetcher: makeFetcher(bundle),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stage).toBe('cert-chain');
      expect(result.reason).toMatch(/has expired/);
    }
  });

  it('keeps the published chain valid for as long as its root', async () => {
    const { bundle } = await publishedByCloudBootstrapped({ bootstrappedDaysAgo: 0 });
    const oneDayBeforeTheRootExpires = new Date(Date.now() + (ROOT_LIFETIME_DAYS - 1) * DAY_MS);

    const chain = await validateChain(bundle.certChain, { now: oneDayBeforeTheRootExpires });

    expect(chain.certs).toHaveLength(2);
    expect(chain.leaf.subject).toContain('intermediate');
    expect(chain.root.subject).toContain('root');
  });

  it('still expires with its root, which is what a renewal path has to solve', async () => {
    // Aligning the subroots buys a decade, it does not remove the cliff. SUP-656 tracks
    // the renewal design; this pins what "no renewal" costs so the follow-up has a test
    // to flip.
    const { bundle } = await publishedByCloudBootstrapped({ bootstrappedDaysAgo: 0 });
    const oneDayAfterTheRootExpires = new Date(Date.now() + (ROOT_LIFETIME_DAYS + 1) * DAY_MS);

    await expect(validateChain(bundle.certChain, { now: oneDayAfterTheRootExpires })).rejects.toThrow(/has expired/);
  });
});
