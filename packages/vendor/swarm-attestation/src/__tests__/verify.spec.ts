import { CompactSign } from 'jose';
import { describe, expect, it } from 'vitest';
import { MemoryCache, sha256Fingerprint, verifyHostname } from '../index.js';
import type { EvidenceKind, EvidencePayload } from '../types.js';
import {
  buildBundle,
  buildBundleSplitLeaves,
  buildPki,
  type FixtureAlgo,
  makeFailingFetcher,
  makeFetcher,
} from './fixtures.js';

const KINDS: EvidenceKind[] = ['DeploymentEvidence', 'ControlPlaneEvidence', 'KubernetesControlPlaneEvidence'];
const ALGOS: FixtureAlgo[] = ['rsa', 'ec'];

describe('verifyHostname — happy paths (kind × algo)', () => {
  for (const kind of KINDS) {
    for (const algo of ALGOS) {
      it(`accepts a valid ${kind}-${algo} bundle`, async () => {
        const { bundle, pki, observedTlsFingerprint } = await buildBundle({ kind, algo });
        const fetcher = makeFetcher(bundle);

        const result = await verifyHostname({
          hostname: bundle.hostname,
          observedTlsFingerprint,
          trustedRoots: [{ name: `test-root-${algo}`, pem: pki.root.pem }],
          fetcher,
        });

        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.kind).toBe(kind);
          expect(result.payload.kind).toBe(kind);
          expect(result.matchedRoot.name).toBe(`test-root-${algo}`);
          expect(result.matchedRoot.fingerprint).toMatch(/^sha256\//);
          expect(result.channelBinding).toBe('observed');
        }
      });
    }
  }

  it('passes the rootCaTeeQuote field through unchanged for UI display', async () => {
    const quote = {
      format: 'intel-tdx-quote-v5' as const,
      data: 'AAAA',
      collateral: { tcb: 'foo' },
    };
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({
      rootCaTeeQuote: quote,
    });
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher(bundle),
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.rootCaTeeQuote).toEqual(quote);
  });

  it('reports the correct matchedRoot when multiple trusted roots are supplied', async () => {
    const otherPki = await buildPki('other.example.test');
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({});

    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [
        { name: 'unrelated-root', pem: otherPki.root.pem },
        { name: 'production-root', pem: pki.root.pem },
      ],
      fetcher: makeFetcher(bundle),
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.matchedRoot.name).toBe('production-root');
  });
});

describe('verifyHostname — channel binding (split-leaf bundles)', () => {
  it('accepts a split-leaf bundle via producer-asserted binding (no observedTlsFingerprint)', async () => {
    const { bundle, evidencePki } = await buildBundleSplitLeaves({});
    const result = await verifyHostname({
      hostname: bundle.hostname,
      trustedRoots: [{ name: 'evidence-root', pem: evidencePki.root.pem }],
      fetcher: makeFetcher(bundle),
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.channelBinding).toBe('producer-asserted');
      expect(result.payload.certFingerprint).toBe(bundle.certFingerprint);
    }
  });

  it('rejects with stage=tls-fingerprint when bundle.tlsLeaf disagrees with payload.certFingerprint', async () => {
    // Tamper: re-issue an unrelated TLS leaf and put its PEM in bundle.tlsLeaf
    // while leaving payload.certFingerprint pointing at the original.
    const tamperedPki = await buildPki('app.example.test');
    const { bundle, evidencePki } = await buildBundleSplitLeaves({
      tlsLeafPemOverride: tamperedPki.leaf.pem,
    });
    const result = await verifyHostname({
      hostname: bundle.hostname,
      trustedRoots: [{ name: 'evidence-root', pem: evidencePki.root.pem }],
      fetcher: makeFetcher(bundle),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stage).toBe('tls-fingerprint');
      expect(result.reason).toMatch(/bundle\.tlsLeaf fingerprint/);
    }
  });

  it('rejects with stage=tls-fingerprint when neither observed nor tlsLeaf is provided', async () => {
    const { bundle, evidencePki } = await buildBundleSplitLeaves({});
    const result = await verifyHostname({
      hostname: bundle.hostname,
      trustedRoots: [{ name: 'evidence-root', pem: evidencePki.root.pem }],
      fetcher: makeFetcher({ ...bundle, tlsLeaf: undefined }),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stage).toBe('tls-fingerprint');
      expect(result.reason).toMatch(/no observed fingerprint and no tlsLeaf/);
    }
  });

  it('rejects with stage=tls-fingerprint when bundle.tlsLeaf PEM is malformed', async () => {
    const { bundle, evidencePki } = await buildBundleSplitLeaves({
      tlsLeafPemOverride: '-----BEGIN CERTIFICATE-----\nnot-base64\n-----END CERTIFICATE-----',
    });
    const result = await verifyHostname({
      hostname: bundle.hostname,
      trustedRoots: [{ name: 'evidence-root', pem: evidencePki.root.pem }],
      fetcher: makeFetcher(bundle),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stage).toBe('tls-fingerprint');
      expect(result.reason).toMatch(/failed to parse bundle\.tlsLeaf/);
    }
  });

  it('prefers observed binding over producer-asserted when both inputs are present', async () => {
    // Both modes available, both internally consistent — verifier reports
    // 'observed' because it is the stronger binding.
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({ includeTlsLeaf: true });
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher(bundle),
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.channelBinding).toBe('observed');
  });
});

