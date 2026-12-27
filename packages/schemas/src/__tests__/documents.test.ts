import { describe, expect, it } from 'vitest';

import { exchangeRequestSchema } from '../authzen.js';
import { admittedCallerSchema, handshakeDecisionSchema, identityDocumentSchema } from '../handshake.js';
import { allDocumentJsonSchemas, DOCUMENT_SCHEMA_NAMES, documentJsonSchema } from '../json-schema.js';
import { organizationPackSchema, policySetManifestSchema } from '../policy-set.js';

/**
 * The documents the handshake and the boundary are built from (SUP-1243). The
 * A2A messages have their own suite (`schemas.test.ts`, SUP-1244).
 */
describe('the published document schemas', () => {
  it.each(DOCUMENT_SCHEMA_NAMES)('%s is a draft 2020-12 object schema', (name) => {
    const schema = documentJsonSchema(name);
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.type).toBe('object');
  });

  // Every document that travels on the wire is closed: an unexpected field is an
  // error rather than something a reader has to notice (architecture 5.1).
  const CLOSED = DOCUMENT_SCHEMA_NAMES.filter((name) => name !== 'OrganizationPack');

  it.each(CLOSED)('%s forbids properties it does not describe', (name) => {
    expect(documentJsonSchema(name).additionalProperties).toBe(false);
  });

  it('leaves the organization pack open, because two readers share one signed object', () => {
    // `TrustStore` (SUP-1242) reads the roots, the peers and the approved
    // digests out of `trust`; this package reads the boundary half of the same
    // object. A closed schema here would reject the half it does not own, and
    // the officer's signature covers all of it either way.
    expect(documentJsonSchema('OrganizationPack').additionalProperties).not.toBe(false);
  });

  it('publishes one schema per named document shape', () => {
    expect(Object.keys(allDocumentJsonSchemas()).sort()).toEqual([...DOCUMENT_SCHEMA_NAMES].sort());
  });
});

describe('the exchange request validator', () => {
  const valid = {
    subject: {
      type: 'agent',
      id: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e',
      properties: { instance: 'i-01' },
    },
    action: { name: 'exchange' },
    resource: { type: 'dataset', id: 'clinic-records' },
    context: {
      outputKind: 'range',
      minSampleSize: 10,
      roundingWidth: 20,
      attributeClasses: ['dx.c50', 'biomarker.x.presence', 'age.band'],
      rawRecords: false,
      freeText: false,
      purpose: 'cohort-feasibility',
      passportDepth: 1,
      passportKMin: 10,
      passportKMax: 20,
    },
  };

  it('accepts the request of architecture 4.3', () => {
    expect(exchangeRequestSchema.safeParse(valid).success).toBe(true);
  });

  it('refuses a subject id that is not a Cohort Agent SPIFFE ID', () => {
    expect(exchangeRequestSchema.safeParse({ ...valid, subject: { ...valid.subject, id: 'clinic' } }).success).toBe(
      false,
    );
  });

  it('refuses an unknown action name rather than ignoring it', () => {
    expect(exchangeRequestSchema.safeParse({ ...valid, action: { name: 'read' } }).success).toBe(false);
  });

  it('refuses a context field the schema does not describe', () => {
    expect(
      exchangeRequestSchema.safeParse({ ...valid, context: { ...valid.context, notes: 'free text' } }).success,
    ).toBe(false);
  });

  it('refuses an attribute class that is not a token', () => {
    const broken = { ...valid, context: { ...valid.context, attributeClasses: ['Patient Name'] } };
    expect(exchangeRequestSchema.safeParse(broken).success).toBe(false);
  });

  it('refuses a fractional sample size, which no canonical form could carry', () => {
    const broken = { ...valid, context: { ...valid.context, minSampleSize: 10.5 } };
    expect(exchangeRequestSchema.safeParse(broken).success).toBe(false);
  });
});

describe('the handshake documents', () => {
  it('requires a decision to name the stage it was reached at', () => {
    expect(
      handshakeDecisionSchema.safeParse({
        outcome: 'BLOCKED',
        reason: 'no',
        exchangeHash: `sha256/${'a'.repeat(43)}`,
      }).success,
    ).toBe(false);
  });

  it('accepts only the hash framing the repository writes', () => {
    const decision = {
      outcome: 'BLOCKED' as const,
      stage: 'attestation.digest' as const,
      reason: 'no',
      exchangeHash: `sha256:${'a'.repeat(64)}`,
    };
    expect(handshakeDecisionSchema.safeParse(decision).success).toBe(false);
    expect(handshakeDecisionSchema.safeParse({ ...decision, exchangeHash: `sha256/${'a'.repeat(43)}` }).success).toBe(
      true,
    );
  });

  it('requires every fact in the admitted-caller envelope', () => {
    expect(admittedCallerSchema.safeParse({ hostname: 'clinic.conf-apps.superprotocol.dev' }).success).toBe(false);
  });

  it('refuses an identity document without a signature', () => {
    expect(identityDocumentSchema.safeParse({ version: '1', hostname: 'a.example.org' }).success).toBe(false);
  });
});

describe('the policy-set manifest and the organization pack', () => {
  it('requires the manifest to record the mapping version it was approved against', () => {
    expect(
      policySetManifestSchema.safeParse({
        version: '0.1.0',
        organization: 'clinic',
        author: 'a',
        approvedBy: 'b',
        approvedAt: '2026-12-27T00:00:00.000Z',
        cedarLangVersion: '4.7',
        files: [{ path: 'boundary.cedar', sha256: `sha256/${'a'.repeat(43)}` }],
        meaningHash: `sha256/${'b'.repeat(43)}`,
      }).success,
    ).toBe(false);
  });

  it('refuses a pack whose own evidence digest is not hex', () => {
    expect(
      organizationPackSchema.safeParse({
        version: '1',
        organization: 'clinic',
        officer: { kid: 'k', jwk: {} },
        trust: {
          organization: 'clinic',
          peers: [],
          boundary: {
            role: 'clinic',
            evidenceDigest: 'not-a-digest',
            cloud: 'recording-cloud-2',
            cloudBuild: 'api-6d36444',
            datasetId: 'clinic-records',
            passportScope: { depth: 1, kMin: 10, kMax: 20 },
          },
        },
        trustSignature: 'aaa.bbb.ccc',
      }).success,
    ).toBe(false);
  });

  it('keeps the trust section open, because SUP-1242 owns the rest of it', () => {
    // `roots` and `approvedDigests` are read by `TrustStore`; this schema reads
    // the boundary half of the same signed object and must not reject the rest.
    const pack = {
      version: '1',
      organization: 'clinic',
      officer: { kid: 'k', jwk: {} },
      trust: {
        organization: 'clinic',
        roots: [],
        approvedDigests: [],
        peers: [],
        boundary: {
          role: 'clinic',
          evidenceDigest: 'a'.repeat(64),
          cloud: 'recording-cloud-2',
          cloudBuild: 'api-6d36444',
          datasetId: null,
          passportScope: { depth: 1, kMin: 10, kMax: 20 },
        },
      },
      trustSignature: 'aaa.bbb.ccc',
    };
    expect(organizationPackSchema.safeParse(pack).success).toBe(true);
  });
});
