import type { X509Certificate } from '@peculiar/x509';
import { CertChainError, validateChain } from './cert-chain.js';
import { fail } from './errors.js';
import { sha256Fingerprint } from './fingerprint.js';
import { JwsError, verifyNodeRequestEnvelopeJws, verifyStatementJws } from './jws.js';
import { readSignerBinding } from './signer-binding.js';
import { matchTrustedRoot } from './trusted-root.js';
import type {
  NodeRequestEnvelopePayload,
  SignedNodeRequestEnvelope,
  SignedStatementEnvelope,
  VerifyErr,
  VerifyNodeRequestEnvelopeParams,
  VerifyNodeRequestEnvelopeResult,
  VerifyStatementParams,
  VerifyStatementResult,
  WorkloadAttestationStatementPayload,
} from './types.js';

// Same tolerance `verifyHostname` applies: an object dated slightly in the
// future is benign producer/verifier clock skew, further ahead is not.
const ALLOWED_CLOCK_SKEW_MS = 60_000;

/**
 * Verify a `WorkloadAttestationStatement` — the leader's slow-changing
 * statement about one pod.
 *
 * Deliberately offline: unlike `verifyHostname` there is no fetch and no TLS
 * channel binding, because the subject is a pod rather than a served hostname.
 * Trust comes from the signer chain: the signing key was generated inside the
 * control-plane process, certified by the swarm's PKI authority over
 * `SHA-256(SPKI DER)`, and its certificate chains to a root the caller already
 * trusts.
 *
 * What the authority was shown before it certified that key is the separate
 * question `signerBinding` answers, and a caller that cares must look: on a
 * cloud provisioned today the challenge is the swarm-wide PKI token, so a
 * verified statement means "a holder of this cloud's PKI credentials said
 * this", not "measured hardware said this". Pass
 * `requireHardwareBoundSigner: true` to refuse the weaker form (SUP-660).
 *
 * This on its own does **not** establish that the statement describes the pod
 * that made the request in front of you — a statement is a public document and
 * can be replayed by anyone. For that, pair it with the node's
 * `NodeRequestEnvelope` through `verifyWorkloadEvidence`.
 */
export async function verifyStatement(params: VerifyStatementParams): Promise<VerifyStatementResult> {
  if (!Array.isArray(params.trustedRoots)) {
    return fail('untrusted-root', 'trustedRoots must be an array (may be empty)');
  }

  const shape = validateStatementShape(params.envelope);
  if (!shape.ok) return shape.err;
  const envelope = shape.envelope;

  const chain = await runChainStage(envelope.cert_chain, params.now);
  if (!chain.ok) return chain.err;

  const trust = await matchTrustedRoot(chain.value.rootFingerprint, params.trustedRoots);
  if (!trust.ok) return trust.err;

  let payload: WorkloadAttestationStatementPayload;
  try {
    payload = await verifyStatementJws(envelope.jws, chain.value.leaf);
  } catch (err) {
    return jwsFailure(err);
  }

  // The outer envelope is unsigned framing the transport may have rewritten;
  // the signed payload is authoritative. Disagreement means someone relabelled
  // the statement in transit, which is worth refusing rather than silently
  // preferring one side.
  if (payload.statement_hash !== envelope.statement_hash) {
    return fail('statement', 'envelope statement_hash does not match the signed payload');
  }

  const freshness = checkFreshness(payload.statement.issued_at, params.maxStatementAge, params.now);
  if (!freshness.ok) return freshness.err;

  const signerBinding = readSignerBinding(chain.value.leaf);
  if (params.requireHardwareBoundSigner && !signerBinding.hardwareBound) {
    return fail(
      'signer-binding',
      `signer key is not bound to measured hardware (challenge: ${signerBinding.challengeType ?? 'none recorded'})`,
    );
  }

  return {
    ok: true,
    kind: payload.kind,
    payload,
    statement: payload.statement,
    matchedRoot: trust.matchedRoot,
    rootCertificatePem: chain.value.root.toString('pem'),
    signerKeyId: await signerKeyIdOf(chain.value.leaf),
    signerBinding,
    rootCaTeeQuote: envelope.root_ca_tee_quote,
  };
}

