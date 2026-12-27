import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 as nobleSha256 } from '@noble/hashes/sha2';
import { Crypto as PeculiarCrypto } from '@peculiar/webcrypto';
import {
  BasicConstraintsExtension,
  cryptoProvider,
  ExtendedKeyUsageExtension,
  Extension,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
  X509Certificate,
  X509CertificateGenerator,
} from '@peculiar/x509';
import { CompactSign } from 'jose';
import { base64UrlEncode, sha256Fingerprint } from '../fingerprint.js';
import { CHALLENGE_SUBTYPE_OID, CHALLENGE_TYPE_OID, TEE_EVIDENCE_OID } from '../signer-binding.js';

import type {
  AttestationBundle,
  ControlPlaneEvidencePayload,
  DeploymentEvidencePayload,
  EvidenceKind,
  EvidencePayload,
  KubernetesControlPlaneEvidencePayload,
  NodeRequestEnvelope,
  NodeRequestEnvelopePayload,
  SignedNodeRequestEnvelope,
  SignedStatementEnvelope,
  WorkloadAttestationStatementPayload,
  WorkloadStatement,
} from '../types.js';

// @peculiar/webcrypto provides secp256k1 (`K-256`) support that Node's native subtle does not
// expose. We register it both as @peculiar/x509's crypto provider (so cert generation +
// verification works for EC certs) and as `globalThis.crypto` (so jose's compactSign /
// compactVerify can produce and consume ES256K JWSes during tests). Production browsers fall
// back to the noble path inside the library — see jws.ts and cert-chain.ts.
const peculiarCrypto = new PeculiarCrypto();
cryptoProvider.set(peculiarCrypto as unknown as Crypto);
Object.defineProperty(globalThis, 'crypto', {
  value: peculiarCrypto,
  writable: true,
  configurable: true,
});
const subtle = peculiarCrypto.subtle as unknown as SubtleCrypto;

export type FixtureAlgo = 'rsa' | 'ec';

const RSA_SIG_ALGORITHM = {
  name: 'RSASSA-PKCS1-v1_5',
  hash: 'SHA-256',
  publicExponent: new Uint8Array([1, 0, 1]),
  modulusLength: 2048,
} satisfies RsaHashedKeyGenParams;

const EC_SIG_ALGORITHM = {
  name: 'ECDSA',
  namedCurve: 'K-256',
  hash: 'SHA-256',
} as EcKeyGenParams & { hash: string };

export interface IssuedCert {
  cert: X509Certificate;
  pem: string;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
}

export interface Pki {
  root: IssuedCert;
  intermediate: IssuedCert;
  leaf: IssuedCert;
  hostname: string;
  algo: FixtureAlgo;
}

export interface FixtureBundle {
  bundle: AttestationBundle;
  pki: Pki;
  observedTlsFingerprint: string;
}

let serialCounter = 1;
function nextSerial(): string {
  return (serialCounter++).toString(16).padStart(2, '0');
}

function genParamsFor(algo: FixtureAlgo): RsaHashedKeyGenParams | EcKeyGenParams {
  return algo === 'rsa' ? RSA_SIG_ALGORITHM : EC_SIG_ALGORITHM;
}

function signingAlgorithmFor(algo: FixtureAlgo): RsaHashedKeyGenParams | (EcKeyGenParams & { hash: string }) {
  return algo === 'rsa' ? RSA_SIG_ALGORITHM : EC_SIG_ALGORITHM;
}

function jwsAlgFor(algo: FixtureAlgo): 'RS256' | 'ES256K' {
  return algo === 'rsa' ? 'RS256' : 'ES256K';
}

async function generateKeyPair(algo: FixtureAlgo): Promise<{ privateKey: CryptoKey; publicKey: CryptoKey }> {
  const keys = (await subtle.generateKey(genParamsFor(algo), true, ['sign', 'verify'])) as CryptoKeyPair;
  return { privateKey: keys.privateKey, publicKey: keys.publicKey };
}

const DAY_MS = 24 * 60 * 60_000;

export interface CaCertOverrides {
  basicConstraints?: BasicConstraintsExtension | null;
  keyUsage?: KeyUsagesExtension | null;
  /**
   * `notBefore` of the issued certificate. Defaults to a minute ago. Backdating it is
   * how a test reproduces a cloud that was bootstrapped months before the bundle under
   * verification was produced.
   */
  notBefore?: Date;
  /** Days from `notBefore` to `notAfter`. Defaults to 365 for a root, 90 for a subroot. */
  lifetimeDays?: number;
}

