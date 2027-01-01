import { describe, expect, it } from 'vitest';

import { pinnedRootSchema, ROOT_PEM_MAX_CHARS, rootImportSchema, trustRecordSchema } from '../console.js';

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

/**
 * A certificate of `length` characters, in the shape a PEM has — the body's size
 * is the only thing these tests read off it, because the bound is the only thing
 * the schema says about it.
 */
const pemOf = (length: number): string => {
  const head = '-----BEGIN CERTIFICATE-----\n';
  const tail = '-----END CERTIFICATE-----\n';
  const body = length - head.length - tail.length;
  const lines = Math.ceil(body / 65);
  return `${head}${Array.from({ length: lines }, () => 'A'.repeat(64))
    .join('\n')
    .slice(0, body - 1)}\n${tail}`;
};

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

  /* The document this route exists for, at the size it actually has. A Swarm
     cloud root carries the TEE quote inside the certificate — on the recording
     stand's `tdx-azure` clouds that extension is 14,680 of the root's 15,833 DER
     bytes — so every file `pin-root` writes is over twenty thousand characters,
     and the bound that used to stand there refused all of them (SUP-1442). */
  it('parses a root the size a quote-carrying one is: 21,495 characters, as measured on the stand', () => {
    const pem = pemOf(21_495);

    expect(pem).toHaveLength(21_495);
    expect(pinnedRootSchema.safeParse({ ...ROOT, pem }).success).toBe(true);
  });

  /* Raised, not removed: the node parses this certificate and hashes it before it
     reads another field, and a field with no bound at all is one the parser can
     be made to work through. */
  it('still refuses a certificate past the bound', () => {
    expect(pinnedRootSchema.safeParse({ ...ROOT, pem: pemOf(ROOT_PEM_MAX_CHARS) }).success).toBe(true);
    expect(pinnedRootSchema.safeParse({ ...ROOT, pem: pemOf(ROOT_PEM_MAX_CHARS + 1) }).success).toBe(false);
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
