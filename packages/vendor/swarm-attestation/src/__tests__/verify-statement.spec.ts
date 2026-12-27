import { beforeAll, describe, expect, it } from 'vitest';
import { sha256Fingerprint } from '../fingerprint.js';
import type { TrustedRoot } from '../types.js';
import { verifyNodeRequestEnvelope, verifyStatement } from '../verify-statement.js';
import {
  buildPki,
  buildSignedNodeEnvelope,
  buildSignedStatement,
  buildWorkloadStatement,
  type Pki,
  statementHashOf,
} from './fixtures.js';

function rootsOf(pki: Pki): TrustedRoot[] {
  return [{ name: 'swarm-root', pem: pki.root.pem }];
}

describe('verifyStatement', () => {
  let pki: Pki;

  beforeAll(async () => {
    pki = await buildPki('evidence-signer.swarm.local');
  });

  it('accepts a statement signed by a leaf chaining to a trusted root', async () => {
    const { signedStatement, payload } = await buildSignedStatement({ pki });

    const result = await verifyStatement({ envelope: signedStatement, trustedRoots: rootsOf(pki) });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.kind).toBe('WorkloadAttestationStatement');
    expect(result.payload).toEqual(payload);
    expect(result.statement.cluster_space.locked).toBe(true);
    expect(result.statement.pod_security.enforce).toBe('restricted');
    expect(result.matchedRoot.name).toBe('swarm-root');
  });

  it('reports the signer key id as the REPORT_DATA binding of the leaf key', async () => {
    const { signedStatement } = await buildSignedStatement({ pki });

    const result = await verifyStatement({ envelope: signedStatement, trustedRoots: rootsOf(pki) });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const expected = await sha256Fingerprint(new Uint8Array(pki.leaf.cert.publicKey.rawData));
    expect(result.signerKeyId).toBe(expected);
  });

  it('rejects a chain that terminates at an untrusted root', async () => {
    const other = await buildPki('evidence-signer.swarm.local', { rootName: 'someone-elses-root' });
    const { signedStatement } = await buildSignedStatement({ pki: other });

    const result = await verifyStatement({ envelope: signedStatement, trustedRoots: rootsOf(pki) });

    expect(result).toMatchObject({ ok: false, stage: 'untrusted-root' });
  });

  it('rejects a statement signed by a key that is not the chain leaf', async () => {
    const impostor = await buildPki('impostor.swarm.local');
    const { signedStatement } = await buildSignedStatement({ pki, signWith: impostor.leaf.privateKey });

    const result = await verifyStatement({ envelope: signedStatement, trustedRoots: rootsOf(pki) });

    expect(result).toMatchObject({ ok: false, stage: 'jws' });
  });

  it('rejects framing whose statement_hash disagrees with the signed payload', async () => {
    const { signedStatement } = await buildSignedStatement({
      pki,
      signedOverride: (s) => ({ ...s, statement_hash: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }),
    });

    const result = await verifyStatement({ envelope: signedStatement, trustedRoots: rootsOf(pki) });

    expect(result).toMatchObject({ ok: false, stage: 'statement' });
  });

  it('reads freshness from the statement body, not from the framing', async () => {
    // `issued_at` now lives inside the signed statement, so a transport cannot
    // make a stale statement look fresh by rewriting an outer field.
    const stale = buildWorkloadStatement({ issued_at: new Date(Date.now() - 10 * 60_000).toISOString() });
    const { signedStatement } = await buildSignedStatement({ pki, statement: stale });

    const rejected = await verifyStatement({
      envelope: signedStatement,
      trustedRoots: rootsOf(pki),
      maxStatementAge: 60_000,
    });
    expect(rejected).toMatchObject({ ok: false, stage: 'statement' });

    const accepted = await verifyStatement({
      envelope: signedStatement,
      trustedRoots: rootsOf(pki),
      maxStatementAge: 30 * 60_000,
    });
    expect(accepted.ok).toBe(true);
  });

  it('rejects a statement dated beyond the clock-skew allowance', async () => {
    const future = buildWorkloadStatement({ issued_at: new Date(Date.now() + 10 * 60_000).toISOString() });
    const { signedStatement } = await buildSignedStatement({ pki, statement: future });

    const result = await verifyStatement({
      envelope: signedStatement,
      trustedRoots: rootsOf(pki),
      maxStatementAge: 60_000,
    });

    expect(result).toMatchObject({ ok: false, stage: 'statement' });
  });

  it('rejects an unknown kind', async () => {
    const { signedStatement } = await buildSignedStatement({
      pki,
      signedOverride: (s) => ({ ...s, kind: 'SomethingElse' as never }),
    });

    const result = await verifyStatement({ envelope: signedStatement, trustedRoots: rootsOf(pki) });

    expect(result).toMatchObject({ ok: false, stage: 'statement' });
  });

  it('rejects a signed object with no cert_chain', async () => {
    const { signedStatement } = await buildSignedStatement({ pki, certChainOverride: [] });

    const result = await verifyStatement({ envelope: signedStatement, trustedRoots: rootsOf(pki) });

    expect(result).toMatchObject({ ok: false, stage: 'statement' });
  });

  it('rejects a non-object instead of throwing', async () => {
    const result = await verifyStatement({ envelope: 'not-json', trustedRoots: [] });

    expect(result).toMatchObject({ ok: false, stage: 'statement' });
  });

  it('keeps statements from a previous signer verifiable after a failover', async () => {
    const oldLeader = await buildPki('evidence-signer.swarm.local', { rootName: 'shared-root' });
    const before = await buildSignedStatement({ pki: oldLeader });
    const newLeader = await buildPki('evidence-signer.swarm.local', { rootName: 'shared-root-2' });
    const after = await buildSignedStatement({ pki: newLeader });

    const oldResult = await verifyStatement({
      envelope: before.signedStatement,
      trustedRoots: [{ name: 'old', pem: oldLeader.root.pem }],
    });
    const newResult = await verifyStatement({
      envelope: after.signedStatement,
      trustedRoots: [{ name: 'new', pem: newLeader.root.pem }],
    });

    expect(oldResult.ok).toBe(true);
    expect(newResult.ok).toBe(true);
    if (!oldResult.ok || !newResult.ok) return;
    expect(oldResult.signerKeyId).not.toBe(newResult.signerKeyId);
  });
});