function validityWindow(overrides: CaCertOverrides, defaultLifetimeDays: number) {
  const notBefore = overrides.notBefore ?? new Date(Date.now() - 60_000);
  const lifetimeDays = overrides.lifetimeDays ?? defaultLifetimeDays;
  return { notBefore, notAfter: new Date(notBefore.getTime() + lifetimeDays * DAY_MS) };
}

async function buildRoot(name: string, algo: FixtureAlgo, overrides: CaCertOverrides = {}): Promise<IssuedCert> {
  const { privateKey, publicKey } = await generateKeyPair(algo);
  const extensions = [];
  const bc =
    'basicConstraints' in overrides ? overrides.basicConstraints : new BasicConstraintsExtension(true, undefined, true);
  if (bc) extensions.push(bc);
  const ku =
    'keyUsage' in overrides
      ? overrides.keyUsage
      : new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true);
  if (ku) extensions.push(ku);
  const { notBefore, notAfter } = validityWindow(overrides, 365);
  const cert = await X509CertificateGenerator.createSelfSigned({
    serialNumber: nextSerial(),
    name: `CN=${name}`,
    notBefore,
    notAfter,
    signingAlgorithm: signingAlgorithmFor(algo),
    keys: { privateKey, publicKey },
    extensions,
  });
  return { cert, pem: cert.toString('pem'), privateKey, publicKey };
}

interface BuildIntermediateArgs {
  name: string;
  parent: IssuedCert;
  algo: FixtureAlgo;
  overrides?: CaCertOverrides;
}

async function buildIntermediate(args: BuildIntermediateArgs): Promise<IssuedCert> {
  const { name, parent, algo, overrides = {} } = args;
  const { privateKey, publicKey } = await generateKeyPair(algo);
  const extensions = [];
  const bc =
    'basicConstraints' in overrides ? overrides.basicConstraints : new BasicConstraintsExtension(true, 0, true);
  if (bc) extensions.push(bc);
  const ku =
    'keyUsage' in overrides
      ? overrides.keyUsage
      : new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true);
  if (ku) extensions.push(ku);
  const { notBefore, notAfter } = validityWindow(overrides, 90);
  const cert = await X509CertificateGenerator.create({
    serialNumber: nextSerial(),
    subject: `CN=${name}`,
    issuer: parent.cert.subject,
    notBefore,
    notAfter,
    signingAlgorithm: signingAlgorithmFor(algo),
    publicKey,
    signingKey: parent.privateKey,
    extensions,
  });
  return { cert, pem: cert.toString('pem'), privateKey, publicKey };
}

/**
 * The challenge extensions the PKI authority stamps into every leaf it issues.
 * `subtype` is only ever present on a `certificate` challenge, where it names
 * the challenge the presented certificate was itself issued against.
 */
export interface SignerChallengeFixture {
  type: string;
  subtype?: string;
  /** Add the raw-quote extension a hardware-issued `basic` leaf carries. */
  teeEvidence?: boolean;
}

function challengeExtensions(challenge: SignerChallengeFixture | undefined): Extension[] {
  if (!challenge) return [];
  const extensions = [new Extension(CHALLENGE_TYPE_OID, false, Buffer.from(challenge.type, 'ascii'))];
  if (challenge.subtype) {
    extensions.push(new Extension(CHALLENGE_SUBTYPE_OID, false, Buffer.from(challenge.subtype, 'ascii')));
  }
  if (challenge.teeEvidence) {
    extensions.push(new Extension(TEE_EVIDENCE_OID, false, Buffer.from('quote-bytes', 'ascii')));
  }
  return extensions;
}

async function buildLeaf(options: {
  hostname: string;
  parent: IssuedCert;
  algo: FixtureAlgo;
  challenge?: SignerChallengeFixture;
}): Promise<IssuedCert> {
  const { hostname, parent, algo, challenge } = options;
  const { privateKey, publicKey } = await generateKeyPair(algo);
  const cert = await X509CertificateGenerator.create({
    serialNumber: nextSerial(),
    subject: `CN=${hostname}`,
    issuer: parent.cert.subject,
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    signingAlgorithm: signingAlgorithmFor(algo),
    publicKey,
    signingKey: parent.privateKey,
    extensions: [
      new BasicConstraintsExtension(false),
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature | KeyUsageFlags.keyEncipherment, true),
      new ExtendedKeyUsageExtension(['1.3.6.1.5.5.7.3.1', '1.3.6.1.5.5.7.3.2']),
      new SubjectAlternativeNameExtension([{ type: 'dns', value: hostname }]),
      ...challengeExtensions(challenge),
    ],
  });
  return { cert, pem: cert.toString('pem'), privateKey, publicKey };
}