describe('verifyHostname — failure stages', () => {
  it('rejects with stage=fetch when the endpoint returns non-200', async () => {
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({});
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFailingFetcher(503),
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, stage: 'fetch' }));
  });

  it('rejects with stage=fetch when the response body is malformed JSON', async () => {
    const { pki, observedTlsFingerprint, bundle } = await buildBundle({});
    const fetcher: typeof fetch = async () =>
      new Response('not json', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher,
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, stage: 'fetch' }));
  });

  it('rejects with stage=cert-chain when the chain contains a tampered intermediate', async () => {
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({});
    const otherPki = await buildPki(bundle.hostname);
    const tamperedChain = [pki.leaf.pem, otherPki.intermediate.pem, otherPki.root.pem];
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [
        { name: 'leaf-root', pem: pki.root.pem },
        { name: 'other-root', pem: otherPki.root.pem },
      ],
      fetcher: makeFetcher({ ...bundle, certChain: tamperedChain }),
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, stage: 'cert-chain' }));
  });

  it('rejects with stage=cert-chain when a cert PEM is malformed', async () => {
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({});
    const broken = [
      '-----BEGIN CERTIFICATE-----\nnot-base64\n-----END CERTIFICATE-----',
      pki.intermediate.pem,
      pki.root.pem,
    ];
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher({ ...bundle, certChain: broken }),
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, stage: 'cert-chain' }));
  });

  it('rejects with stage=untrusted-root when the chain root is unknown', async () => {
    const { bundle, observedTlsFingerprint } = await buildBundle({});
    const otherPki = await buildPki('elsewhere.example.test');

    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'unrelated', pem: otherPki.root.pem }],
      fetcher: makeFetcher(bundle),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stage).toBe('untrusted-root');
      expect(result.reason).toMatch(/^sha256\//);
      expect(result.reason).toMatch(/not in trusted store/);
    }
  });

  it('rejects with stage=untrusted-root when trustedRoots is empty', async () => {
    const { bundle, observedTlsFingerprint } = await buildBundle({});
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [],
      fetcher: makeFetcher(bundle),
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, stage: 'untrusted-root' }));
  });

  it('rejects with stage=jws when the JWS is signed by a foreign key', async () => {
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({});
    const otherPki = await buildPki(bundle.hostname);

    // Re-sign payload with the foreign leaf private key, keep original cert chain.
    const decoded = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(bundle.jws.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
      ),
    ) as EvidencePayload;
    const foreignJws = await new CompactSign(new TextEncoder().encode(JSON.stringify(decoded)))
      .setProtectedHeader({ alg: 'RS256' })
      .sign(otherPki.leaf.privateKey);

    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher({ ...bundle, jws: foreignJws }),
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, stage: 'jws' }));
  });

  it('rejects with stage=jws when the payload kind disagrees with the bundle', async () => {
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({
      kind: 'DeploymentEvidence',
      payloadOverride: (p) => ({ ...p, kind: 'ControlPlaneEvidence' as const }) as EvidencePayload,
    });
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher(bundle),
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, stage: 'jws' }));
  });

  it('rejects with stage=jws when the JWS alg is not RS256 or ES256K', async () => {
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({});
    // Tamper the JWS protected header to declare an unsupported algorithm (HS256).
    const segments = bundle.jws.split('.');
    const tamperedHeader = btoa(JSON.stringify({ alg: 'HS256' }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    const tamperedJws = `${tamperedHeader}.${segments[1]}.${segments[2]}`;
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher({ ...bundle, jws: tamperedJws }),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stage).toBe('jws');
      expect(result.reason).toMatch(/unsupported JWS alg/);
    }
  });

  it('rejects with stage=tls-fingerprint when the observed fingerprint disagrees', async () => {
    const { bundle, pki } = await buildBundle({});
    const otherPki = await buildPki('other.example.test');
    const wrongFingerprint = await sha256Fingerprint(new Uint8Array(otherPki.leaf.cert.rawData));

    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint: wrongFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher(bundle),
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, stage: 'tls-fingerprint' }));
  });
});

