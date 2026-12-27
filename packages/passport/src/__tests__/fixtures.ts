import { generateNodeKey, type NodeKey } from '@cohort-agent/peer-attestation';
import type { PassportScope } from '@cohort-agent/schemas';

import type { PassportIssuer } from '../issue.js';
import { workloadSvid } from '../spiffe.js';
import type { IssuerResolution, ResolveIssuer } from '../verify.js';

/** The placeholder digest the committed packs declare, so the SVIDs here are the real shape. */
export const DIGEST = '45ef61b522120f996faeeacf7f8308650dbd39b27acbce1a116da63f72868942';

export function svidOf(organization: string, instance = 'i-01'): string {
  return workloadSvid(
    `spiffe://${organization}.conf-apps.superprotocol.dev/cohort-agent/node/${DIGEST.slice(0, 12)}`,
    instance,
  );
}

export interface TestNode {
  organization: string;
  svid: string;
  key: NodeKey;
  issuer: PassportIssuer;
}

/**
 * A node with the one key that matters here: the identity key a passport is signed with and
 * whose thumbprint is the `cnf.jkt` a holder proves possession of at the handshake.
 */
export async function node(organization: string, instance = 'i-01'): Promise<TestNode> {
  const key = await generateNodeKey();
  const svid = svidOf(organization, instance);
  return {
    organization,
    svid,
    key,
    issuer: {
      svid,
      key,
      policy: { hash: `sha256/${'p'.repeat(43)}`, signer: `${organization}-officer` },
    },
  };
}

/**
 * The issuer directory a receiver would build from identity documents it attested.
 *
 * In production the same function runs a pinned-channel attestation for an issuer the node has
 * never talked to (ADR-005 item 4); here the documents are simply in hand, which is what the
 * rules under test are about.
 */
export function resolverOver(nodes: readonly TestNode[], source: 'caller' | 'attested-peer' = 'caller'): ResolveIssuer {
  return async (svid: string): Promise<IssuerResolution> => {
    const found = nodes.find((candidate) => candidate.svid === svid);
    if (!found) return { ok: false, detail: `${svid} is not a peer this node has attested` };
    return { ok: true, issuer: { svid: found.svid, jwk: found.key.publicJwk, kid: found.key.kid, source } };
  };
}

/**
 * A scope with a fixed `notAfter`, anchored once when the suite loads.
 *
 * Deriving it per call would make two "identical" scopes differ by a millisecond, and a child
 * that expires a millisecond after its parent widens the scope — which is the rule working, and
 * why a delegating node derives the child from the parent rather than minting a fresh bound.
 */
export const NOT_AFTER = new Date(Date.now() + 10 * 60_000).toISOString();

export function scope(overrides: Partial<PassportScope> = {}): PassportScope {
  return {
    attributeClasses: ['age.band', 'biomarker.x.presence', 'dx.c50'],
    outputKinds: ['aggregate', 'range'],
    kMin: 10,
    kMax: 20,
    roundingWidthMin: 20,
    notAfter: NOT_AFTER,
    ...overrides,
  };
}

export const EXCHANGE_HASH = `sha256/${'e'.repeat(43)}`;