/**
 * Verify a `NodeRequestEnvelope` — the node's binding of one credential
 * request to the quote it produced and to the statement about the calling pod.
 *
 * Signed with the node's own PKI-certified key, not the leader's: the node is
 * the party that authenticated the caller and generated the quote.
 */
export async function verifyNodeRequestEnvelope(
  params: VerifyNodeRequestEnvelopeParams,
): Promise<VerifyNodeRequestEnvelopeResult> {
  if (!Array.isArray(params.trustedRoots)) {
    return fail('untrusted-root', 'trustedRoots must be an array (may be empty)');
  }

  const shape = validateNodeEnvelopeShape(params.signedEnvelope);
  if (!shape.ok) return shape.err;
  const signed = shape.envelope;

  const chain = await runChainStage(signed.cert_chain, params.now);
  if (!chain.ok) return chain.err;

  const trust = await matchTrustedRoot(chain.value.rootFingerprint, params.trustedRoots);
  if (!trust.ok) return trust.err;

  let payload: NodeRequestEnvelopePayload;
  try {
    payload = await verifyNodeRequestEnvelopeJws(signed.jws, chain.value.leaf);
  } catch (err) {
    return jwsFailure(err);
  }

  if (payload.envelope_hash !== signed.envelope_hash) {
    return fail('statement', 'signed envelope_hash does not match the signed payload');
  }

  // The envelope names the certificate that signs it. Checking it against the
  // chain leaf stops a node from attributing its signature to a different
  // node's certificate, which is what a Verifier policy keyed on
  // `node_cert_fingerprint` would otherwise believe.
  const leafFingerprint = await base64UrlSha256OfCert(chain.value.leaf);
  if (payload.envelope.node_cert_fingerprint !== leafFingerprint) {
    return fail(
      'statement',
      `envelope node_cert_fingerprint ${payload.envelope.node_cert_fingerprint} is not the chain leaf ${leafFingerprint}`,
    );
  }

  const freshness = checkFreshness(payload.envelope.issued_at, params.maxEnvelopeAge, params.now);
  if (!freshness.ok) return freshness.err;

  return {
    ok: true,
    kind: payload.kind,
    payload,
    requestEnvelope: payload.envelope,
    matchedRoot: trust.matchedRoot,
    rootCertificatePem: chain.value.root.toString('pem'),
    signerKeyId: await signerKeyIdOf(chain.value.leaf),
  };
}

async function runChainStage(
  pems: string[],
  now: Date | undefined,
): Promise<{ ok: true; value: Awaited<ReturnType<typeof validateChain>> } | { ok: false; err: VerifyErr }> {
  try {
    return { ok: true, value: await validateChain(pems, { now }) };
  } catch (err) {
    const reason = err instanceof CertChainError ? err.message : `unexpected error: ${(err as Error).message}`;
    return { ok: false, err: fail('cert-chain', reason) };
  }
}

function jwsFailure(err: unknown): VerifyErr {
  const reason = err instanceof JwsError ? err.message : `unexpected error: ${(err as Error).message}`;
  return fail('jws', reason);
}

function validateStatementShape(
  raw: unknown,
): { ok: true; envelope: SignedStatementEnvelope } | { ok: false; err: VerifyErr } {
  const base = validateSignedShape(raw, 'WorkloadAttestationStatement', 'statement_hash');
  if (!base.ok) return base;
  const v = base.value;
  if (v.root_ca_tee_quote !== undefined && (typeof v.root_ca_tee_quote !== 'object' || v.root_ca_tee_quote === null)) {
    return { ok: false, err: fail('statement', 'envelope root_ca_tee_quote is malformed') };
  }
  return {
    ok: true,
    envelope: {
      version: '1',
      kind: 'WorkloadAttestationStatement',
      statement_hash: v.statement_hash as string,
      cert_chain: v.cert_chain as string[],
      jws: v.jws as string,
      root_ca_tee_quote: v.root_ca_tee_quote as SignedStatementEnvelope['root_ca_tee_quote'],
    },
  };
}

