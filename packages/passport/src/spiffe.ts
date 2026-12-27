/**
 * SPIFFE identities, as ADR-005 item 1 fixes them.
 *
 * Two forms, and the difference matters:
 *
 * - the **stable** id `spiffe://<trust-domain>/cohort-agent/<role>/<digest12>` is the Cedar
 *   principal and the AuthZEN `subject.id`. It is derivable from an organization pack's trust
 *   domain and approved digest, which is why a principal is always in a pack-sourced entity
 *   store;
 * - the **workload** SVID appends `/<instance>`, random per process start. It is what a
 *   passport's `iss`, `sub` and `aud` carry and what the node's identity document publishes
 *   as `spiffeId` plus `instance`.
 *
 * There is no SPIRE: a SPIRE agent cannot attest a tenant Pod on this platform, and a SPIRE
 * server inside the Pod would attest nothing. The issuer is the node itself, with the identity
 * key generated inside the workload at start and bound to the deployment's evidence through
 * the document served on its evidence host (ADR-001 item 3).
 */

const WORKLOAD_SVID =
  /^spiffe:\/\/(?<trustDomain>[a-z0-9.-]+)\/cohort-agent\/(?<component>[a-z0-9-]+)\/(?<digest12>[0-9a-f]{12})\/(?<instance>[a-z0-9][a-z0-9._:-]{0,63})$/;

const STABLE_SPIFFE_ID =
  /^spiffe:\/\/(?<trustDomain>[a-z0-9.-]+)\/cohort-agent\/(?<component>[a-z0-9-]+)\/(?<digest12>[0-9a-f]{12})$/;

export interface WorkloadIdentity {
  /** The node's public hostname, which is also its evidence host (architecture 1.2). */
  trustDomain: string;
  component: string;
  /** First 12 hex characters of the deployment's evidence digest. */
  digest12: string;
  instance: string;
}

/** The stable id of a deployment, from the facts a pack and an evidence observation give. */
export function stableSpiffeId(params: { trustDomain: string; component?: string; evidenceDigest: string }): string {
  const component = params.component ?? 'node';
  return `spiffe://${params.trustDomain}/cohort-agent/${component}/${params.evidenceDigest.slice(0, 12)}`;
}

/** The SVID of one running workload: the stable id with its instance appended. */
export function workloadSvid(stableId: string, instance: string): string {
  return `${stableId}/${instance}`;
}

export function parseWorkloadSvid(id: string): WorkloadIdentity | null {
  const groups = WORKLOAD_SVID.exec(id)?.groups;
  if (!groups) return null;
  return {
    trustDomain: groups.trustDomain as string,
    component: groups.component as string,
    digest12: groups.digest12 as string,
    instance: groups.instance as string,
  };
}

export function isWorkloadSvid(id: string): boolean {
  return WORKLOAD_SVID.test(id);
}

export function isStableSpiffeId(id: string): boolean {
  return STABLE_SPIFFE_ID.test(id);
}

/** The stable id an SVID belongs to — the Cedar principal of the workload that holds it. */
export function stableIdOf(svid: string): string | null {
  const parsed = parseWorkloadSvid(svid);
  if (parsed === null) return null;
  return `spiffe://${parsed.trustDomain}/cohort-agent/${parsed.component}/${parsed.digest12}`;
}

/**
 * The trust domain of an id in either form — the hostname a receiver fetches that issuer's
 * identity document from when it has never talked to it (ADR-005 item 4).
 */
export function trustDomainOf(id: string): string | null {
  return parseWorkloadSvid(id)?.trustDomain ?? STABLE_SPIFFE_ID.exec(id)?.groups?.trustDomain ?? null;
}
