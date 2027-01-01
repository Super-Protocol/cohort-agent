/**
 * Deployment Evidence bundles and the cloud PKI that signs them, for tests.
 *
 * Until `@super-protocol/swarm-attestation` was on npm this file lived in the vendored copy of
 * the verifier, as upstream's own `src/__tests__/fixtures.ts` (swarm-cloud `6144abe9`). The
 * published package ships `dist/`, `src/` and nothing else — its tests, and with them the
 * fixtures, are excluded from the tarball — so the builders `FakePeer` needs are this
 * repository's test support from now on (SUP-1271, ADR-002).
 *
 * What that costs is the property the vendored copy had: a change in what the platform's producer
 * puts into a bundle no longer breaks these tests by itself. What still catches such a change is
 * `live-cloud.spec.ts`, which verifies a real bundle served by a real cloud with the published
 * verifier; these builders only have to keep producing something that verifier accepts.
 *
 * Trimmed to what a fake peer needs: an RSA cloud PKI (root, intermediate, leaf) with the signer
 * challenge extensions of a hardware-bound or token signer, and a `DeploymentEvidence` bundle
 * signed by its leaf. Upstream's EC/ES256K path, the other two evidence kinds, the split-leaf
 * builder, the statement and node-envelope builders and the fetch doubles are gone with it: the
 * verifier's own coverage of those is upstream's, and dead test support reads like a claim this
 * repository tests something it does not.
 */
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
import {
  type AttestationBundle,
  CHALLENGE_SUBTYPE_OID,
  CHALLENGE_TYPE_OID,
  type DeploymentEvidencePayload,
  sha256Fingerprint,
  TEE_EVIDENCE_OID,
} from '@super-protocol/swarm-attestation';
import { CompactSign } from 'jose';
import type { Crypto, CryptoKey, CryptoKeyPair, RsaHashedKeyGenParams, SubtleCrypto } from '../webcrypto.js';

// @peculiar/webcrypto is registered both as @peculiar/x509's crypto provider (so certificate
// generation and verification work) and as `globalThis.crypto` (so jose's CompactSign signs with
// the keys it produced: a key object from one Web Crypto implementation is not accepted by
// another). Production code never does this — only the fixtures do, and only in a test process.
const peculiarCrypto = new PeculiarCrypto();
cryptoProvider.set(peculiarCrypto as unknown as Crypto);
Object.defineProperty(globalThis, 'crypto', {
  value: peculiarCrypto,
  writable: true,
  configurable: true,
});
const subtle = peculiarCrypto.subtle as unknown as SubtleCrypto;

const SIG_ALGORITHM = {
  name: 'RSASSA-PKCS1-v1_5',
  hash: 'SHA-256',
  publicExponent: new Uint8Array([1, 0, 1]),
  modulusLength: 2048,
} satisfies RsaHashedKeyGenParams;

const DAY_MS = 24 * 60 * 60_000;

export interface IssuedCert {
  cert: X509Certificate;
  pem: string;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
}

