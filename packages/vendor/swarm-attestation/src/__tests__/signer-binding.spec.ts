import { describe, expect, it } from 'vitest';
import { isHardwareChallengeType, readSignerBinding } from '../signer-binding.js';
import { buildPki, type SignerChallengeFixture } from './fixtures.js';

async function bindingFor(challenge: SignerChallengeFixture | undefined) {
  const pki = await buildPki('evidence-signer.swarm.local', { signerChallenge: challenge });
  return readSignerBinding(pki.leaf.pem);
}

describe('readSignerBinding', () => {
  it('reports a TDX leaf as bound to a quote', async () => {
    const binding = await bindingFor({ type: 'tdx', teeEvidence: true });
    expect(binding).toMatchObject({
      challengeType: 'tdx',
      challengeSubtype: null,
      kind: 'quote',
      hardwareBound: true,
      teeEvidenceEmbedded: true,
    });
  });

  // `tdx` is a prefix of both, so a naive substring match would mislabel them.
  it.each([
    'tdx-google',
    'tdx-azure',
    'sev-snp',
    'sev-snp-azure',
  ] as const)('distinguishes the %s platform from its prefix', async (type) => {
    const binding = await bindingFor({ type });
    expect(binding.challengeType).toBe(type);
    expect(binding.hardwareBound).toBe(true);
  });

  it('reports a token leaf as bound to a secret, not to hardware', async () => {
    const binding = await bindingFor({ type: 'token' });
    expect(binding).toMatchObject({ challengeType: 'token', kind: 'secret', hardwareBound: false });
    expect(binding.teeEvidenceEmbedded).toBeUndefined();
  });

  it('treats a certificate challenge as hardware-bound only through its subtype', async () => {
    const attested = await bindingFor({ type: 'certificate', subtype: 'sev-snp' });
    expect(attested).toMatchObject({
      challengeType: 'certificate',
      challengeSubtype: 'sev-snp',
      kind: 'attested-certificate',
      hardwareBound: true,
    });
  });

  it('refuses to call a certificate challenge of unknown origin hardware-bound', async () => {
    const binding = await bindingFor({ type: 'certificate' });
    expect(binding).toMatchObject({ challengeType: 'certificate', kind: 'unknown', hardwareBound: false });
  });

  it('reports an untrusted-network leaf as not hardware-bound', async () => {
    const binding = await bindingFor({ type: 'untrusted' });
    expect(binding).toMatchObject({ challengeType: 'untrusted', kind: 'secret', hardwareBound: false });
  });

  // A certificate from outside this PKI records no challenge at all. Guessing
  // "hardware" there would be strictly worse than reporting nothing.
  // The regression the exact match exists for: a scan would read any of these
  // as a genuine quote and satisfy a bank's policy with it.
  it.each([
    'tdx-simulated',
    'fake-tdx',
    'sev-snp-debug',
    'not-sev-snp-at-all',
    'TDX',
  ])('refuses to read %s as a known challenge type', async (type) => {
    const binding = await bindingFor({ type });
    expect(binding).toMatchObject({ challengeType: null, kind: 'unknown', hardwareBound: false });
  });

  // Exact on the value, not on the framing: padding is not a different type.
  it('still reads a known type padded with whitespace', async () => {
    const binding = await bindingFor({ type: ' tdx\n' });
    expect(binding).toMatchObject({ challengeType: 'tdx', kind: 'quote', hardwareBound: true });
  });

  // Same rule one level down: a certificate challenge whose subtype is merely
  // tdx-shaped must not promote the leaf to hardware-bound.
  it('refuses a certificate challenge whose subtype only looks like a hardware type', async () => {
    const binding = await bindingFor({ type: 'certificate', subtype: 'tdx-simulated' });
    expect(binding).toMatchObject({
      challengeType: 'certificate',
      challengeSubtype: null,
      kind: 'unknown',
      hardwareBound: false,
    });
  });

  it('reports a leaf with no challenge extension as unknown', async () => {
    const binding = await bindingFor(undefined);
    expect(binding).toEqual({
      challengeType: null,
      challengeSubtype: null,
      kind: 'unknown',
      hardwareBound: false,
    });
  });

  it('reports unparseable PEM as unknown rather than throwing', () => {
    expect(readSignerBinding('not a certificate')).toEqual({
      challengeType: null,
      challengeSubtype: null,
      kind: 'unknown',
      hardwareBound: false,
    });
  });
});

describe('isHardwareChallengeType', () => {
  it('accepts every evidence type the authority can verify a quote for', () => {
    for (const type of ['tdx', 'tdx-google', 'tdx-azure', 'sev-snp', 'sev-snp-azure'] as const) {
      expect(isHardwareChallengeType(type)).toBe(true);
    }
  });

  it('rejects the credential-based challenges and the absent case', () => {
    for (const type of ['token', 'certificate', 'untrusted'] as const) {
      expect(isHardwareChallengeType(type)).toBe(false);
    }
    expect(isHardwareChallengeType(null)).toBe(false);
  });
});
