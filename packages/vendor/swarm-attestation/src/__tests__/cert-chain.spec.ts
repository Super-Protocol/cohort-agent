import { BasicConstraintsExtension, KeyUsageFlags, KeyUsagesExtension } from '@peculiar/x509';
import { describe, expect, it } from 'vitest';
import { CertChainError, validateChain } from '../cert-chain.js';
import { buildPki, type FixtureAlgo } from './fixtures.js';

const ALGOS: FixtureAlgo[] = ['rsa', 'ec'];

describe('validateChain', () => {
  for (const algo of ALGOS) {
    it(`returns the chain when a ${algo} leaf → intermediate → root validates`, async () => {
      const pki = await buildPki('app.example.test', { algo });
      const result = await validateChain([pki.leaf.pem, pki.intermediate.pem, pki.root.pem]);

      expect(result.leaf.subject).toContain('app.example.test');
      expect(result.root.subject).toContain(`swarm-cloud-test-root-${algo}`);
      expect(result.rootFingerprint).toMatch(/^sha256\//);
    });
  }

  it('rejects an empty chain', async () => {
    await expect(validateChain([])).rejects.toBeInstanceOf(CertChainError);
  });

  it('rejects when issuer/subject does not link', async () => {
    const a = await buildPki('app.example.test');
    const b = await buildPki('other.example.test');
    await expect(validateChain([a.leaf.pem, b.intermediate.pem, b.root.pem])).rejects.toBeInstanceOf(CertChainError);
  });

  it('rejects when the chain does not terminate at a self-signed root', async () => {
    const pki = await buildPki('app.example.test');
    await expect(validateChain([pki.leaf.pem, pki.intermediate.pem])).rejects.toBeInstanceOf(CertChainError);
  });

  it('rejects an expired certificate', async () => {
    const pki = await buildPki('app.example.test');
    const farFuture = new Date(Date.now() + 10 * 365 * 24 * 60 * 60_000);
    await expect(
      validateChain([pki.leaf.pem, pki.intermediate.pem, pki.root.pem], { now: farFuture }),
    ).rejects.toBeInstanceOf(CertChainError);
  });

  it('rejects a chain whose root has no BasicConstraints extension', async () => {
    const pki = await buildPki('app.example.test', { rootOverrides: { basicConstraints: null } });
    await expect(validateChain([pki.leaf.pem, pki.intermediate.pem, pki.root.pem])).rejects.toMatchObject({
      name: 'CertChainError',
      message: expect.stringMatching(/is not a CA/),
    });
  });

  it('rejects a chain whose root has BasicConstraints.cA = false', async () => {
    const pki = await buildPki('app.example.test', {
      rootOverrides: { basicConstraints: new BasicConstraintsExtension(false, undefined, true) },
    });
    await expect(validateChain([pki.leaf.pem, pki.intermediate.pem, pki.root.pem])).rejects.toMatchObject({
      name: 'CertChainError',
      message: expect.stringMatching(/is not a CA/),
    });
  });

  it('rejects a chain whose root asserts KeyUsage but omits keyCertSign', async () => {
    const pki = await buildPki('app.example.test', {
      rootOverrides: { keyUsage: new KeyUsagesExtension(KeyUsageFlags.cRLSign, true) },
    });
    await expect(validateChain([pki.leaf.pem, pki.intermediate.pem, pki.root.pem])).rejects.toMatchObject({
      name: 'CertChainError',
      message: expect.stringMatching(/keyCertSign/),
    });
  });

  it('rejects a chain whose root pathLenConstraint is exceeded by chain depth', async () => {
    // pathLength=0 forbids any intermediate between root and EE; the standard 3-cert chain has 1.
    const pki = await buildPki('app.example.test', {
      rootOverrides: { basicConstraints: new BasicConstraintsExtension(true, 0, true) },
    });
    await expect(validateChain([pki.leaf.pem, pki.intermediate.pem, pki.root.pem])).rejects.toMatchObject({
      name: 'CertChainError',
      message: expect.stringMatching(/pathLenConstraint=0/),
    });
  });

  it('accepts a chain whose root has explicit pathLenConstraint that matches chain depth', async () => {
    const pki = await buildPki('app.example.test', {
      rootOverrides: { basicConstraints: new BasicConstraintsExtension(true, 1, true) },
    });
    const result = await validateChain([pki.leaf.pem, pki.intermediate.pem, pki.root.pem]);
    expect(result.leaf.subject).toContain('app.example.test');
  });

  it('accepts a chain whose root omits the KeyUsage extension entirely', async () => {
    // When KeyUsage is absent, X.509 considers all usages permitted; we only enforce keyCertSign
    // when the issuer asserts the extension.
    const pki = await buildPki('app.example.test', { rootOverrides: { keyUsage: null } });
    const result = await validateChain([pki.leaf.pem, pki.intermediate.pem, pki.root.pem]);
    expect(result.leaf.subject).toContain('app.example.test');
  });
});
