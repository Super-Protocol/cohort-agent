import type { ChangeActor } from '@cohort-agent/schemas';

import type { ConsoleActor } from '../auth/console-actor.js';

/**
 * Who authorized a generation of the **applied trust chain**, in the two shapes
 * that chain records them in (ADR-010 §2.3, §3.3).
 *
 * One module and not a copy per service, because two services write this one
 * chain: {@link PeersApplyService} appends a `peers.applied` generation and
 * {@link RootsImportService} a `root.imported` one, consecutively, over the same
 * `previousHash` links. A second copy of these two functions is a second answer
 * to *what a receipt on this chain says about the person* — and the copy that
 * drifts is the one nobody looked at.
 *
 * It drifted once already, inside a single review cycle. SUP-1422 moved the
 * identity provider's evidence digest off `NodeConfig` and onto the actor, where
 * it is what this node **observed** when it last read the key set that verified
 * the token — not what the signed settings declare. The peers apply followed;
 * the root import, written against the older shape on a branch, did not. The two
 * would have landed on one chain, one naming the digest the node saw and the
 * next naming the one an officer approved, with nothing on either receipt to say
 * they meant different things.
 */

/** The actor, as the published receipt carries them (§2.3). */
export function attributesOf(actor: ConsoleActor): Record<string, string | number | boolean | string[]> {
  return {
    'actor.role': actor.role,
    'actor.subject_hash': actor.subjectHash,
    'actor.token_hash': actor.tokenHash,
    ...(actor.jti === undefined ? {} : { 'actor.token_jti': actor.jti }),
    ...(actor.authTime === undefined ? {} : { 'actor.auth_time': actor.authTime.toISOString() }),
    'idp.issuer': actor.issuer,
    ...(actor.kid === undefined ? {} : { 'idp.kid': actor.kid }),
    ...(actor.acr === undefined ? {} : { 'actor.acr': actor.acr }),
    ...(actor.amr === undefined ? {} : { 'actor.amr': [...actor.amr] }),
    /* The digest the node **saw**, which is the field the copy on this branch had
       wrong: reading it off the settings would publish what an officer approved
       for the provider rather than what its deployment attested to (§6). */
    ...(actor.idpEvidenceDigest === undefined ? {} : { 'idp.evidence_digest': actor.idpEvidenceDigest }),
  };
}

/** The same actor, as the durable record keeps them. */
export function changeActorOf(actor: ConsoleActor): ChangeActor {
  return {
    subjectHash: actor.subjectHash,
    role: actor.role,
    tokenHash: actor.tokenHash,
    ...(actor.jti === undefined ? {} : { tokenJti: actor.jti }),
    ...(actor.authTime === undefined ? {} : { authTime: actor.authTime.toISOString() }),
    ...(actor.acr === undefined ? {} : { acr: actor.acr }),
    ...(actor.amr === undefined ? {} : { amr: [...actor.amr] }),
    issuer: actor.issuer,
    ...(actor.kid === undefined ? {} : { idpKid: actor.kid }),
    ...(actor.idpEvidenceDigest === undefined ? {} : { idpEvidenceDigest: actor.idpEvidenceDigest }),
  };
}
