import { describe, expect, it } from 'vitest';

import {
  appliedRecordSchema,
  consoleExportSchema,
  exportedSigningKeySchema,
  setImportedSchema,
  trustRecordSchema,
} from '../console.js';

/**
 * The export archive as a contract (ADR-010 §3.7, SUP-1404).
 *
 * The archive is the one document in this repository that crosses *into* the
 * enclave from a file somebody uploads, so what it refuses is as much of the
 * design as what it carries. Three things here are load-bearing and none of them
 * is checkable at run time by the code that reads the archive:
 *
 *  - **No private key material.** A retired signing key verifies what it signed
 *    and signs nothing ever again, so a JWK with a `d` in it has no use on the far
 *    side of an import and is refused rather than stripped.
 *  - **`includesPrivate` describes the document.** The flag and the section have
 *    to agree, or an officer reading "no private store" off a file that carries
 *    one would be reading a claim nothing checked.
 *  - **`importedFrom` is on both chains' records**, because the two are read
 *    separately and a reader of either is owed the fact that a generation came
 *    out of an archive.
 */
const HASH = `sha256/${'A'.repeat(43)}`;
const KID = 'A'.repeat(43);
const DIGEST = 'a'.repeat(64);

const PUBLIC_JWK = {
  kty: 'EC',
  crv: 'P-256',
  x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
  y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
  alg: 'ES256',
  use: 'sig',
};

const RECORD = {
  version: '1',
  organization: 'clinic',
  name: 'set.imported',
  generation: 4,
  at: '2026-12-31T19:25:28.773Z',
  policyHash: HASH,
  previousHash: HASH,
  policyVersion: '4',
  signerKid: KID,
};

const ARCHIVE = {
  version: '1',
  organization: 'clinic',
  exportedAt: '2026-12-31T19:25:28.773Z',
  source: { hostname: 'clinic.test', evidenceDigest: DIGEST, generation: 0, trustGeneration: 0 },
  officerKid: KID,
  keys: { signing: { kid: KID, publicJwk: PUBLIC_JWK }, retiredSigning: [] },
  generations: [
    {
      generation: 0,
      signed: { record: { ...RECORD, generation: 0, previousHash: undefined }, signature: 'jws' },
      files: { 'policy-set.json': 'e30=' },
      slots: [{ id: 'minimum', value: '15', effect: 'permit', source: 'clinic-aggregates' }],
      summaries: { 'clinic-aggregates': 'anything' },
    },
  ],
  trust: [
    {
      generation: 0,
      trust: { version: '1', organization: 'clinic', roots: [], peers: [], approvedDigests: [] },
      trustHash: HASH,
      signature: 'jws',
      signerKid: KID,
      signed: {
        record: {
          version: '1',
          organization: 'clinic',
          name: 'console.initialised',
          generation: 0,
          at: '2026-12-31T19:25:28.773Z',
          trustHash: HASH,
          signerKid: KID,
        },
        signature: 'jws',
      },
    },
  ],
  provenance: { version: '1', organization: 'clinic', records: [] },
  trustProvenance: { version: '1', organization: 'clinic', records: [] },
  ledger: { 'manifest.json': 'e30=' },
  includesPrivate: false,
};

describe('the export archive', () => {
  it('accepts an archive that carries the published halves and nothing else', () => {
    expect(consoleExportSchema.safeParse(ARCHIVE).success).toBe(true);
  });

  /**
   * The one refusal this schema exists for. ADR-010 §3.7 exports the public
   * halves; a `d` beside them would be the private half of a key that signs this
   * organization's boundary, in a file an officer downloads over HTTP and saves
   * wherever their browser saves things.
   */
  it('refuses a signing key that carries its private half', () => {
    const parsed = exportedSigningKeySchema.safeParse({
      kid: KID,
      publicJwk: { ...PUBLIC_JWK, d: 'the-private-half' },
    });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toMatch(/private half/);
  });

  it('refuses a key labelled with something that is not a key id', () => {
    expect(exportedSigningKeySchema.safeParse({ kid: 'not a kid!', publicJwk: PUBLIC_JWK }).success).toBe(false);
  });

  it('refuses an RSA or Ed25519 key: the chain is ES256 throughout', () => {
    expect(
      exportedSigningKeySchema.safeParse({ kid: KID, publicJwk: { kty: 'OKP', crv: 'Ed25519', x: 'a', y: 'b' } })
        .success,
    ).toBe(false);
  });

  it('refuses an archive whose flag says there is no private store while there is one', () => {
    const parsed = consoleExportSchema.safeParse({
      ...ARCHIVE,
      includesPrivate: false,
      private: { actors: {}, tokens: [], trustTokens: [] },
    });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['includesPrivate']);
  });

  it('refuses an archive that claims a private store it does not carry', () => {
    expect(consoleExportSchema.safeParse({ ...ARCHIVE, includesPrivate: true }).success).toBe(false);
  });

  it('refuses an archive with no generations at all', () => {
    expect(consoleExportSchema.safeParse({ ...ARCHIVE, generations: [] }).success).toBe(false);
    expect(consoleExportSchema.safeParse({ ...ARCHIVE, trust: [] }).success).toBe(false);
  });

  it('refuses a field nobody declared, like every other document here', () => {
    expect(consoleExportSchema.safeParse({ ...ARCHIVE, somethingElse: true }).success).toBe(false);
  });

  it('carries the source deployment and its last generation on an imported record of either chain', () => {
    const importedFrom = { organization: 'clinic', generation: 7, hostname: 'clinic.test', evidenceDigest: DIGEST };

    expect(appliedRecordSchema.safeParse({ ...RECORD, importedFrom }).success).toBe(true);
    expect(
      trustRecordSchema.safeParse({
        version: '1',
        organization: 'clinic',
        name: 'set.imported',
        generation: 2,
        at: RECORD.at,
        trustHash: HASH,
        previousHash: HASH,
        signerKid: KID,
        importedFrom,
      }).success,
    ).toBe(true);
  });

  it('answers an import with both generations, because the two chains number apart', () => {
    const parsed = setImportedSchema.safeParse({
      generation: 4,
      previousGeneration: 3,
      trustGeneration: 2,
      previousTrustGeneration: 1,
      policyHash: HASH,
      previousHash: HASH,
      source: { organization: 'clinic', generation: 7 },
      adoptedKeys: [KID],
      receiptSpanId: '0123456789abcdef',
    });

    expect(parsed.success).toBe(true);
    // Generation 0 is never the answer to an import: an import always takes a
    // generation of its own.
    expect(setImportedSchema.safeParse({ ...parsed.data, generation: 0 }).success).toBe(false);
  });
});
