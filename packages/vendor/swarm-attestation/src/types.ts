export type EvidenceKind = 'DeploymentEvidence' | 'ControlPlaneEvidence' | 'KubernetesControlPlaneEvidence';

/**
 * Kinds that describe a workload instead of a served hostname. They are not
 * published at `/.well-known/swarm-evidence` — there is no TLS certificate to
 * bind them to — and are verified with `verifyStatement` rather than
 * `verifyHostname`.
 */
export type StatementKind = 'WorkloadAttestationStatement' | 'NodeRequestEnvelope';

export type AttestedKind = EvidenceKind | StatementKind;

export type RootCaTeeQuoteFormat = 'intel-tdx-quote-v5' | 'amd-sev-snp-report';

export interface RootCaTeeQuote {
  format: RootCaTeeQuoteFormat;
  data: string;
  collateral?: Record<string, unknown>;
}

export interface AttestationBundle {
  version: '1';
  kind: EvidenceKind;
  hostname: string;
  issuedAt: string;
  certFingerprint: string;
  jws: string;
  certChain: string[];
  rootCaTeeQuote?: RootCaTeeQuote;
  /**
   * Optional PEM of the live TLS leaf certificate served on this host. Producers
   * (ingress-sync / control-plane-evidence / k8s-control-plane-evidence) publish
   * the same auto-ssl leaf they fingerprint into `payload.certFingerprint` so
   * verifiers without channel access (chrome MV3) can still bind the JWS to a
   * concrete TLS cert — see `channelBinding: 'producer-asserted'` in
   * `VerifyOk`. Verifiers with channel access (desktop gatekeeper) ignore this
   * field and prefer the live observed leaf.
   */
  tlsLeaf?: string;
}

export interface DeploymentEvidencePayload {
  version: '1';
  kind: 'DeploymentEvidence';
  hostname: string;
  issuedAt: string;
  certFingerprint: string;
  evidenceDigest: string;
  evidence?: unknown;
}

export interface ControlPlaneEvidencePayload {
  version: '1';
  kind: 'ControlPlaneEvidence';
  hostname: string;
  issuedAt: string;
  certFingerprint: string;
  topologyDigest: string;
  topology?: unknown;
}

export interface KubernetesControlPlaneTopologyEntry {
  nodeId: string;
  role: 'server' | 'agent';
  wgIp: string | null;
  tee?: 'tdx' | 'sev-snp' | null;
  nodeCertFingerprint?: string | null;
}

export interface KubernetesControlPlaneEvidencePayload {
  version: '1';
  kind: 'KubernetesControlPlaneEvidence';
  hostname: string;
  issuedAt: string;
  certFingerprint: string;
  rke2Version: string;
  installHash: string;
  kubeSystemDigest: string;
  // Optional pass-through body — the unified verifier only enforces the base
  // shape, but consumers (chrome extension, gatekeeper) may render these.
  clusterId?: string;
  imageDigests?: Record<string, string[]>;
  topology?: KubernetesControlPlaneTopologyEntry[];
  kubeSystemSnapshot?: unknown;
  collectedAt?: string;
}

export type EvidencePayload =
  | DeploymentEvidencePayload
  | ControlPlaneEvidencePayload
  | KubernetesControlPlaneEvidencePayload;

export interface TrustedRoot {
  name: string;
  pem: string;
}

/**
 * Challenge types the swarm PKI authority will certify a key against, as
 * recorded in the issued certificate.
 */
export type SignerChallengeType =
  | 'tdx'
  | 'tdx-google'
  | 'tdx-azure'
  | 'sev-snp'
  | 'sev-snp-azure'
  | 'certificate'
  | 'token'
  | 'untrusted';

