import { describe, expect, it } from 'vitest';

import { exchangeRequestSchema } from '../authzen.js';
import { admittedCallerSchema, handshakeDecisionSchema, identityDocumentSchema } from '../handshake.js';
import { allDocumentJsonSchemas, DOCUMENT_SCHEMA_NAMES, documentJsonSchema } from '../json-schema.js';
import { MAX_PASSPORT_DEPTH, passportClaimsSchema } from '../passport.js';
import { organizationPackSchema, policySetManifestSchema } from '../policy-set.js';
import { nodeSessionSchema, publicNodeStatusSchema } from '../session.js';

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

  /**
   * The organization signing key, which a node publishes since ADR-010 §2.1 and
   * this schema refused until SUP-1403.
   *
   * It is a **closed** schema and it is what the responder validates the gate's
   * envelope with, so a key it did not describe was not a key it ignored: every
   * peer of a deployment that published one refused its handshake with
   * `caller.identity.keys: Unrecognized key: "signing"` — which is every
   * deployment whose pack names an identity provider. The first end-to-end run
   * with a signing key on both sides of a real handshake is what found it.
   */
  describe('the keys an identity document publishes', () => {
    const key = (kid: string) => ({ kid, jwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } });
    const document = (keys: Record<string, unknown>) => ({
      version: '1' as const,
      hostname: 'clinic.conf-apps.superprotocol.dev',
      evidenceDigest: 'a'.repeat(64),
      spiffeId: `spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/${'a'.repeat(12)}`,
      instance: 'i-01',
      issuedAt: '2026-12-31T12:00:00.000Z',
      keys: { identity: key('identity-kid'), receipt: key('receipt-kid'), ...keys },
      signature: 'eyJhbGciOiJFUzI1NiJ9..signature',
    });

    it('accepts the two per-process keys on their own, as a node that applies nothing serves them', () => {
      expect(identityDocumentSchema.safeParse(document({})).success).toBe(true);
    });

    it('accepts the signing key and the keys a rotation retired', () => {
      const parsed = identityDocumentSchema.safeParse(
        document({ signing: key('signing-kid'), retiredSigning: [key('retired-kid')] }),
      );
      expect(parsed.success).toBe(true);
    });

    it('still refuses a key nobody declared, because this envelope is what a responder trusts', () => {
      expect(identityDocumentSchema.safeParse(document({ escrow: key('escrow-kid') })).success).toBe(false);
    });
  });
});