function validateNodeEnvelopeShape(
  raw: unknown,
): { ok: true; envelope: SignedNodeRequestEnvelope } | { ok: false; err: VerifyErr } {
  const base = validateSignedShape(raw, 'NodeRequestEnvelope', 'envelope_hash');
  if (!base.ok) return base;
  const v = base.value;
  return {
    ok: true,
    envelope: {
      version: '1',
      kind: 'NodeRequestEnvelope',
      envelope_hash: v.envelope_hash as string,
      cert_chain: v.cert_chain as string[],
      jws: v.jws as string,
    },
  };
}

function validateSignedShape(
  raw: unknown,
  kind: string,
  hashField: string,
): { ok: true; value: Record<string, unknown> } | { ok: false; err: VerifyErr } {
  if (raw === null || typeof raw !== 'object') {
    return { ok: false, err: fail('statement', 'signed object is not an object') };
  }
  const v = raw as Record<string, unknown>;
  if (v.version !== '1') {
    return { ok: false, err: fail('statement', `unsupported version: ${String(v.version)}`) };
  }
  if (v.kind !== kind) {
    return { ok: false, err: fail('statement', `unsupported kind: ${String(v.kind)}`) };
  }
  if (typeof v[hashField] !== 'string' || (v[hashField] as string).length === 0) {
    return { ok: false, err: fail('statement', `signed object is missing ${hashField}`) };
  }
  if (typeof v.jws !== 'string' || v.jws.length === 0) {
    return { ok: false, err: fail('statement', 'signed object is missing jws') };
  }
  if (
    !Array.isArray(v.cert_chain) ||
    v.cert_chain.length === 0 ||
    !v.cert_chain.every((pem) => typeof pem === 'string' && pem.length > 0)
  ) {
    return { ok: false, err: fail('statement', 'cert_chain is missing or malformed') };
  }
  return { ok: true, value: v };
}

/**
 * Both signed objects carry their own `issued_at` and both report a staleness
 * failure at the `statement` stage — the caller already knows which object it
 * handed in.
 */
function checkFreshness(
  issuedAt: string,
  maxAge: number | undefined,
  now: Date | undefined,
): { ok: true } | { ok: false; err: VerifyErr } {
  if (typeof maxAge !== 'number') return { ok: true };
  const issued = Date.parse(issuedAt);
  if (!Number.isFinite(issued)) {
    return { ok: false, err: fail('statement', `issued_at "${issuedAt}" is not a parseable timestamp`) };
  }
  const age = (now ?? new Date()).getTime() - issued;
  if (age > maxAge) {
    return { ok: false, err: fail('statement', `age ${age}ms exceeds the ${maxAge}ms limit`) };
  }
  if (age < -ALLOWED_CLOCK_SKEW_MS) {
    return { ok: false, err: fail('statement', `issued_at is ${-age}ms in the future, beyond allowed skew`) };
  }
  return { ok: true };
}

/**
 * `sha256/<base64url>` of a leaf's SPKI DER — the exact value the TEE quote
 * carried in `REPORT_DATA` when that certificate was issued, so a caller
 * holding the quote can confirm the two refer to the same key.
 */
async function signerKeyIdOf(leaf: X509Certificate): Promise<string> {
  return sha256Fingerprint(new Uint8Array(leaf.publicKey.rawData));
}

/**
 * Unpadded base64url SHA-256 of a certificate's DER — the encoding
 * `node_cert_fingerprint` uses, which is the TACRA wire form rather than the
 * `sha256/`-framed form the published web bundle carries.
 */
async function base64UrlSha256OfCert(leaf: X509Certificate): Promise<string> {
  const framed = await sha256Fingerprint(new Uint8Array(leaf.rawData));
  return framed.replace(/^sha256\//, '');
}