describe('verifyHostname — input validation', () => {
  it('rejects an observedTlsFingerprint that is not sha256/<base64url>', async () => {
    const result = await verifyHostname({
      hostname: 'example.test',
      observedTlsFingerprint: 'sha1/abc',
      trustedRoots: [],
      fetcher: makeFailingFetcher(404),
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, stage: 'tls-fingerprint' }));
  });

  it('rejects an empty hostname', async () => {
    const result = await verifyHostname({
      hostname: '',
      observedTlsFingerprint: 'sha256/AAAA',
      trustedRoots: [],
      fetcher: makeFailingFetcher(404),
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, stage: 'fetch' }));
  });
});

describe('verifyHostname — maxBundleAge', () => {
  it('passes a stale bundle when maxBundleAge is unset (backward-compat default)', async () => {
    const issuedAt = new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString();
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({
      payloadOverride: (p) => ({ ...p, issuedAt }),
    });
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher({ ...bundle, issuedAt }),
    });
    expect(result.ok).toBe(true);
  });

  it('passes when issuedAt is within the maxBundleAge window', async () => {
    const issuedAt = new Date(Date.now() - 60_000).toISOString();
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({
      payloadOverride: (p) => ({ ...p, issuedAt }),
    });
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher({ ...bundle, issuedAt }),
      maxBundleAge: 5 * 60_000,
    });
    expect(result.ok).toBe(true);
  });

  it('rejects with stage=jws when issuedAt is older than maxBundleAge', async () => {
    const issuedAt = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({
      payloadOverride: (p) => ({ ...p, issuedAt }),
    });
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher({ ...bundle, issuedAt }),
      maxBundleAge: 24 * 60 * 60_000,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stage).toBe('jws');
      expect(result.reason).toMatch(/exceeds maxBundleAge/);
    }
  });

  it('rejects with stage=jws when issuedAt is far in the future beyond clock skew', async () => {
    const issuedAt = new Date(Date.now() + 10 * 60 * 60_000).toISOString();
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({
      payloadOverride: (p) => ({ ...p, issuedAt }),
    });
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher({ ...bundle, issuedAt }),
      maxBundleAge: 24 * 60 * 60_000,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stage).toBe('jws');
      expect(result.reason).toMatch(/in the future/);
    }
  });

  it('rejects with stage=jws when issuedAt is not a parseable timestamp', async () => {
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({
      payloadOverride: (p) => ({ ...p, issuedAt: 'never' }),
    });
    const result = await verifyHostname({
      hostname: bundle.hostname,
      observedTlsFingerprint,
      trustedRoots: [{ name: 'test-root', pem: pki.root.pem }],
      fetcher: makeFetcher({ ...bundle, issuedAt: 'never' }),
      maxBundleAge: 24 * 60 * 60_000,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stage).toBe('jws');
      expect(result.reason).toMatch(/not a parseable timestamp/);
    }
  });
});