describe('the agent passport', () => {
  const scope = {
    attributeClasses: ['biomarker.x.presence'],
    outputKinds: ['range'],
    kMin: 10,
    kMax: 20,
    roundingWidthMin: 20,
    notAfter: '2026-12-27T12:15:00.000Z',
  };
  const claims = {
    iss: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e/i-01',
    sub: 'spiffe://pharma.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e/i-01',
    aud: 'spiffe://lab-a.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e/i-07',
    iat: 1_798_000_000,
    exp: 1_798_000_900,
    jti: '6a19f2c8b05d43e7',
    cnf: { jkt: 'q1GV9GfrA2ZeZRY-aUT1aSQEmA5Jy9GKtWv8DBb7AmE' },
    task: { id: 'ace8cd189445479a', purpose: 'cohort-feasibility', depth: 1, parentJti: '0fd22682b948a728' },
    scope,
    policy: { hash: `sha256/${'p'.repeat(43)}`, signer: 'clinic-officer' },
    exchange: { hash: `sha256/${'e'.repeat(43)}` },
    act: { sub: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e/i-01' },
  };

  it('accepts the delegated link of architecture 6', () => {
    expect(passportClaimsSchema.safeParse(claims).success).toBe(true);
  });

  it('requires the per-instance SVID, not the stable id the Cedar principal is', () => {
    // The instance is what makes the token one workload's; the stable id is what a pack can
    // derive and an entity store can hold (ADR-005 item 1).
    const stable = { ...claims, iss: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e' };
    expect(passportClaimsSchema.safeParse(stable).success).toBe(false);
  });

  it(`refuses a depth past ${MAX_PASSPORT_DEPTH}, because the chain is bounded by construction`, () => {
    const deep = { ...claims, task: { ...claims.task, depth: MAX_PASSPORT_DEPTH + 1 } };
    expect(passportClaimsSchema.safeParse(deep).success).toBe(false);
  });

  it('refuses a scope field it does not describe, so an unread bound cannot travel', () => {
    const extra = { ...claims, scope: { ...scope, kCeilingReally: 50 } };
    expect(passportClaimsSchema.safeParse(extra).success).toBe(false);
  });

  it('refuses a claim set with no holder key, which a bearer token would have', () => {
    const { cnf: _cnf, ...bearer } = claims;
    expect(passportClaimsSchema.safeParse(bearer).success).toBe(false);
  });

  it('refuses an attribute class that is not a boundary token', () => {
    const free = { ...claims, scope: { ...scope, attributeClasses: ['Patient Name'] } };
    expect(passportClaimsSchema.safeParse(free).success).toBe(false);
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
            displayName: 'Clinic',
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
          displayName: 'Clinic',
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

  /**
   * The Router API key is an unsigned sibling of `trust`, not a field inside it (SUP-1296).
   *
   * It sat in `trust.model` until the review of SUP-1295: the node copies the signed trust section
   * into its session bundle verbatim and `verify` re-checks the officer's signature over those
   * bytes, so a credential in there is published with the recording and nothing downstream may take
   * it out. The pair below is the whole rule — a model dependency needs a key, and a key with no
   * model dependency is a credential this deployment has no use for.
   */
  describe('the Router API key beside the signed trust section', () => {
    const packWith = (extra: { model?: unknown; credentials?: unknown }) => ({
      version: '1',
      organization: 'clinic',
      officer: { kid: 'k', jwk: {} },
      trust: {
        organization: 'clinic',
        roots: [],
        approvedDigests: [],
        peers: [],
        ...(extra.model === undefined ? {} : { model: extra.model }),
        boundary: {
          role: 'clinic',
          displayName: 'Clinic',
          evidenceDigest: 'a'.repeat(64),
          cloud: 'recording-cloud-2',
          cloudBuild: 'api-6d36444',
          datasetId: 'clinic-records',
          passportScope: { depth: 1, kMin: 10, kMax: 20 },
        },
      },
      trustSignature: 'aaa.bbb.ccc',
      ...(extra.credentials === undefined ? {} : { credentials: extra.credentials }),
    });

    const MODEL = {
      basePath: '/v1',
      name: 'qwen/qwen3-coder-next',
      sampling: { temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 2048 },
    };

    it('refuses a model dependency with the key inside the signed section', () => {
      const parsed = organizationPackSchema.safeParse(packWith({ model: { ...MODEL, apiKey: 'sk-live' } }));
      expect(parsed.success).toBe(false);
      // Named as the unknown field it now is, and by its path rather than by its value.
      expect(JSON.stringify(parsed.error?.issues)).toContain('trust');
      expect(JSON.stringify(parsed.error?.issues)).not.toContain('sk-live');
    });

    it('accepts a model dependency with the key beside it', () => {
      expect(
        organizationPackSchema.safeParse(packWith({ model: MODEL, credentials: { modelApiKey: 'sk-live' } })).success,
      ).toBe(true);
    });

    it('refuses a model dependency with no key anywhere', () => {
      const parsed = organizationPackSchema.safeParse(packWith({ model: MODEL }));
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toContain('credentials.modelApiKey');
    });

    it('refuses a key in a pack that declares no model dependency', () => {
      const parsed = organizationPackSchema.safeParse(packWith({ credentials: { modelApiKey: 'sk-live' } }));
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toContain('credentials.modelApiKey');
    });

    it('refuses a second credential smuggled in beside the key', () => {
      const parsed = organizationPackSchema.safeParse(
        packWith({ model: MODEL, credentials: { modelApiKey: 'sk-live', registryToken: 'shhh' } }),
      );
      expect(parsed.success).toBe(false);
    });
  });
});

describe('the session documents the dashboard reads', () => {
  const identity = {
    organization: 'clinic',
    displayName: 'Clinic',
    role: 'clinic',
    hostname: 'clinic.conf-apps.superprotocol.dev',
    evidenceDigest: 'a'.repeat(64),
    cloudBuild: 'api-6d36444',
    spiffeId: `spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/${'a'.repeat(12)}`,
    dataset: null,
  };

  const base = {
    version: '1' as const,
    sessionId: 's-clinic',
    startedAt: '2026-12-27T14:02:41.000Z',
    observedAt: '2026-12-27T14:03:00.000Z',
    identity,
    approvedPeers: [],
    peerVerdicts: [],
    handshakes: [],
    crossings: [],
  };

  const psi = {
    status: 'done' as const,
    protocol: 'ecdh-psi-p256',
    rounds: { completed: 2, total: 2 },
    selfSizeBucket: '100-1000',
    resultHash: 'c'.repeat(64),
  };

  it('publishes the exchange', () => {
    expect(publicNodeStatusSchema.safeParse({ ...base, psi }).success).toBe(true);
  });

  it('has nowhere to put the intersection size in the public document', () => {
    // The number the egress gateway rounds and thresholds (architecture 5.4).
    // `psi.run` carries its hash, so a status page carries neither.
    expect(publicNodeStatusSchema.safeParse({ ...base, psi: { ...psi, matches: 42 } }).success).toBe(false);
    expect(publicNodeStatusSchema.safeParse({ ...base, perimeter: { inside: [], psiMatches: 42 } }).success).toBe(
      false,
    );
  });

  it('lets a sponsor hold a verdict with nothing inside its perimeter', () => {
    // The sponsor reads no notes, calls no model and runs no round, so nothing of the data is
    // ever inside its frame — and it still holds the verdict it reached about the result that came
    // back. Requiring an item here stopped such a node composing its session document at all, which
    // its dashboard showed as `Node unreachable` (SUP-1283).
    const sponsor = nodeSessionSchema.safeParse({
      ...base,
      perimeter: {
        inside: [],
        feasibility: {
          studyId: 'sp-demo-01',
          verdict: 'feasible',
          cohortSize: { low: 20, high: 40, width: 20 },
          dropout: [{ criterionId: 'dx.primary', low: 0.3, high: 0.35 }],
        },
      },
    });
    expect(sponsor.success).toBe(true);
  });

  it('keeps the result that crossed inside the perimeter, on both sides of the exchange', () => {
    // The bucket the gateway produced, recorded by the side that released it and by the side that
    // received it: one field, because both hold the same bytes (SUP-1284). It is a statement
    // between the two organizations that agreed the exchange, so the document that carries it is
    // the one served on localhost and never the status page.
    const cohortResult = {
      direction: 'out' as const,
      cohortSize: { kind: 'range' as const, low: 20, high: 40, width: 20 },
      dropoutFactor: [
        { criterionId: 'biomarker.x.presence', share: { kind: 'range' as const, low: 0.3, high: 0.4, width: 0.1 } },
      ],
      provenance: { policyHash: 'd'.repeat(64), psiResultHash: 'e'.repeat(64), receiptSpanIds: ['4c1a7e9300000001'] },
    };

    expect(nodeSessionSchema.safeParse({ ...base, psi, perimeter: { inside: [], cohortResult } }).success).toBe(true);
    expect(
      nodeSessionSchema.safeParse({
        ...base,
        perimeter: { inside: [], cohortResult: { ...cohortResult, direction: 'in' } },
      }).success,
    ).toBe(true);
    expect(publicNodeStatusSchema.safeParse({ ...base, perimeter: { inside: [], cohortResult } }).success).toBe(false);
  });

  it('refuses a result that carries an exact count instead of a bucket', () => {
    // The gateway's two outputs are a range of the admitted width and a suppression marker below
    // the admitted `k`. There is no third shape, so a document cannot describe one.
    const exact = {
      direction: 'out' as const,
      cohortSize: { kind: 'count', n: 31 },
      dropoutFactor: [],
      provenance: { policyHash: 'd'.repeat(64), receiptSpanIds: ['4c1a7e9300000001'] },
    };
    expect(nodeSessionSchema.safeParse({ ...base, perimeter: { inside: [], cohortResult: exact } }).success).toBe(
      false,
    );
  });

  it('keeps it inside the perimeter, where the node serves it to its own screen', () => {
    const session = nodeSessionSchema.safeParse({
      ...base,
      psi,
      perimeter: {
        inside: [{ kind: 'note', label: 'Clinical notes read', count: 240 }],
        agentConclusion: 'Biomarker X is not in these records; a laboratory is needed.',
        psiMatches: 42,
      },
    });
    expect(session.success).toBe(true);
    // And the public half of that same session does not carry it.
    expect(publicNodeStatusSchema.safeParse(session.success ? session.data : {}).success).toBe(false);
  });
});