describe('verifyNodeRequestEnvelope', () => {
  let nodePki: Pki;
  const statementHash = statementHashOf(buildWorkloadStatement());

  beforeAll(async () => {
    nodePki = await buildPki('node.swarm.local');
  });

  it('accepts an envelope signed by the node whose certificate it names', async () => {
    const { signedEnvelope, envelope } = await buildSignedNodeEnvelope({ pki: nodePki, statementHash });

    const result = await verifyNodeRequestEnvelope({ signedEnvelope, trustedRoots: rootsOf(nodePki) });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.kind).toBe('NodeRequestEnvelope');
    expect(result.requestEnvelope).toEqual(envelope);
    expect(result.requestEnvelope.statement_hash).toBe(statementHash);
  });

  it('rejects an envelope that attributes itself to a different certificate', async () => {
    // A Verifier policy keyed on `node_cert_fingerprint` would otherwise
    // believe a signature came from a node that never made it.
    const { signedEnvelope } = await buildSignedNodeEnvelope({
      pki: nodePki,
      statementHash,
      envelopeOverride: (e) => ({ ...e, node_cert_fingerprint: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }),
    });

    const result = await verifyNodeRequestEnvelope({ signedEnvelope, trustedRoots: rootsOf(nodePki) });

    expect(result).toMatchObject({ ok: false, stage: 'statement' });
    if (result.ok) return;
    expect(result.reason).toMatch(/node_cert_fingerprint/);
  });

  it('rejects an envelope signed by a key outside the chain', async () => {
    const impostor = await buildPki('impostor-node.swarm.local');
    const { signedEnvelope } = await buildSignedNodeEnvelope({
      pki: nodePki,
      statementHash,
      signWith: impostor.leaf.privateKey,
    });

    const result = await verifyNodeRequestEnvelope({ signedEnvelope, trustedRoots: rootsOf(nodePki) });

    expect(result).toMatchObject({ ok: false, stage: 'jws' });
  });

  it('rejects an untrusted node root', async () => {
    const other = await buildPki('node.swarm.local', { rootName: 'foreign-root' });
    const { signedEnvelope } = await buildSignedNodeEnvelope({ pki: other, statementHash });

    const result = await verifyNodeRequestEnvelope({ signedEnvelope, trustedRoots: rootsOf(nodePki) });

    expect(result).toMatchObject({ ok: false, stage: 'untrusted-root' });
  });

  it('rejects framing whose envelope_hash disagrees with the signed payload', async () => {
    const { signedEnvelope } = await buildSignedNodeEnvelope({
      pki: nodePki,
      statementHash,
      signedOverride: (s) => ({ ...s, envelope_hash: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB' }),
    });

    const result = await verifyNodeRequestEnvelope({ signedEnvelope, trustedRoots: rootsOf(nodePki) });

    expect(result).toMatchObject({ ok: false, stage: 'statement' });
  });

  it('enforces maxEnvelopeAge — a request binding is not reusable later', async () => {
    const { signedEnvelope } = await buildSignedNodeEnvelope({
      pki: nodePki,
      statementHash,
      issuedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    });

    const result = await verifyNodeRequestEnvelope({
      signedEnvelope,
      trustedRoots: rootsOf(nodePki),
      maxEnvelopeAge: 60_000,
    });

    expect(result).toMatchObject({ ok: false, stage: 'statement' });
  });

  it('carries the GPU token hash when the node has one', async () => {
    // The hash the leader statement deliberately does not carry: the node's own
    // certificate was issued against a quote that binds the NVIDIA token.
    const gpuHash = 'Q0JBQ0JBQ0JBQ0JBQ0JBQ0JBQ0JBQ0JBQ0JBQ0JBQ0E';
    const { signedEnvelope } = await buildSignedNodeEnvelope({
      pki: nodePki,
      statementHash,
      gpuAttestationTokenSha256: gpuHash,
    });

    const result = await verifyNodeRequestEnvelope({ signedEnvelope, trustedRoots: rootsOf(nodePki) });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.requestEnvelope.gpu_attestation_token_sha256).toBe(gpuHash);
  });

  it('rejects an envelope missing a required field', async () => {
    const { signedEnvelope } = await buildSignedNodeEnvelope({
      pki: nodePki,
      statementHash,
      envelopeOverride: (e) => {
        const { subject_hash: _dropped, ...rest } = e;
        return rest as typeof e;
      },
    });

    const result = await verifyNodeRequestEnvelope({ signedEnvelope, trustedRoots: rootsOf(nodePki) });

    expect(result).toMatchObject({ ok: false, stage: 'jws' });
  });
});