/**
 * How strongly a signer's key is tied to the machine that holds it.
 *
 * - `quote` — the authority saw a hardware quote whose `REPORT_DATA` is this
 *   key's `SHA-256(SPKI DER)`. The key cannot exist outside the measured guest.
 * - `attested-certificate` — the key hash was signed by a certificate that was
 *   itself issued against a hardware quote. One hop removed from silicon: it
 *   proves the holder of an attested identity vouched for this key.
 * - `secret` — the authority saw a bearer credential. Proves possession of a
 *   secret, not of hardware; on this swarm that secret is shared by every node.
 * - `unknown` — the leaf records no challenge, or records a `certificate`
 *   challenge whose own origin is not a hardware type.
 */
export type SignerBindingKind = 'quote' | 'attested-certificate' | 'secret' | 'unknown';

/**
 * What the signer's certificate says about the key that produced a signature.
 *
 * Read from the issued certificate's own extensions, so it reports what the
 * authority actually certified rather than what the producer claims. A policy
 * that requires `hardwareBound` is the check that separates a statement made
 * by measured hardware from one made by any holder of the swarm's PKI token.
 */
export interface SignerBinding {
  challengeType: SignerChallengeType | null;
  /** Origin of the presented certificate, for a `certificate` challenge only. */
  challengeSubtype: SignerChallengeType | null;
  kind: SignerBindingKind;
  /** True for `quote` and `attested-certificate`. */
  hardwareBound: boolean;
  /** The leaf carries the raw quote it was issued against. */
  teeEvidenceEmbedded?: true;
}

export type VerifyStage =
  | 'fetch'
  | 'cert-chain'
  | 'untrusted-root'
  | 'jws'
  | 'tls-fingerprint'
  | 'signer-binding'
  | 'statement'
  | 'request-binding';

/**
 * Parameters for `verifyHostname`.
 *
 * `observedTlsFingerprint` is optional. There are two channel-binding modes:
 *
 *   - **observed** — caller supplies `observedTlsFingerprint` from the live TLS
 *     channel (desktop gatekeeper via `tls.connect`, server-side checks).
 *     The verifier compares it against `payload.certFingerprint`. This is the
 *     strongest binding and is preferred whenever channel access is available.
 *
 *   - **producer-asserted** — caller omits `observedTlsFingerprint` and the
 *     bundle carries `tlsLeaf` (chrome MV3, where `chrome.webRequest`
 *     security info is unavailable). The verifier hashes `tlsLeaf` and
 *     compares against `payload.certFingerprint`. The trust boundary is
 *     "producer asserts this PEM is what it serves on TLS, and JWS-signs
 *     that assertion" — anyone holding the JWS signing key could lie, but
 *     that is the same trust boundary as the rest of the bundle.
 *
 * If neither is present, verification fails at stage `'tls-fingerprint'`.
 */
export interface VerifyParams {
  hostname: string;
  observedTlsFingerprint?: string;
  trustedRoots: TrustedRoot[];
  fetcher?: typeof fetch;
  now?: Date;
  cache?: VerifyCache;
  /**
   * Maximum acceptable age, in milliseconds, of `payload.issuedAt` relative to `now`.
   * When set, bundles older than the window are rejected with `stage: 'jws'`. Bundles
   * dated noticeably in the future (beyond a small clock-skew tolerance) are also
   * rejected. Leave undefined to skip the check entirely (default for backward compat).
   */
  maxBundleAge?: number;
  /**
   * Refuse a bundle whose signer key is not bound to measured hardware.
   *
   * Off by default, because a development stand signs with the swarm's PKI
   * token and every existing caller would start failing. An enterprise relying
   * party should turn it on: without it, `ok: true` says the statement came
   * from *a holder of this cloud's PKI credentials*, which includes any node
   * that can read `SwarmSecrets`. Inspect {@link VerifyOk.signerBinding} to see
   * what the signer actually is.
   */
  requireHardwareBoundSigner?: boolean;
}

export type ChannelBinding = 'observed' | 'producer-asserted';

