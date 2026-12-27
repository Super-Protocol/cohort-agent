import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { describe, expect, it } from 'vitest';
import { extractSecp256k1PublicPoint, isSecp256k1Cert, verifySecp256k1 } from '../crypto-secp256k1.js';
import { buildPki } from './fixtures.js';

// These tests exercise the noble/forge fallback path directly, independent of Web Crypto.
// In production browsers (Chrome/Electron) this is the only path that can verify secp256k1
// signatures because subtle.crypto historically does not expose K-256.

describe('crypto-secp256k1 fallback (no Web Crypto involvement)', () => {
  it('extracts an uncompressed 65-byte public point from a real secp256k1 SPKI', async () => {
    const pki = await buildPki('app.example.test', { algo: 'ec' });
    const spki = new Uint8Array(pki.leaf.cert.publicKey.rawData);
    const point = extractSecp256k1PublicPoint(spki);
    expect(point.length).toBe(65);
    expect(point[0]).toBe(0x04);
  });

  it('rejects an SPKI without an uncompressed point (e.g. RSA)', async () => {
    const pki = await buildPki('app.example.test', { algo: 'rsa' });
    expect(() => extractSecp256k1PublicPoint(new Uint8Array(pki.leaf.cert.publicKey.rawData))).toThrow();
  });

  it('flags secp256k1 certificates and ignores RSA ones', async () => {
    const ec = await buildPki('app.example.test', { algo: 'ec' });
    const rsa = await buildPki('app.example.test', { algo: 'rsa' });
    expect(isSecp256k1Cert(ec.leaf.cert)).toBe(true);
    expect(isSecp256k1Cert(rsa.leaf.cert)).toBe(false);
  });

  it('verifies a known-good signature using the noble fallback (compact form)', async () => {
    const pki = await buildPki('app.example.test', { algo: 'ec' });
    // Export the EC private key as JWK to obtain raw `d` bytes for noble signing.
    const jwk = await crypto.subtle.exportKey('jwk', pki.leaf.privateKey);
    const dBytes = base64UrlDecode(jwk.d as string);
    const message = new TextEncoder().encode('hello attestation');
    const signature = secp256k1.sign(sha256(message), dBytes).toCompactRawBytes();

    const ok = verifySecp256k1(signature, message, new Uint8Array(pki.leaf.cert.publicKey.rawData));
    expect(ok).toBe(true);
  });

  it('returns false for a tampered signature', async () => {
    const pki = await buildPki('app.example.test', { algo: 'ec' });
    const jwk = await crypto.subtle.exportKey('jwk', pki.leaf.privateKey);
    const dBytes = base64UrlDecode(jwk.d as string);
    const message = new TextEncoder().encode('hello attestation');
    const signature = secp256k1.sign(sha256(message), dBytes).toCompactRawBytes();

    // Flip a bit.
    signature[0] ^= 0x01;
    const ok = verifySecp256k1(signature, message, new Uint8Array(pki.leaf.cert.publicKey.rawData));
    expect(ok).toBe(false);
  });

  it('verifies using a DER-encoded signature (X.509 format)', async () => {
    const pki = await buildPki('app.example.test', { algo: 'ec' });
    const jwk = await crypto.subtle.exportKey('jwk', pki.leaf.privateKey);
    const dBytes = base64UrlDecode(jwk.d as string);
    const message = new TextEncoder().encode('hello attestation');
    const sig = secp256k1.sign(sha256(message), dBytes);
    const derSig = sig.toDERRawBytes();

    const ok = verifySecp256k1(derSig, message, new Uint8Array(pki.leaf.cert.publicKey.rawData));
    expect(ok).toBe(true);
  });
});

function base64UrlDecode(s: string): Uint8Array {
  const padded = s
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(s.length + ((4 - (s.length % 4)) % 4), '=');
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
