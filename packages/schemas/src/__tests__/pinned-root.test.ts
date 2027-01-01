import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import type { PinnedRootDocument } from '../console.js';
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
/** A stand-in for the chain hashes a trust record carries; not this root's. */
const FINGERPRINT = `sha256/${'A'.repeat(43)}`;

/**
 * A real pinned-root document, as `cohort-agent policy pin-root` wrote it.
 *
 * The root of cloud `cohort-rec-b`, pinned by `denis` on 28 Dec 2026 for the five
 * recording organizations — the same certificate `cohort-rec-lab-a` serves at the
 * end of the chain in its Deployment Evidence, and the same two roots the anchored
 * pack of `recordings/2026-12-30` carries. It is checked in rather than built
 * here, and it is checked in *whole*, because a stub is how this schema came to
 * cap the certificate at twenty thousand characters when no document the tool
 * writes is under twenty-one thousand (SUP-1442). A contract tested against a
 * 54-character certificate is a contract tested against nothing the enclave will
 * ever be given.
 *
 * Nothing in it is a secret: a cloud's root certificate is published at
 * `/.well-known/swarm-evidence` by the cloud itself, and the verdict beside it is
 * the command-line tool's report on that public certificate.
 */
const ROOT = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/root-cohort-rec-b.json', import.meta.url)), 'utf8'),
) as PinnedRootDocument;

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

  /* The size the bound has to hold, stated as a number so a later edit cannot
     quietly fall under it again. The quote lives in extension
     `0.6.9.42.840.113741.1337.6` of the certificate — for
     `TEE_EVIDENCE_TYPE_INTEL_TDX_AZURE` it carries Intel's PCK chain with it —
     and that extension is 14,680 of this root's 15,833 DER bytes. */
  it('carries a certificate of 21,495 characters, which is what a pinned root is', () => {
    expect(ROOT.pem).toHaveLength(21_495);
    expect(ROOT.quoteVerdict.kind).toBe('TEE_EVIDENCE_TYPE_INTEL_TDX_AZURE');
  });

  /* Raised, not removed (ADR-010 §3.7 item 4): the body of this route is an
     allocation the caller sizes, and the certificate is parsed inside the enclave.
     One character over is refused — on the real document, so what the bound is
     measured against is the thing it exists for. */
  it('still refuses a certificate one character past the bound', () => {
    const atTheBound = ROOT.pem + 'A'.repeat(ROOT_PEM_MAX_CHARS - ROOT.pem.length);
    const overIt = `${atTheBound}A`;

    expect(atTheBound).toHaveLength(ROOT_PEM_MAX_CHARS);
    expect(pinnedRootSchema.safeParse({ ...ROOT, pem: atTheBound }).success).toBe(true);
    expect(pinnedRootSchema.safeParse({ ...ROOT, pem: overIt }).success).toBe(false);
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
  const IMPORT = { root: ROOT, baseGeneration: 3, reason: 'the root of cohort-rec-b was pinned with the CLI' };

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
    expect(
      trustRecordSchema.safeParse({ ...record, pinnedRoot: { ...record.pinnedRoot, pem: ROOT.pem } }).success,
    ).toBe(false);
  });
});