export async function buildPki(
  hostname: string,
  optsOrRootName:
    | {
        algo?: FixtureAlgo;
        rootName?: string;
        intermediateName?: string;
        rootOverrides?: CaCertOverrides;
        intermediateOverrides?: CaCertOverrides;
        signerChallenge?: SignerChallengeFixture;
      }
    | string = {},
  intermediateNameLegacy?: string,
): Promise<Pki> {
  const opts =
    typeof optsOrRootName === 'string'
      ? { rootName: optsOrRootName, intermediateName: intermediateNameLegacy }
      : optsOrRootName;
  const algo = opts.algo ?? 'rsa';
  const rootName = opts.rootName ?? `swarm-cloud-test-root-${algo}`;
  const intermediateName = opts.intermediateName ?? `swarm-cloud-test-intermediate-${algo}`;
  const root = await buildRoot(rootName, algo, opts.rootOverrides);
  const intermediate = await buildIntermediate({
    name: intermediateName,
    parent: root,
    algo,
    overrides: opts.intermediateOverrides,
  });
  const leaf = await buildLeaf({ hostname, parent: intermediate, algo, challenge: opts.signerChallenge });
  return { root, intermediate, leaf, hostname, algo };
}

function buildPayload(kind: EvidenceKind, hostname: string, certFingerprint: string): EvidencePayload {
  const base = {
    version: '1' as const,
    hostname,
    issuedAt: new Date().toISOString(),
    certFingerprint,
  };
  switch (kind) {
    case 'DeploymentEvidence': {
      const payload: DeploymentEvidencePayload = {
        ...base,
        kind: 'DeploymentEvidence',
        evidenceDigest: 'sha256/' + 'a'.repeat(43),
      };
      return payload;
    }
    case 'ControlPlaneEvidence': {
      const payload: ControlPlaneEvidencePayload = {
        ...base,
        kind: 'ControlPlaneEvidence',
        topologyDigest: 'sha256/' + 'b'.repeat(43),
      };
      return payload;
    }
    case 'KubernetesControlPlaneEvidence': {
      const payload: KubernetesControlPlaneEvidencePayload = {
        ...base,
        kind: 'KubernetesControlPlaneEvidence',
        rke2Version: 'v1.30.4+rke2r1',
        installHash: 'sha256/' + 'c'.repeat(43),
        kubeSystemDigest: 'sha256/' + 'd'.repeat(43),
      };
      return payload;
    }
  }
}

export interface BuildBundleOptions {
  kind?: EvidenceKind;
  hostname?: string;
  pki?: Pki;
  algo?: FixtureAlgo;
  payloadOverride?: (payload: EvidencePayload) => EvidencePayload;
  signWith?: CryptoKey;
  signAlg?: 'RS256' | 'ES256K';
  jwsOverride?: string;
  rootCaTeeQuote?: AttestationBundle['rootCaTeeQuote'];
  certChainOverride?: string[];
  /** When true, attach `bundle.tlsLeaf` to the same single-leaf bundle. */
  includeTlsLeaf?: boolean;
}

export async function buildBundle(options: BuildBundleOptions = {}): Promise<FixtureBundle> {
  const hostname = options.hostname ?? 'app.example.test';
  const kind = options.kind ?? 'DeploymentEvidence';
  const algo = options.algo ?? options.pki?.algo ?? 'rsa';
  const pki = options.pki ?? (await buildPki(hostname, { algo }));

  const observedTlsFingerprint = await sha256Fingerprint(new Uint8Array(pki.leaf.cert.rawData));
  let payload = buildPayload(kind, hostname, observedTlsFingerprint);
  if (options.payloadOverride) payload = options.payloadOverride(payload);

  const signAlg = options.signAlg ?? jwsAlgFor(pki.algo);
  const jws =
    options.jwsOverride ??
    (await signCompactJws(JSON.stringify(payload), signAlg, options.signWith ?? pki.leaf.privateKey));

  const certChain = options.certChainOverride ?? [pki.leaf.pem, pki.intermediate.pem, pki.root.pem];

  const bundle: AttestationBundle = {
    version: '1',
    kind,
    hostname,
    issuedAt: payload.issuedAt,
    certFingerprint: payload.certFingerprint,
    jws,
    certChain,
    rootCaTeeQuote: options.rootCaTeeQuote,
    tlsLeaf: options.includeTlsLeaf ? pki.leaf.pem : undefined,
  };

  return { bundle, pki, observedTlsFingerprint };
}

