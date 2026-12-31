/**
 * The agent passport (ADR-005): SPIFFE workload identities, task-bound tokens and
 * scope-narrowing delegation, **compatible with the IETF WIMSE draft**.
 *
 * Compatible, and never "implements WIMSE": the Workload Identity Token of
 * `draft-ietf-wimse-workload-creds-02` is a key-bound JWS-signed JWT whose subject is a SPIFFE
 * ID, and so is a passport — but WIMSE has no delegation chain, and its token comes from an
 * identity server where here the attested workload issues its own. Both differences are
 * deliberate and are ADR-005's. (That draft and `draft-ietf-wimse-http-signature-08` replace
 * the `draft-ietf-wimse-s2s-protocol-07` ADR-005 cites; versions as the IETF datatracker listed
 * them on 2026-12-27.)
 *
 * What is here is the rule and the crypto, with no transport and no framework: an issuer signs
 * with the identity key its workload generated at start, a receiver resolves each issuer's key
 * for itself, and `narrowingViolations` is the single place that says which way each bound may
 * move. `apps/node` wires it to the handshake (SUP-1247).
 */
export {
  PassportIssueError,
  type PassportReason,
  type PassportRefusal,
  type PassportStage,
  refuse,
} from './errors.js';
export {
  type DelegatedPassportParams,
  freshId,
  type IssuedPassport,
  issueDelegatedPassport,
  issueRootPassport,
  narrowedFor,
  type PassportIssuer,
  type RootPassportParams,
} from './issue.js';
export {
  issueAttributes,
  type PassportReceiptAttributes,
  refusedAttributes,
  verifiedAttributes,
} from './receipts.js';
export {
  isEmptyScope,
  type NarrowingRule,
  type NarrowingViolation,
  narrowingViolations,
  normaliseScope,
  requestViolations,
  scopeHash,
} from './scope.js';
export {
  isStableSpiffeId,
  isWorkloadSvid,
  parseWorkloadSvid,
  stableIdOf,
  stableSpiffeId,
  trustDomainOf,
  type WorkloadIdentity,
  workloadSvid,
} from './spiffe.js';
export {
  type ChainVerdict,
  declaredChainRefusal,
  type IssuerKey,
  type IssuerResolution,
  type ResolveIssuer,
  type VerifiedChain,
  type VerifiedLink,
  type VerifyChainParams,
  verifyPassportChain,
} from './verify.js';
