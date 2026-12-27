import type { Resource } from '@opentelemetry/resources';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { RESOURCE_ATTRIBUTES } from './attributes.js';

/**
 * The node binding every receipt carries. These are Resource attributes, not span attributes,
 * which is why the signature covers `{resource, scope, span}` and not the span alone (ADR-006
 * decision 2): in OTLP JSON the resource lives outside the span.
 */
export interface NodeIdentityFacts {
  sessionId: string;
  /** `spiffe://<trust-domain>/cohort-agent/<role>/<digest12>/<instance>` (ADR-005). */
  spiffeId: string;
  /** The deployment's evidence digest, as the marketplace gatekeeper reads it. */
  evidenceDigest: string;
  /** The API build of the cloud that collected the evidence (SUP-711). */
  cloudBuild: string;
  /** The hostname whose TLS leaf is bound to that evidence. */
  evidenceHost: string;
}

export function createNodeResource(facts: NodeIdentityFacts): Resource {
  return resourceFromAttributes({
    [RESOURCE_ATTRIBUTES.sessionId]: facts.sessionId,
    [RESOURCE_ATTRIBUTES.spiffeId]: facts.spiffeId,
    [RESOURCE_ATTRIBUTES.evidenceDigest]: facts.evidenceDigest,
    [RESOURCE_ATTRIBUTES.cloudBuild]: facts.cloudBuild,
    [RESOURCE_ATTRIBUTES.evidenceHost]: facts.evidenceHost,
  });
}
