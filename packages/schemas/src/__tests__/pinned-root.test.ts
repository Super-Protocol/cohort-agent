import { describe, expect, it } from 'vitest';

import { pinnedRootSchema, rootImportSchema, trustRecordSchema } from '../console.js';

/**
 * The pinned-root document as a contract (ADR-010 §4.4, SUP-1419).
 *
 * The second document in this repository that crosses *into* the enclave from a
 * file somebody chose in a browser, and the one the node can check least about:
 * the quote verifier is BUSL-1.1 code confined to `apps/verify`, so what the
 * enclave holds this document to is its shape, the fingerprint of the certificate
 * inside it and the verdict the command-line tool reached at pin time. What the
 * schema refuses is therefore part of the design rather than hygiene — a field it
 * let through loosely is a field no later check is written against.
 */
const FINGERPRINT = `sha256/${'A'.repeat(43)}`;
const PEM = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';

const ROOT = {
  cloud: 'swarm-eu-2',
  name: 'CN=swarm-eu-2-root',
  pem: PEM,
  fingerprint: FINGERPRINT,
  quoteVerdict: {
    verified: true,
    kind: 'tdx',
    networkType: 'trusted',
    mrEnclave: 'b'.repeat(96),
    checks: { 'tcb.up-to-date': true, 'mrsigner.expected': 'not-evaluated' },
    verdictHash: `sha256/${'B'.repeat(43)}`,
  },
  pinnedBy: 'privacy-officer@clinic.example',
  pinnedAt: '2026-12-30T09:00:00.000Z',
};

describe('the pinned-root document the command-line tool writes', () => {
  it('parses the file `policy pin-root` produces, whole', () => {
    expect(pinnedRootSchema.safeParse(ROOT).success).toBe(true);
  });

  it('keeps the two optional halves of the verdict optional, because an offline pin has neither', () => {
    const { mrEnclave: _m, checks: _c, verdictHash: _v, ...minimal } = ROOT.quoteVerdict;
    expect(pinnedRootSchema.safeParse({ ...ROOT, quoteVerdict: minimal }).success).toBe(true);
  });

  /* The verdict a pin-time run reached, clause by clause. `not-evaluated` is a
     third answer beside true and false and is in the schema for that reason: a
     clause the verifier skipped is not a clause that failed, and an officer
     reading the report signs off on which is which. */
  it('admits a clause the verifier did not evaluate, and nothing else in its place', () => {
    const checks = { 'tcb.up-to-date': 'skipped' };
    expect(pinnedRootSchema.safeParse({ ...ROOT, quoteVerdict: { ...ROOT.quoteVerdict, checks } }).success).toBe(false);
  });

  it('refuses a fingerprint that is not sha256/<base64url>, which the node compares against the certificate', () => {
    expect(pinnedRootSchema.safeParse({ ...ROOT, fingerprint: 'a'.repeat(64) }).success).toBe(false);
  });

  it('refuses a field nobody declared, like every other document here', () => {
    expect(pinnedRootSchema.safeParse({ ...ROOT, signature: 'nope' }).success).toBe(false);
  });

  /* `verified: false` parses and is refused by the node with the field on it
     (`root.quoteVerdict.verified`), rather than being refused here as a shape
     error. The difference is what a person reads: "that document's pin-time
     verdict did not pass" is an answer about their file, and a body the parser
     rejected is a 400 with a path in it. */
  it('parses a verdict that did not pass, so the refusal can name the field instead', () => {
    expect(
      pinnedRootSchema.safeParse({ ...ROOT, quoteVerdict: { ...ROOT.quoteVerdict, verified: false } }).success,
    ).toBe(true);
  });
});

describe('importing one', () => {
  const IMPORT = { root: ROOT, baseGeneration: 3, reason: 'the root of swarm-eu-2 was pinned with the CLI' };

  it('carries the document verbatim, with the generation it was read against and a reason', () => {
    expect(rootImportSchema.safeParse(IMPORT).success).toBe(true);
  });

  it('refuses an import with no reason, because every link of this chain says why it exists', () => {
    expect(rootImportSchema.safeParse({ ...IMPORT, reason: '' }).success).toBe(false);
  });

  it('records which root a generation pinned, named rather than repeated', () => {
    const record = {
      version: '1' as const,
      organization: 'clinic',
      name: 'root.imported',
      generation: 4,
      at: '2026-12-30T09:05:00.000Z',
      trustHash: FINGERPRINT,
      previousHash: FINGERPRINT,
      signerKid: 'A'.repeat(43),
      pinnedRoot: { cloud: ROOT.cloud, name: ROOT.name, fingerprint: ROOT.fingerprint },
    };

    expect(trustRecordSchema.safeParse(record).success).toBe(true);
    // Not the PEM and not the verdict: the whole document is in the trust section
    // this record's `trustHash` covers, and a record that repeated it would be a
    // second copy of the thing the hash is over.
    expect(trustRecordSchema.safeParse({ ...record, pinnedRoot: { ...record.pinnedRoot, pem: PEM } }).success).toBe(
      false,
    );
  });
});