export interface VerifyOk {
  ok: true;
  kind: EvidenceKind;
  payload: EvidencePayload;
  matchedRoot: { name: string; fingerprint: string };
  rootCertificatePem?: string;
  rootCaTeeQuote?: RootCaTeeQuote;
  /**
   * How the JWS-signed `payload.certFingerprint` was bound to a concrete TLS
   * leaf. `'observed'` means the caller supplied a live-channel fingerprint;
   * `'producer-asserted'` means the bundle carried `tlsLeaf` and the verifier
   * hashed it itself.
   */
  channelBinding: ChannelBinding;
  /** What the signer certificate proves about the key that signed the JWS. */
  signerBinding: SignerBinding;
}

export interface VerifyErr {
  ok: false;
  stage: VerifyStage;
  reason: string;
}

export type VerifyResult = VerifyOk | VerifyErr;

export interface VerifyCache {
  get(key: string): VerifyResult | undefined;
  set(key: string, value: VerifyResult): void;
}

/** PKI network class, carried from the root CA's `networkType` OID extension. */
export type PkiNetworkType = 'trusted' | 'untrusted';

export interface WorkloadStatementContainer {
  name: string;
  image: string;
  image_digest: string | null;
}

export interface WorkloadStatementPodSecurity {
  enforce: string | null;
  enforce_version: string | null;
  audit: string | null;
  warn: string | null;
}

/**
 * The facts a relying party decides on. Mirrors
 * `CanonicalWorkloadStatement` in
 * `@swarm-cloud/deployment-evidence-canonical`; kept as its own declaration
 * here for the same reason the evidence payloads are — this library is
 * consumed by the chrome extension and the gatekeeper and must not pull in the
 * Node-only producer libraries.
 *
 * snake_case because this object crosses language boundaries: the Vault auth
 * method (SUP-638) and the Veraison scheme (SUP-639) read the same bytes.
 */
export interface WorkloadStatement {
  version: 1;
  issued_at: string;
  pod: {
    uid: string;
    name: string;
    namespace: string;
    service_account_name: string | null;
    node_name: string | null;
    created_at: string | null;
  };
  cluster_space: {
    id: string | null;
    cluster_id: string | null;
    namespace: string;
    locked: boolean;
    locked_at: string | null;
  };
  containers: WorkloadStatementContainer[];
  init_containers: WorkloadStatementContainer[];
  pod_security: WorkloadStatementPodSecurity;
  network_type: PkiNetworkType | null;
  sp_vm_build_id: string | null;
}

export interface WorkloadAttestationStatementPayload {
  version: '1';
  kind: 'WorkloadAttestationStatement';
  statement_hash: string;
  statement: WorkloadStatement;
}

/**
 * The node's binding of one credential request to the quote it produced and to
 * the leader's statement about the calling pod.
 */
export interface NodeRequestEnvelope {
  version: 1;
  issued_at: string;
  statement_hash: string;
  subject_hash: string;
  /** Freshness octets, verbatim from the binding digest preimage, base64url. */
  freshness: string;
  /** Prepared Target octets, verbatim, base64url. */
  target: string;
  pod_uid: string;
  node_cert_fingerprint: string;
  gpu_attestation_token_sha256?: string;
}

export interface NodeRequestEnvelopePayload {
  version: '1';
  kind: 'NodeRequestEnvelope';
  envelope_hash: string;
  envelope: NodeRequestEnvelope;
}

/**
 * Wire format `verifyStatement` consumes: the JWS plus the certificate chain
 * of the signer that produced it.
 *
 * The chain is per statement, not per cloud. A leader failover installs a new
 * signing key with its own certificate, and statements the previous leader
 * signed stay verifiable because each one still carries the certificate that
 * signed it — both chain to the same PKI root.
 */
export interface SignedStatementEnvelope {
  version: '1';
  kind: 'WorkloadAttestationStatement';
  statement_hash: string;
  cert_chain: string[];
  jws: string;
  root_ca_tee_quote?: RootCaTeeQuote;
}

/** Wire format `verifyNodeRequestEnvelope` consumes. */
export interface SignedNodeRequestEnvelope {
  version: '1';
  kind: 'NodeRequestEnvelope';
  envelope_hash: string;
  cert_chain: string[];
  jws: string;
}