/** A cloud's certificate chain: the root an organization pack pins, down to the signing leaf. */
export interface Pki {
  root: IssuedCert;
  intermediate: IssuedCert;
  leaf: IssuedCert;
  hostname: string;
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

export interface BuildPkiOptions {
  rootName?: string;
  intermediateName?: string;
  signerChallenge?: SignerChallengeFixture | undefined;
  /**
   * Bytes of filler to put in the root's TEE evidence extension, so the root has
   * the size a pinned one has.
   *
   * A real cloud root carries the quote inside the certificate, and that is where
   * nearly all of its size is: on the recording stand's `tdx-azure` clouds the
   * extension holds the quote, the Azure HCL report, Intel's PCK chain and the
   * Azure vTPM CA chain, 14,680 of the root's 15,833 DER bytes. The default root
   * here carries none of it and is a twentieth of that, which is how a bound no
   * real document could meet survived a test suite (SUP-1442). Nothing reads
   * these bytes — the fixtures do not pretend to make a quote — they only give a
   * test a root that is the length a pinned root is.
   */
  rootTeeEvidenceBytes?: number;
}

export interface BuildBundleOptions {
  hostname?: string;
  pki?: Pki;
  payloadOverride?: (payload: DeploymentEvidencePayload) => DeploymentEvidencePayload;
}

export interface FixtureBundle {
  bundle: AttestationBundle;
  pki: Pki;
  /** Fingerprint of the chain's leaf, as a caller observes it on a TLS connection. */
  observedTlsFingerprint: string;
}

let serialCounter = 1;
function nextSerial(): string {
  return (serialCounter++).toString(16).padStart(2, '0');
}

async function generateKeyPair(): Promise<{ privateKey: CryptoKey; publicKey: CryptoKey }> {
  const keys = (await subtle.generateKey(SIG_ALGORITHM, true, ['sign', 'verify'])) as CryptoKeyPair;
  return { privateKey: keys.privateKey, publicKey: keys.publicKey };
}

async function buildRoot(name: string, teeEvidenceBytes?: number): Promise<IssuedCert> {
  const { privateKey, publicKey } = await generateKeyPair();
  const notBefore = new Date(Date.now() - 60_000);
  const cert = await X509CertificateGenerator.createSelfSigned({
    serialNumber: nextSerial(),
    name: `CN=${name}`,
    notBefore,
    notAfter: new Date(notBefore.getTime() + 365 * DAY_MS),
    signingAlgorithm: SIG_ALGORITHM,
    keys: { privateKey, publicKey },
    extensions: [
      new BasicConstraintsExtension(true, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
      ...(teeEvidenceBytes === undefined
        ? []
        : [new Extension(TEE_EVIDENCE_OID, false, Buffer.alloc(teeEvidenceBytes, 0x51))]),
    ],
  });
  return { cert, pem: cert.toString('pem'), privateKey, publicKey };
}

async function buildIntermediate(name: string, parent: IssuedCert): Promise<IssuedCert> {
  const { privateKey, publicKey } = await generateKeyPair();
  const notBefore = new Date(Date.now() - 60_000);
  const cert = await X509CertificateGenerator.create({
    serialNumber: nextSerial(),
    subject: `CN=${name}`,
    issuer: parent.cert.subject,
    notBefore,
    notAfter: new Date(notBefore.getTime() + 90 * DAY_MS),
    signingAlgorithm: SIG_ALGORITHM,
    publicKey,
    signingKey: parent.privateKey,
    extensions: [
      new BasicConstraintsExtension(true, 0, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
    ],
  });
  return { cert, pem: cert.toString('pem'), privateKey, publicKey };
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
  challenge?: SignerChallengeFixture | undefined;
}): Promise<IssuedCert> {
  const { hostname, parent, challenge } = options;
  const { privateKey, publicKey } = await generateKeyPair();
  const cert = await X509CertificateGenerator.create({
    serialNumber: nextSerial(),
    subject: `CN=${hostname}`,
    issuer: parent.cert.subject,
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 30 * DAY_MS),
    signingAlgorithm: SIG_ALGORITHM,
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

/** A three-certificate chain for one hostname, as a Swarm cloud's PKI authority issues it. */
export async function buildPki(hostname: string, options: BuildPkiOptions = {}): Promise<Pki> {
  const root = await buildRoot(options.rootName ?? 'cohort-agent-test-root', options.rootTeeEvidenceBytes);
  const intermediate = await buildIntermediate(options.intermediateName ?? 'cohort-agent-test-intermediate', root);
  const leaf = await buildLeaf({ hostname, parent: intermediate, challenge: options.signerChallenge });
  return { root, intermediate, leaf, hostname };
}

/**
 * A `DeploymentEvidence` bundle signed by the chain's leaf, in the shape the platform's producer
 * publishes at `/.well-known/swarm-evidence`.
 */
export async function buildBundle(options: BuildBundleOptions = {}): Promise<FixtureBundle> {
  const hostname = options.hostname ?? 'app.example.test';
  const pki = options.pki ?? (await buildPki(hostname));

  const observedTlsFingerprint = await sha256Fingerprint(new Uint8Array(pki.leaf.cert.rawData));
  const base: DeploymentEvidencePayload = {
    version: '1',
    kind: 'DeploymentEvidence',
    hostname,
    issuedAt: new Date().toISOString(),
    certFingerprint: observedTlsFingerprint,
    evidenceDigest: `sha256/${'a'.repeat(43)}`,
  };
  const payload = options.payloadOverride ? options.payloadOverride(base) : base;

  const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'RS256' })
    .sign(pki.leaf.privateKey);

  const bundle: AttestationBundle = {
    version: '1',
    kind: 'DeploymentEvidence',
    hostname,
    issuedAt: payload.issuedAt,
    certFingerprint: payload.certFingerprint,
    jws,
    certChain: [pki.leaf.pem, pki.intermediate.pem, pki.root.pem],
    rootCaTeeQuote: undefined,
    tlsLeaf: undefined,
  };

  return { bundle, pki, observedTlsFingerprint };
}

/**
 * A second leaf under the same root and intermediate — the certificate rotation a pinned channel
 * must notice: same hostname, same chain, same CA, a different leaf.
 */
export async function buildSiblingLeaf(pki: Pki, hostname: string): Promise<Pki> {
  const leaf = await buildLeaf({ hostname, parent: pki.intermediate });
  return { ...pki, leaf, hostname };
}
