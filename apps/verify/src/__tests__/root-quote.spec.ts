import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BasicConstraintsExtension, Extension, X509Certificate, X509CertificateGenerator } from '@peculiar/x509';
import { describe, expect, it } from 'vitest';
import {
  decodeEvidenceKinds,
  networkTypeFromCertificate,
  ROOT_CA_NETWORK_TYPE_OID,
  verifyRootCertificate,
} from '../pin-root/root-quote.js';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const swarmRootPem = readFileSync(join(fixtures, 'swarm-root-ca.pem'), 'utf8');

/**
 * These run against the real `Super Swarm Root CA` as served by
 * `release.swarm.superprotocol.dev`, with collateral fetching off, so the quote's integrity and
 * its binding to that root's key are checked offline and the suite needs no network.
 */
describe('verifyRootCertificate — the Node port of the extension’s check (Q4)', () => {
  it('verifies the quote embedded in a real cloud root and its binding to that root’s key', async () => {
    const verdict = await verifyRootCertificate(swarmRootPem, { collateral: false });

    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.result).toMatchObject({ quoteIntegrity: true });
    expect(verdict.networkType).toEqual({ value: 'trusted', trusted: true });
    expect(verdict.reportDataBinding.matches).toBe(true);
    expect(verdict.reportDataBinding.publicKeyDigest).toBe(verdict.reportDataBinding.reportData);
    expect(verdict.checks).toMatchObject({
      quoteIntegrity: true,
      reportDataBinding: true,
      networkTypeTrusted: true,
    });
  });

  it('does not call a root valid on the strength of the clauses an offline run can check', async () => {
    // The offline run cannot reach Intel's collateral, Super Protocol's measurement registry or
    // MAA. Those clauses are reported as unevaluated and the certificate is not valid — saying
    // otherwise would be claiming a check that did not happen.
    const verdict = await verifyRootCertificate(swarmRootPem, { collateral: false });

    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.certificateValid).toBe(false);
    expect(verdict.checks).toMatchObject({
      certChainRevocation: 'not-evaluated',
      tdxTcbStatus: 'not-evaluated',
      qeTcbStatus: 'not-evaluated',
      mrEnclaveTrusted: 'not-evaluated',
    });
    expect(verdict.unmet).toEqual([
      'certChainRevocation (not evaluated)',
      'tdxTcbStatus (not evaluated)',
      'qeTcbStatus (not evaluated)',
      'mrEnclaveTrusted (not evaluated)',
    ]);
    expect(verdict.collateral).toMatchObject({ requested: false });
  });

  it('reads the evidence as Intel TDX, which is what every production host runs', async () => {
    expect(decodeEvidenceKinds(swarmRootPem)).toEqual(['intelTdxQemu']);
  });

  it('refuses a certificate that carries no TEE evidence at all', async () => {
    const plain = await selfSigned();
    const verdict = await verifyRootCertificate(plain, { collateral: false });
    expect(verdict).toMatchObject({ ok: false });
    if (verdict.ok) return;
    expect(verdict.error).toContain('no TEE evidence');
  });

  it('refuses something that is not a certificate', async () => {
    const verdict = await verifyRootCertificate('-----BEGIN CERTIFICATE-----\nnope\n-----END CERTIFICATE-----');
    expect(verdict).toMatchObject({ ok: false });
    if (verdict.ok) return;
    expect(verdict.error).toContain('does not parse');
  });
});

describe('the network-type extension fails closed', () => {
  it('accepts only the exact value "trusted"', async () => {
    expect(networkTypeFromCertificate(new X509Certificate(swarmRootPem))).toEqual({
      value: 'trusted',
      trusted: true,
    });
  });

  it.each(['testnet', 'Trusted', 'trusted-ish', ''])('refuses the network type %o', async (value) => {
    const pem = await selfSigned(value);
    expect(networkTypeFromCertificate(new X509Certificate(pem))).toMatchObject({ trusted: false });
  });

  it('refuses a certificate with no network-type extension', async () => {
    const pem = await selfSigned();
    expect(networkTypeFromCertificate(new X509Certificate(pem))).toEqual({ value: null, trusted: false });
  });
});

async function selfSigned(networkType?: string): Promise<string> {
  const keys = (await globalThis.crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', publicExponent: new Uint8Array([1, 0, 1]), modulusLength: 2048 },
    true,
    ['sign', 'verify'],
  )) as webcrypto.CryptoKeyPair;
  const extensions: Extension[] = [new BasicConstraintsExtension(true, undefined, true)];
  if (networkType !== undefined) {
    extensions.push(new Extension(ROOT_CA_NETWORK_TYPE_OID, false, Buffer.from(networkType, 'utf8')));
  }
  const certificate = await X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: 'CN=not-a-tee-root',
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 60_000),
    signingAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    keys,
    extensions,
  });
  return certificate.toString('pem');
}
