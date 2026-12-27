import { CompactSign } from 'jose';
import { describe, expect, it } from 'vitest';
import { JwsError, verifyJws } from '../jws.js';
import { buildPki, signCompactJws } from './fixtures.js';

describe('verifyJws — RS256', () => {
  it('decodes a payload signed with the leaf RSA key', async () => {
    const pki = await buildPki('app.example.test', { algo: 'rsa' });
    const payload = {
      version: '1',
      kind: 'DeploymentEvidence',
      hostname: 'app.example.test',
      issuedAt: new Date().toISOString(),
      certFingerprint: 'sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      evidenceDigest: 'sha256/BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
    };
    const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
      .setProtectedHeader({ alg: 'RS256' })
      .sign(pki.leaf.privateKey);

    const decoded = await verifyJws(jws, pki.leaf.cert);
    expect(decoded).toEqual(payload);
  });

  it('throws JwsError when the payload is not a recognised evidence kind', async () => {
    const pki = await buildPki('app.example.test', { algo: 'rsa' });
    const payload = {
      version: '1',
      kind: 'UnknownKind',
      hostname: 'app.example.test',
      issuedAt: new Date().toISOString(),
      certFingerprint: 'sha256/AAAA',
    };
    const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
      .setProtectedHeader({ alg: 'RS256' })
      .sign(pki.leaf.privateKey);

    await expect(verifyJws(jws, pki.leaf.cert)).rejects.toBeInstanceOf(JwsError);
  });

  it('throws JwsError when the signature does not match the leaf key', async () => {
    const pkiA = await buildPki('app.example.test', { algo: 'rsa' });
    const pkiB = await buildPki('app.example.test', { algo: 'rsa' });
    const payload = {
      version: '1',
      kind: 'DeploymentEvidence',
      hostname: 'app.example.test',
      issuedAt: new Date().toISOString(),
      certFingerprint: 'sha256/AAAA',
    };
    const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
      .setProtectedHeader({ alg: 'RS256' })
      .sign(pkiB.leaf.privateKey);
    await expect(verifyJws(jws, pkiA.leaf.cert)).rejects.toBeInstanceOf(JwsError);
  });
});

describe('verifyJws — ES256K', () => {
  it('decodes a payload signed with a secp256k1 leaf key', async () => {
    const pki = await buildPki('app.example.test', { algo: 'ec' });
    const payload = {
      version: '1',
      kind: 'ControlPlaneEvidence',
      hostname: 'app.example.test',
      issuedAt: new Date().toISOString(),
      certFingerprint: 'sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      topologyDigest: 'sha256/CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
    };
    const jws = await signCompactJws(JSON.stringify(payload), 'ES256K', pki.leaf.privateKey);

    const decoded = await verifyJws(jws, pki.leaf.cert);
    expect(decoded).toEqual(payload);
  });

  it('throws JwsError when ES256K signature does not match the leaf key', async () => {
    const pkiA = await buildPki('app.example.test', { algo: 'ec' });
    const pkiB = await buildPki('app.example.test', { algo: 'ec' });
    const payload = {
      version: '1',
      kind: 'DeploymentEvidence',
      hostname: 'app.example.test',
      issuedAt: new Date().toISOString(),
      certFingerprint: 'sha256/AAAA',
      evidenceDigest: 'sha256/BBBB',
    };
    const jws = await signCompactJws(JSON.stringify(payload), 'ES256K', pkiB.leaf.privateKey);
    await expect(verifyJws(jws, pkiA.leaf.cert)).rejects.toBeInstanceOf(JwsError);
  });

  it('throws JwsError when the leaf cert is RSA but the JWS declares ES256K', async () => {
    const pki = await buildPki('app.example.test', { algo: 'rsa' });
    // Build a syntactically valid JWS body+header that claims ES256K. It does not need to verify;
    // the algorithm/leaf-key mismatch must be caught before signature verification is attempted.
    const headerB64 = btoa(JSON.stringify({ alg: 'ES256K' }))
      .replace(/=+$/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    const payloadB64 = btoa(JSON.stringify({ ok: true }))
      .replace(/=+$/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    const sigB64 = 'AA'.repeat(64);
    const jws = `${headerB64}.${payloadB64}.${sigB64}`;
    await expect(verifyJws(jws, pki.leaf.cert)).rejects.toBeInstanceOf(JwsError);
  });
});

describe('verifyJws — algorithm whitelist', () => {
  it('rejects HS256 (symmetric) outright', async () => {
    const pki = await buildPki('app.example.test', { algo: 'rsa' });
    const headerB64 = btoa(JSON.stringify({ alg: 'HS256' }))
      .replace(/=+$/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    const payloadB64 = btoa(JSON.stringify({ ok: true }))
      .replace(/=+$/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    const jws = `${headerB64}.${payloadB64}.AAAA`;
    await expect(verifyJws(jws, pki.leaf.cert)).rejects.toThrow(/unsupported JWS alg/);
  });

  it('rejects ES256 (P-256) — only ES256K is allowed for EC', async () => {
    const pki = await buildPki('app.example.test', { algo: 'rsa' });
    const headerB64 = btoa(JSON.stringify({ alg: 'ES256' }))
      .replace(/=+$/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    const payloadB64 = btoa(JSON.stringify({ ok: true }))
      .replace(/=+$/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    const jws = `${headerB64}.${payloadB64}.AAAA`;
    await expect(verifyJws(jws, pki.leaf.cert)).rejects.toThrow(/unsupported JWS alg/);
  });
});
