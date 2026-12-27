import { X509Certificate } from '@peculiar/x509';
import type { SignerBinding, SignerBindingKind, SignerChallengeType } from './types.js';

/**
 * Private OIDs the PKI authority stamps the challenge it certified a key
 * against into. Produced by `buildCommonExtensions` in
 * `@super-protocol/pki-attestation-engine`, which runs for every certificate
 * the authority issues, so the facts below are the authority's own record
 * rather than anything the requester chose.
 *
 * - `CHALLENGE_TYPE` — the challenge the key holder presented.
 * - `CHALLENGE_SUBTYPE` — present only for a `certificate` challenge: the
 *   challenge the *presented* certificate was itself issued against, copied
 *   out of it. This is what keeps a certificate challenge traceable to the
 *   hardware attestation that started the chain.
 * - `TEE_EVIDENCE` — the raw quote, embedded for `basic`-class certificates
 *   issued against a hardware challenge.
 */
export const CHALLENGE_TYPE_OID = '1.3.6.1.3.8888.1.1';
export const CHALLENGE_SUBTYPE_OID = '1.3.6.1.3.8888.1.1.1';
export const TEE_EVIDENCE_OID = '0.6.9.42.840.113741.1337.6';

/** Every challenge type the authority will write into this extension. */
const CHALLENGE_TYPES = new Set<string>([
  'tdx',
  'tdx-google',
  'tdx-azure',
  'sev-snp',
  'sev-snp-azure',
  'certificate',
  'token',
  'untrusted',
]);

/** Challenge types that require a fresh quote from measured hardware. */
const HARDWARE_CHALLENGE_TYPES = new Set<SignerChallengeType>([
  'tdx',
  'tdx-google',
  'tdx-azure',
  'sev-snp',
  'sev-snp-azure',
]);

export function isHardwareChallengeType(type: SignerChallengeType | null): boolean {
  return type !== null && HARDWARE_CHALLENGE_TYPES.has(type);
}

/**
 * The extension value as the authority writes it: `Buffer.from(challenge.type,
 * 'ascii')`, bare, with no DER wrapper — confirmed against a certificate a real
 * authority issued. Surrounding whitespace and control bytes are stripped
 * anyway, so a future wrapper would degrade to `unknown` rather than to a
 * wrong answer.
 */
function readAsciiExtension(cert: X509Certificate, oid: string): string | null {
  const extension = cert.getExtension(oid);
  if (!extension) return null;
  try {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control bytes is the point
    return new TextDecoder().decode(new Uint8Array(extension.value)).replace(/^[\s\x00-\x1f]+|[\s\x00-\x1f]+$/g, '');
  } catch {
    return null;
  }
}

/**
 * Exact match, never a substring scan.
 *
 * This is the one check that decides whether a key counts as hardware-bound,
 * so an unrecognised value has to fail closed. A scan would do the opposite:
 * any future type whose name happens to contain `tdx` — a simulator, a debug
 * mode, a platform we have not evaluated — would be read as a genuine Intel
 * TDX quote and silently satisfy a bank's policy.
 */
function matchChallengeType(raw: string | null): SignerChallengeType | null {
  if (!raw) return null;
  return CHALLENGE_TYPES.has(raw) ? (raw as SignerChallengeType) : null;
}

/**
 * What a signer's certificate proves about the key that signed a statement.
 *
 * A relying party that has validated the chain still does not know *how* the
 * authority was persuaded to issue the leaf, and the difference is the whole
 * question for an enterprise verifier: a `tdx` leaf means the authority saw a
 * quote whose `REPORT_DATA` is this key's `SHA-256(SPKI DER)`, while a `token`
 * leaf means it saw a bearer secret that every node of the swarm holds. Both
 * chain to the same root and are otherwise indistinguishable.
 *
 * Returns `challengeType: null` for a certificate that carries no challenge
 * extension at all — a chain from outside this PKI, or one issued before the
 * authority recorded it. That is reported as `unknown` rather than guessed:
 * treating an unlabelled leaf as hardware-bound is the one mistake that would
 * make this check worse than useless.
 */
export function readSignerBinding(leafPem: string | X509Certificate): SignerBinding {
  let cert: X509Certificate;
  try {
    cert = typeof leafPem === 'string' ? new X509Certificate(leafPem) : leafPem;
  } catch {
    return { challengeType: null, challengeSubtype: null, kind: 'unknown', hardwareBound: false };
  }

  const challengeType = matchChallengeType(readAsciiExtension(cert, CHALLENGE_TYPE_OID));
  const challengeSubtype = matchChallengeType(readAsciiExtension(cert, CHALLENGE_SUBTYPE_OID));
  const hasTeeEvidence = cert.getExtension(TEE_EVIDENCE_OID) !== null;

  let kind: SignerBindingKind;
  if (challengeType === null) {
    kind = 'unknown';
  } else if (isHardwareChallengeType(challengeType)) {
    kind = 'quote';
  } else if (challengeType === 'certificate') {
    // A certificate challenge is only as strong as the certificate presented.
    // Without a hardware subtype the chain behind it is unknown, so it does
    // not count as hardware-bound.
    kind = isHardwareChallengeType(challengeSubtype) ? 'attested-certificate' : 'unknown';
  } else {
    kind = 'secret';
  }

  return {
    challengeType,
    challengeSubtype,
    kind,
    hardwareBound: kind === 'quote' || kind === 'attested-certificate',
    ...(hasTeeEvidence ? { teeEvidenceEmbedded: true } : {}),
  };
}
