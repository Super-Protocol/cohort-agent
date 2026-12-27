import type { PassportClaims } from '@cohort-agent/schemas';

import type { PassportRefusal } from './errors.js';
import type { VerifiedChain } from './verify.js';

/**
 * What a `passport.issue` or `passport.verify` span records (ADR-006, architecture section 7).
 *
 * Identifiers and hashes, never a token: a receipt bundle is handed to a reviewer, and a
 * passport is a credential its holder can present. `token.chain_jti` and `token.chain_scope_hash`
 * are the chain itself in the only form a receipt may carry it — which is what makes the
 * narrowing re-checkable from the bundle afterwards (SUP-1250).
 */
export type PassportReceiptAttributes = Record<string, string | number | boolean | readonly string[] | undefined>;

/** The span a node writes when it signs a passport. */
export function issueAttributes(claims: PassportClaims, scopeHash: string): PassportReceiptAttributes {
  return {
    'token.jti': claims.jti,
    'token.parent_jti': claims.task.parentJti,
    'token.task_id': claims.task.id,
    'token.depth': claims.task.depth,
    'token.scope_hash': scopeHash,
    'token.issuer': claims.iss,
    'token.audience': claims.aud,
    'token.subject': claims.sub,
    'token.expires_at': new Date(claims.exp * 1000).toISOString(),
    'exchange.hash': claims.exchange.hash,
    'policy.hash': claims.policy.hash,
    // An issuer that checked the rule before signing says so, so a bundle shows where the
    // narrowing was enforced and not only where it was verified.
    'narrowing.ok': true,
  };
}

/** The span a node writes when it accepts a chain. */
export function verifiedAttributes(chain: VerifiedChain): PassportReceiptAttributes {
  const { leaf, root } = chain;
  return {
    'token.jti': leaf.claims.jti,
    'token.parent_jti': leaf.claims.task.parentJti,
    'token.task_id': leaf.claims.task.id,
    'token.chain_id': root.claims.jti,
    'token.depth': leaf.claims.task.depth,
    'token.scope_hash': leaf.scopeHash,
    'token.chain_jti': chain.links.map((link) => link.claims.jti),
    'token.chain_scope_hash': chain.links.map((link) => link.scopeHash),
    'token.issuer': leaf.claims.iss,
    'token.audience': leaf.claims.aud,
    'token.subject': leaf.claims.sub,
    'token.issuer_source': leaf.issuerSource,
    'token.expires_at': new Date(leaf.claims.exp * 1000).toISOString(),
    'exchange.hash': leaf.claims.exchange.hash,
    'policy.hash': leaf.claims.policy.hash,
    'narrowing.ok': true,
  };
}

/**
 * The span a node writes when it refuses one — the receipt the acceptance criterion asks for.
 *
 * `narrowing.ok` is false for every refusal, not only a widened scope: the claim the receipt
 * supports is "this chain was not accepted as a narrowing of the originating request", and the
 * reason says which step decided that.
 */
export function refusedAttributes(refusal: PassportRefusal, exchangeHash: string): PassportReceiptAttributes {
  return {
    'exchange.hash': exchangeHash,
    'passport.stage': refusal.stage,
    'passport.reason': refusal.reason,
    'passport.detail': refusal.detail,
    'passport.link': refusal.link,
    'narrowing.ok': false,
  };
}