export interface VerifyStatementParams {
  /** The envelope as received; validated structurally before anything else. */
  envelope: unknown;
  trustedRoots: TrustedRoot[];
  now?: Date;
  /**
   * Maximum acceptable age, in milliseconds, of the statement's `issued_at`.
   * A statement describes a pod that can be replaced at any moment, so callers
   * minting a credential from one should always bound this.
   */
  maxStatementAge?: number;
  /** See {@link VerifyParams.requireHardwareBoundSigner}. */
  requireHardwareBoundSigner?: boolean;
}

export interface VerifyStatementOk {
  ok: true;
  kind: 'WorkloadAttestationStatement';
  payload: WorkloadAttestationStatementPayload;
  statement: WorkloadStatement;
  matchedRoot: { name: string; fingerprint: string };
  rootCertificatePem: string;
  /** `sha256/<base64url>` of the signer leaf's SPKI DER — its REPORT_DATA binding. */
  signerKeyId: string;
  /** What the signer certificate proves about the key that signed the statement. */
  signerBinding: SignerBinding;
  rootCaTeeQuote?: RootCaTeeQuote;
}

export type VerifyStatementResult = VerifyStatementOk | VerifyErr;

export interface VerifyNodeRequestEnvelopeParams {
  signedEnvelope: unknown;
  trustedRoots: TrustedRoot[];
  now?: Date;
  /** Maximum acceptable age of the envelope's `issued_at`. */
  maxEnvelopeAge?: number;
}

export interface VerifyNodeRequestEnvelopeOk {
  ok: true;
  kind: 'NodeRequestEnvelope';
  payload: NodeRequestEnvelopePayload;
  requestEnvelope: NodeRequestEnvelope;
  matchedRoot: { name: string; fingerprint: string };
  rootCertificatePem: string;
  /** `sha256/<base64url>` of the node leaf's SPKI DER. */
  signerKeyId: string;
}

export type VerifyNodeRequestEnvelopeResult = VerifyNodeRequestEnvelopeOk | VerifyErr;

/**
 * The request values the Verifier already holds, which the envelope must agree
 * with. Every field is unpadded base64url of the same octets that went into
 * the TACRA binding digest.
 *
 * Supplying them is what makes the check meaningful: an envelope compared only
 * against itself proves nothing about *this* request.
 */
export interface WorkloadRequestBinding {
  /** Raw subject octets — DER CSR (enroll) or CEKpub SPKI (retrieve). */
  subject: string;
  freshness: string;
  target: string;
}

export interface VerifyWorkloadEvidenceParams {
  signedStatement: unknown;
  signedEnvelope: unknown;
  /** Omit to skip the request-value comparison; see {@link WorkloadRequestBinding}. */
  request?: WorkloadRequestBinding;
  trustedRoots: TrustedRoot[];
  now?: Date;
  maxStatementAge?: number;
  maxEnvelopeAge?: number;
  /** See {@link VerifyParams.requireHardwareBoundSigner}; applies to the statement signer. */
  requireHardwareBoundSigner?: boolean;
}

export interface VerifyWorkloadEvidenceOk {
  ok: true;
  statement: WorkloadStatement;
  requestEnvelope: NodeRequestEnvelope;
  /**
   * The trusted roots each object chained to. They are often different and that
   * is correct: a swarm's PKI has a `basic` and a `lite` root, the evidence
   * signer is `basic`-class, and a node holds a certificate under each. Scoping
   * `trustedRoots` to one cloud is what prevents cross-cloud mixing.
   */
  statementRoot: { name: string; fingerprint: string };
  envelopeRoot: { name: string; fingerprint: string };
  /** Signer of the statement — the per-leader key (SUP-636). */
  statementSignerKeyId: string;
  /** What the statement signer's certificate proves about that key. */
  statementSignerBinding: SignerBinding;
  /** Signer of the envelope — the node's own PKI key. */
  nodeSignerKeyId: string;
  /** True when the caller supplied `request` and every value matched. */
  requestBindingChecked: boolean;
}

export type VerifyWorkloadEvidenceResult = VerifyWorkloadEvidenceOk | VerifyErr;