export interface SplitLeafBundle {
  bundle: AttestationBundle;
  /** PKI whose leaf signs the JWS (in `certChain`). */
  evidencePki: Pki;
  /** Independent leaf cert published as `bundle.tlsLeaf` and fingerprinted into `payload.certFingerprint`. */
  tlsLeaf: IssuedCert;
  /** Fingerprint of `tlsLeaf.cert` — equal to `bundle.certFingerprint`. */
  tlsLeafFingerprint: string;
}

export interface BuildBundleSplitLeavesOptions {
  kind?: EvidenceKind;
  hostname?: string;
  algo?: FixtureAlgo;
  /**
   * Override the PEM published as `bundle.tlsLeaf` after fingerprinting (lets a
   * test simulate producer-side tampering: payload says one cert, bundle.tlsLeaf
   * is a different one). Default: the real tlsLeaf PEM.
   */
  tlsLeafPemOverride?: string | undefined;
  /** Override the certFingerprint embedded in the signed payload. */
  payloadCertFingerprintOverride?: string;
}

/**
 * Mirrors production: the JWS-signing leaf (in `certChain`) and the
 * TLS-terminating leaf (in `bundle.tlsLeaf`) are two unrelated certificates.
 * `payload.certFingerprint` is computed from the TLS leaf, exactly as the
 * producer workers do (auto-ssl leaf → certFingerprint; pki sub-root leaf →
 * JWS signature).
 */
export async function buildBundleSplitLeaves(options: BuildBundleSplitLeavesOptions = {}): Promise<SplitLeafBundle> {
  const hostname = options.hostname ?? 'app.example.test';
  const kind = options.kind ?? 'DeploymentEvidence';
  const algo = options.algo ?? 'rsa';

  const evidencePki = await buildPki(hostname, { algo });
  // Independent PKI for the TLS-terminating leaf — auto-ssl leaves are issued
  // under public CAs (e.g. Let's Encrypt), unrelated to the platform's evidence
  // sub-root.
  const tlsPki = await buildPki(hostname, { algo, rootName: `tls-root-${algo}-${nextSerial()}` });
  const tlsLeaf = tlsPki.leaf;

  const tlsLeafFingerprint = await sha256Fingerprint(new Uint8Array(tlsLeaf.cert.rawData));
  const certFingerprintForPayload = options.payloadCertFingerprintOverride ?? tlsLeafFingerprint;

  const payload = buildPayload(kind, hostname, certFingerprintForPayload);
  const signAlg = jwsAlgFor(evidencePki.algo);
  const jws = await signCompactJws(JSON.stringify(payload), signAlg, evidencePki.leaf.privateKey);

  const bundle: AttestationBundle = {
    version: '1',
    kind,
    hostname,
    issuedAt: payload.issuedAt,
    certFingerprint: payload.certFingerprint,
    jws,
    certChain: [evidencePki.leaf.pem, evidencePki.intermediate.pem, evidencePki.root.pem],
    tlsLeaf: options.tlsLeafPemOverride !== undefined ? options.tlsLeafPemOverride : tlsLeaf.pem,
  };

  return { bundle, evidencePki, tlsLeaf, tlsLeafFingerprint };
}

// Test-time JWS signer. RSA goes through jose. ES256K is signed manually with noble because
// jose v6 expects the (Node-native) `secp256k1` namedCurve, while @peculiar/webcrypto reports
// `K-256`; the discrepancy makes jose reject otherwise valid keys. The library's verifier
// handles this exact mismatch via its noble fallback path — see jws.ts.
export async function signCompactJws(payload: string, alg: 'RS256' | 'ES256K', privateKey: CryptoKey): Promise<string> {
  if (alg === 'RS256') {
    return await new CompactSign(new TextEncoder().encode(payload)).setProtectedHeader({ alg }).sign(privateKey);
  }
  const jwk = (await subtle.exportKey('jwk', privateKey)) as JsonWebKey;
  if (typeof jwk.d !== 'string') {
    throw new Error('private key JWK is missing the "d" component required for ES256K signing');
  }
  const d = base64UrlDecodeBytes(jwk.d);
  const headerB64 = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg })));
  const payloadB64 = base64UrlEncode(new TextEncoder().encode(payload));
  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const sigBytes = secp256k1.sign(nobleSha256(signingInput), d).toCompactRawBytes();
  return `${headerB64}.${payloadB64}.${base64UrlEncode(sigBytes)}`;
}