describe('verifyStatement — signer binding policy', () => {
  it('reports the signer as token-bound on a cloud provisioned today', async () => {
    const tokenPki = await buildPki('evidence-signer.swarm.local', { signerChallenge: { type: 'token' } });
    const { signedStatement } = await buildSignedStatement({ pki: tokenPki });

    const result = await verifyStatement({ envelope: signedStatement, trustedRoots: rootsOf(tokenPki) });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.signerBinding).toMatchObject({ challengeType: 'token', hardwareBound: false });
  });

  // The whole point of the policy: a bank's Verifier must be able to refuse a
  // statement that only proves possession of the swarm's PKI token, even
  // though its chain is genuine and every other check passes.
  it('refuses a token-bound signer when hardware binding is required', async () => {
    const tokenPki = await buildPki('evidence-signer.swarm.local', { signerChallenge: { type: 'token' } });
    const { signedStatement } = await buildSignedStatement({ pki: tokenPki });

    const result = await verifyStatement({
      envelope: signedStatement,
      trustedRoots: rootsOf(tokenPki),
      requireHardwareBoundSigner: true,
    });

    expect(result).toMatchObject({ ok: false, stage: 'signer-binding' });
    if (result.ok) return;
    expect(result.reason).toContain('token');
  });

  it('accepts a quote-bound signer under the same policy', async () => {
    const tdxPki = await buildPki('evidence-signer.swarm.local', {
      signerChallenge: { type: 'tdx', teeEvidence: true },
    });
    const { signedStatement } = await buildSignedStatement({ pki: tdxPki });

    const result = await verifyStatement({
      envelope: signedStatement,
      trustedRoots: rootsOf(tdxPki),
      requireHardwareBoundSigner: true,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.signerBinding).toMatchObject({ challengeType: 'tdx', kind: 'quote', hardwareBound: true });
  });

  it('refuses a signer whose certificate records no challenge at all', async () => {
    const { signedStatement, pki: anonymous } = await buildSignedStatement();

    const result = await verifyStatement({
      envelope: signedStatement,
      trustedRoots: rootsOf(anonymous),
      requireHardwareBoundSigner: true,
    });

    expect(result).toMatchObject({ ok: false, stage: 'signer-binding' });
    if (result.ok) return;
    expect(result.reason).toContain('none recorded');
  });
});