describe('verifyHostname — caching', () => {
  it('returns cached results without calling the fetcher again', async () => {
    const { bundle, pki, observedTlsFingerprint } = await buildBundle({});
    let calls = 0;
    const fetcher: typeof fetch = async (...args) => {
      calls += 1;
      return makeFetcher(bundle)(...args);
    };
    const cache = new MemoryCache({ ttlMs: 60_000 });
    const trustedRoots = [{ name: 'test-root', pem: pki.root.pem }];
    const params = { hostname: bundle.hostname, observedTlsFingerprint, trustedRoots, fetcher, cache };

    const first = await verifyHostname(params);
    const second = await verifyHostname(params);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(calls).toBe(1);
  });
});

describe('verifyHostname — signer binding policy', () => {
  const HOSTNAME = 'app.example.test';

  async function bundleSignedWith(challenge: { type: string; subtype?: string; teeEvidence?: boolean }) {
    const pki = await buildPki(HOSTNAME, { signerChallenge: challenge });
    const { bundle, observedTlsFingerprint } = await buildBundle({ hostname: HOSTNAME, pki });
    return { bundle, observedTlsFingerprint, roots: [{ name: 'swarm-root', pem: pki.root.pem }] };
  }

  it('reports the signer binding on an otherwise unchanged bundle', async () => {
    const { bundle, observedTlsFingerprint, roots } = await bundleSignedWith({ type: 'token' });

    const result = await verifyHostname({
      hostname: HOSTNAME,
      observedTlsFingerprint,
      trustedRoots: roots,
      fetcher: makeFetcher(bundle),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.signerBinding).toMatchObject({ challengeType: 'token', kind: 'secret', hardwareBound: false });
  });

  it('refuses a token-bound signer when hardware binding is required', async () => {
    const { bundle, observedTlsFingerprint, roots } = await bundleSignedWith({ type: 'token' });

    const result = await verifyHostname({
      hostname: HOSTNAME,
      observedTlsFingerprint,
      trustedRoots: roots,
      fetcher: makeFetcher(bundle),
      requireHardwareBoundSigner: true,
    });

    expect(result).toMatchObject({ ok: false, stage: 'signer-binding' });
  });

  it('accepts a quote-bound signer under the same policy', async () => {
    const { bundle, observedTlsFingerprint, roots } = await bundleSignedWith({
      type: 'sev-snp',
      teeEvidence: true,
    });

    const result = await verifyHostname({
      hostname: HOSTNAME,
      observedTlsFingerprint,
      trustedRoots: roots,
      fetcher: makeFetcher(bundle),
      requireHardwareBoundSigner: true,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.signerBinding.kind).toBe('quote');
  });

  // A permissive caller's cached "ok" must not satisfy a caller that demands a
  // hardware-bound signer — the same reason maxBundleAge is part of the key.
  it('does not let a permissive cache hit satisfy the stricter policy', async () => {
    const { bundle, observedTlsFingerprint, roots } = await bundleSignedWith({ type: 'token' });
    const cache = new MemoryCache();
    const base = {
      hostname: HOSTNAME,
      observedTlsFingerprint,
      trustedRoots: roots,
      fetcher: makeFetcher(bundle),
      cache,
    };

    const permissive = await verifyHostname(base);
    const strict = await verifyHostname({ ...base, requireHardwareBoundSigner: true });

    expect(permissive.ok).toBe(true);
    expect(strict).toMatchObject({ ok: false, stage: 'signer-binding' });
  });
});