function base64UrlDecodeBytes(s: string): Uint8Array {
  const padded = s
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(s.length + ((4 - (s.length % 4)) % 4), '=');
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function makeFetcher(bundle: AttestationBundle, status = 200): typeof fetch {
  const fetcher: typeof fetch = async (input, _init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.endsWith('/.well-known/swarm-evidence')) {
      throw new Error(`unexpected fetch URL: ${url}`);
    }
    const body = JSON.stringify(bundle);
    return new Response(status === 200 ? body : null, {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return fetcher;
}

export function makeFailingFetcher(status: number): typeof fetch {
  const fetcher: typeof fetch = async () =>
    new Response(`status ${status}`, { status, headers: { 'content-type': 'text/plain' } });
  return fetcher;
}

/**
 * A second leaf under the same root and intermediate — the real topology of
 * the composite Evidence, where the leader's statement signer and the node's
 * own key are different certificates issued by one swarm's PKI.
 */
export async function buildSiblingLeaf(pki: Pki, hostname: string): Promise<Pki> {
  const leaf = await buildLeaf({ hostname, parent: pki.intermediate, algo: pki.algo });
  return { ...pki, leaf, hostname };
}

export function buildWorkloadStatement(overrides: Partial<WorkloadStatement> = {}): WorkloadStatement {
  return {
    version: 1,
    issued_at: '2026-11-12T09:00:00.000Z',
    pod: {
      uid: 'f2c8c4ae-0000-4000-8000-000000000001',
      name: 'api-7d9f',
      namespace: 'user-abc',
      service_account_name: 'workload',
      node_name: 'd41d8cd98f00b204e9800998ecf8427e',
      created_at: '2026-11-12T08:00:00.000Z',
    },
    cluster_space: {
      id: 'cs-1',
      cluster_id: 'cluster-1',
      namespace: 'user-abc',
      locked: true,
      locked_at: '2026-11-12T08:05:00.000Z',
    },
    containers: [{ name: 'api', image: 'ghcr.io/sp/api:v1', image_digest: `sha256:${'a'.repeat(64)}` }],
    init_containers: [],
    pod_security: { enforce: 'restricted', enforce_version: 'latest', audit: 'restricted', warn: 'restricted' },
    network_type: 'trusted',
    sp_vm_build_id: 'build-448-release',
    ...overrides,
  };
}

/**
 * Hash of a statement in the TACRA wire encoding.
 *
 * Uses a minimal key-sorted serialisation rather than the real JCS: these
 * fixtures only need the statement payload and the envelope that refers to it
 * to agree with each other, which is exactly what the verifier compares.
 * Agreement with the producer's RFC 8785 output is pinned where it matters, in
 * `@swarm-cloud/deployment-evidence-canonical`'s own tests.
 */
export function statementHashOf(statement: WorkloadStatement): string {
  return base64UrlEncode(nobleSha256(new TextEncoder().encode(JSON.stringify(sortKeysDeep(statement)))));
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries.map(([k, v]) => [k, sortKeysDeep(v)]));
}

export interface BuildStatementOptions {
  pki?: Pki;
  algo?: FixtureAlgo;
  statement?: WorkloadStatement;
  statementHash?: string;
  /** Rewrite the signed object after assembly, to model a tampered transport. */
  signedOverride?: (signed: SignedStatementEnvelope) => SignedStatementEnvelope;
  certChainOverride?: string[];
  signWith?: CryptoKey;
}

export interface StatementFixture {
  signedStatement: SignedStatementEnvelope;
  pki: Pki;
  payload: WorkloadAttestationStatementPayload;
  statement: WorkloadStatement;
}

/**
 * A signed `WorkloadAttestationStatement` over a real PKI chain, so the
 * verifier is exercised against genuine signatures rather than stubs.
 */
export async function buildSignedStatement(options: BuildStatementOptions = {}): Promise<StatementFixture> {
  const algo = options.algo ?? options.pki?.algo ?? 'rsa';
  const pki = options.pki ?? (await buildPki('evidence-signer.swarm.local', { algo }));
  const statement = options.statement ?? buildWorkloadStatement();
  const statementHash = options.statementHash ?? statementHashOf(statement);

  const payload: WorkloadAttestationStatementPayload = {
    version: '1',
    kind: 'WorkloadAttestationStatement',
    statement_hash: statementHash,
    statement,
  };
  const jws = await signCompactJws(
    JSON.stringify(payload),
    algo === 'rsa' ? 'RS256' : 'ES256K',
    options.signWith ?? pki.leaf.privateKey,
  );

  let signedStatement: SignedStatementEnvelope = {
    version: '1',
    kind: 'WorkloadAttestationStatement',
    statement_hash: statementHash,
    cert_chain: options.certChainOverride ?? [pki.leaf.pem, pki.intermediate.pem, pki.root.pem],
    jws,
  };
  if (options.signedOverride) signedStatement = options.signedOverride(signedStatement);
  return { signedStatement, pki, payload, statement };
}

export interface BuildNodeEnvelopeOptions {
  pki?: Pki;
  algo?: FixtureAlgo;
  statementHash: string;
  podUid?: string;
  subject?: Uint8Array;
  freshness?: Uint8Array;
  target?: Uint8Array;
  gpuAttestationTokenSha256?: string;
  issuedAt?: string;
  envelopeOverride?: (envelope: NodeRequestEnvelope) => NodeRequestEnvelope;
  signedOverride?: (signed: SignedNodeRequestEnvelope) => SignedNodeRequestEnvelope;
  certChainOverride?: string[];
  signWith?: CryptoKey;
}

export interface NodeEnvelopeFixture {
  signedEnvelope: SignedNodeRequestEnvelope;
  pki: Pki;
  envelope: NodeRequestEnvelope;
  /** The request values a Verifier would hold, base64url. */
  request: { subject: string; freshness: string; target: string };
}

export const DEFAULT_SUBJECT = new TextEncoder().encode('DER-CEKpub-SPKI');
export const DEFAULT_FRESHNESS = new Uint8Array(32).fill(3);
export const DEFAULT_TARGET = new TextEncoder().encode('https://payments.example.com/api');

/**
 * A signed `NodeRequestEnvelope` over a real PKI chain. `node_cert_fingerprint`
 * is the SHA-256 of the signing leaf's DER, as the verifier requires.
 */
export async function buildSignedNodeEnvelope(options: BuildNodeEnvelopeOptions): Promise<NodeEnvelopeFixture> {
  const algo = options.algo ?? options.pki?.algo ?? 'rsa';
  const pki = options.pki ?? (await buildPki('node.swarm.local', { algo }));
  const subject = options.subject ?? DEFAULT_SUBJECT;
  const freshness = options.freshness ?? DEFAULT_FRESHNESS;
  const target = options.target ?? DEFAULT_TARGET;

  let envelope: NodeRequestEnvelope = {
    version: 1,
    issued_at: options.issuedAt ?? new Date().toISOString(),
    statement_hash: options.statementHash,
    subject_hash: base64UrlEncode(nobleSha256(subject)),
    freshness: base64UrlEncode(freshness),
    target: base64UrlEncode(target),
    pod_uid: options.podUid ?? 'f2c8c4ae-0000-4000-8000-000000000001',
    node_cert_fingerprint: base64UrlEncode(nobleSha256(new Uint8Array(pki.leaf.cert.rawData))),
    ...(options.gpuAttestationTokenSha256 ? { gpu_attestation_token_sha256: options.gpuAttestationTokenSha256 } : {}),
  };
  if (options.envelopeOverride) envelope = options.envelopeOverride(envelope);

  const envelopeHash = base64UrlEncode(nobleSha256(new TextEncoder().encode(JSON.stringify(sortKeysDeep(envelope)))));

  const payload: NodeRequestEnvelopePayload = {
    version: '1',
    kind: 'NodeRequestEnvelope',
    envelope_hash: envelopeHash,
    envelope,
  };
  const jws = await signCompactJws(
    JSON.stringify(payload),
    algo === 'rsa' ? 'RS256' : 'ES256K',
    options.signWith ?? pki.leaf.privateKey,
  );

  let signedEnvelope: SignedNodeRequestEnvelope = {
    version: '1',
    kind: 'NodeRequestEnvelope',
    envelope_hash: envelopeHash,
    cert_chain: options.certChainOverride ?? [pki.leaf.pem, pki.intermediate.pem, pki.root.pem],
    jws,
  };
  if (options.signedOverride) signedEnvelope = options.signedOverride(signedEnvelope);

  return {
    signedEnvelope,
    pki,
    envelope,
    request: {
      subject: base64UrlEncode(subject),
      freshness: base64UrlEncode(freshness),
      target: base64UrlEncode(target),
    },
  };
}
