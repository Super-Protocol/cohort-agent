import { fail } from './errors.js';
import { sha256Base64Url } from './fingerprint.js';
import type {
  VerifyErr,
  VerifyWorkloadEvidenceParams,
  VerifyWorkloadEvidenceResult,
  WorkloadRequestBinding,
} from './types.js';
import { verifyNodeRequestEnvelope, verifyStatement } from './verify-statement.js';

/**
 * Verify the two signed objects of the composite Evidence **and the binding
 * between them**.
 *
 * Each object on its own is insufficient, and that is the point. A
 * `WorkloadAttestationStatement` is a public document: it says "pod X is
 * locked and runs these images", and anyone who has seen it can replay it. A
 * quote proves "some measured VM asked for a credential over this subject".
 * Pairing those two without a third object is the draft's **attester
 * substitution**: a requester sitting in an *unlocked* cluster space obtains a
 * quote over its own CEK, attaches the published statement of a locked pod X,
 * and passes every check either object can make alone.
 *
 * The node closes it. It is the only party that both authenticated the caller
 * and produced the quote, so it signs a `NodeRequestEnvelope` saying "the pod
 * that asked for *this* subject under *this* freshness and target is the pod
 * that statement `statement_hash` is about". This function checks that chain
 * of claims end to end:
 *
 * 1. the statement verifies against a trusted PKI root via the per-leader
 *    signer (SUP-636);
 * 2. the envelope verifies against a trusted PKI root via the node's own cert,
 *    whose fingerprint it names — **not necessarily the same root**: a swarm's
 *    PKI has a `basic` root and a `lite` root, a node holds a certificate under
 *    each, and the evidence signer is `basic`-class. Requiring one root would
 *    reject a perfectly valid pair whose envelope was signed with the node's
 *    lite certificate. What keeps an envelope from one cloud vouching for
 *    another cloud's statement is therefore the caller: `trustedRoots` must
 *    carry the roots of exactly one cloud. Both matched roots are returned so a
 *    policy can assert more if it wants to;
 * 3. `envelope.statement_hash` is the statement actually supplied — see
 *    {@link verifyWorkloadEvidence} below for why comparing the two signed
 *    hashes is enough and no re-hashing is needed;
 * 4. `envelope.pod_uid` is the pod that statement describes;
 * 5. `envelope.subject_hash`, `freshness` and `target` are the request values
 *    the caller is holding — when the caller supplies them.
 *
 * What is deliberately **not** here: recomputing the TACRA binding digest and
 * comparing it with the quote's report data. The quote is parsed and appraised
 * by the platform Verifier (Intel Trust Authority or Veraison, SUP-639), which
 * is the component that holds the vendor collateral; this library never sees
 * the quote. A Verifier integration must do both — the digest check against
 * the quote and this one — and `requestBindingChecked` tells it whether step 5
 * was performed here or is still owed.
 */
export async function verifyWorkloadEvidence(
  params: VerifyWorkloadEvidenceParams,
): Promise<VerifyWorkloadEvidenceResult> {
  const statementResult = await verifyStatement({
    envelope: params.signedStatement,
    trustedRoots: params.trustedRoots,
    now: params.now,
    maxStatementAge: params.maxStatementAge,
    requireHardwareBoundSigner: params.requireHardwareBoundSigner,
  });
  if (!statementResult.ok) return statementResult;

  const envelopeResult = await verifyNodeRequestEnvelope({
    signedEnvelope: params.signedEnvelope,
    trustedRoots: params.trustedRoots,
    now: params.now,
    maxEnvelopeAge: params.maxEnvelopeAge,
  });
  if (!envelopeResult.ok) return envelopeResult;

  const statement = statementResult.statement;
  const requestEnvelope = envelopeResult.requestEnvelope;

  // The check that defeats attester substitution: the statement the envelope
  // refers to must be the statement in hand.
  //
  // Both values compared here are inside a signature. The leader's JWS covers
  // `statement` and `statement_hash` together, so the leader has already
  // attested that this hash belongs to this statement; the node's JWS covers
  // the `statement_hash` it bound the request to. Equality therefore proves
  // the envelope refers to this exact statement, and re-hashing the body would
  // only additionally detect a leader that signed a wrong hash — a leader
  // inside the trust boundary, which could simply lie about the facts instead.
  // That is why this library needs no JCS implementation of its own.
  if (requestEnvelope.statement_hash !== statementResult.payload.statement_hash) {
    return fail(
      'request-binding',
      `envelope statement_hash ${requestEnvelope.statement_hash} is not the supplied statement's ${statementResult.payload.statement_hash}`,
    );
  }

  // Cheap, and it catches the one inconsistency a correct node cannot produce:
  // an envelope for pod A carrying the statement of pod B.
  if (requestEnvelope.pod_uid !== statement.pod.uid) {
    return fail(
      'request-binding',
      `envelope pod_uid ${requestEnvelope.pod_uid} is not the statement's pod ${statement.pod.uid}`,
    );
  }

  const requestCheck = checkRequestValues(requestEnvelope, params.request);
  if (!requestCheck.ok) return requestCheck.err;

  return {
    ok: true,
    statement,
    requestEnvelope,
    statementRoot: statementResult.matchedRoot,
    envelopeRoot: envelopeResult.matchedRoot,
    statementSignerKeyId: statementResult.signerKeyId,
    statementSignerBinding: statementResult.signerBinding,
    nodeSignerKeyId: envelopeResult.signerKeyId,
    requestBindingChecked: params.request !== undefined,
  };
}

/**
 * Compare the envelope against the request values the Verifier already holds.
 *
 * Skipped when the caller passes no `request` — a caller that only wants "is
 * this statement about this pod, vouched for by its node" is a legitimate use.
 * It is reported through `requestBindingChecked` rather than silently, because
 * a credential issuer that skips it has not bound the Evidence to its own
 * request and must not treat the result as if it had.
 */
function checkRequestValues(
  envelope: { subject_hash: string; freshness: string; target: string },
  request: WorkloadRequestBinding | undefined,
): { ok: true } | { ok: false; err: VerifyErr } {
  if (!request) return { ok: true };

  let subjectHash: string;
  try {
    subjectHash = sha256Base64Url(base64UrlToBytes(request.subject));
  } catch (err) {
    return { ok: false, err: fail('request-binding', `request.subject is not base64url: ${(err as Error).message}`) };
  }
  if (envelope.subject_hash !== subjectHash) {
    return {
      ok: false,
      err: fail(
        'request-binding',
        `envelope subject_hash ${envelope.subject_hash} does not match the request subject ${subjectHash}`,
      ),
    };
  }
  // Compared verbatim, not re-prepared: a Target the Verifier re-normalised
  // would differ from the octets the CAI hashed into the binding digest.
  if (envelope.freshness !== request.freshness) {
    return { ok: false, err: fail('request-binding', 'envelope freshness does not match the request') };
  }
  if (envelope.target !== request.target) {
    return { ok: false, err: fail('request-binding', 'envelope target does not match the request') };
  }
  return { ok: true };
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(value.length + ((4 - (value.length % 4)) % 4), '=');
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
