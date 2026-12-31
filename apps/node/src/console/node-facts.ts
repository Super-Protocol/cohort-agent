import {
  A2A_PROTOCOL_VERSION,
  type GuardrailsFacts,
  type McpFacts,
  type NodeFacts,
  nodeFactsSchema,
  SCHEMA_NAMES,
} from '@cohort-agent/schemas';

import type { StandardLibrary } from './installed-version.js';

/**
 * What the node is running of each standard, as one document (ADR-010 §9).
 *
 * A pure projection, separate from the service that gathers it, because every
 * interesting decision here is about **absence**: which fact is missing on which
 * deployment, and what the node says instead of filling it in. A laboratory has
 * no records server, a node that has loaded no signed set has no Cedar facts, a
 * deployment with no identity provider has no issuer, and nothing on these
 * clouds runs rails yet. Each of those is a `null` or an absent field here and
 * "not in this deployment" on the screen — and each is a line in a test rather
 * than a thing a reviewer has to take on trust.
 *
 * Nothing in it is a sentence and nothing is a count expressed in words: the node
 * serves facts and the glossary serves words (CTO, 2026-12-29), which is also
 * what keeps a wording change out of the measured node image (SUP-1292).
 */
export interface FactSources {
  /** Library versions as the process resolved them; `null` where it could not. */
  readonly libraries: Readonly<Record<StandardLibrary, string | null>>;
  /** The officer-signed pack: the evidence this node is deployed as. */
  readonly pack: {
    readonly hostname: string;
    readonly evidenceDigest: string;
    readonly cloud: string;
    readonly cloudBuild: string;
    /** `trust.identityProvider`, where the pack names one. */
    readonly identityProvider: { readonly issuer: string; readonly clientId: string } | null;
  };
  /** The set in force, off `policy.loaded`. `null` before a set is loaded. */
  readonly policy: { readonly hash: string; readonly cedarLangVersion: string } | null;
  /** The workload identity of this process (architecture 4.1). */
  readonly identity: { readonly spiffeId: string; readonly instance: string } | null;
  /** The receipt key and how many receipts this node has written this session. */
  readonly receipts: { readonly keyKid: string; readonly count: number } | null;
  /** What the records server answered over loopback, or `null` where there is none. */
  readonly records: McpFacts | null;
  /**
   * The last peer that attested this node and completed a handshake into it.
   *
   * The only evidence this node holds that its *own* evidence was checked: a
   * caller verifies the callee's Deployment Evidence over a pinned channel
   * before it asks for anything (ADR-001 item 1), so a handshake this node
   * answered is a handshake whose caller had read and accepted its evidence.
   * The node does not attest itself (ADR-009) and this is not it doing so.
   */
  readonly lastObservedBy: { readonly hostname: string; readonly at: Date } | null;
  /**
   * The rails every completion of this deployment runs under (ADR-010 §8).
   *
   * `GuardrailsService.facts` verbatim: the version pinned in the sidecar image,
   * the configuration hash inside the officer's signature, and what the last
   * completion's rails did. `null` where the pack signs no rails — a laboratory
   * with no model dependency at all, and a clinic whose pack declares a model and
   * no rails, which the node says rather than compensates for (SUP-1394).
   */
  readonly guardrails: GuardrailsFacts | null;
}

export function nodeFactsOf(sources: FactSources, now: Date = new Date()): NodeFacts {
  const { libraries, pack, policy, identity, receipts, records } = sources;
  return nodeFactsSchema.parse({
    version: '1',
    observedAt: now.toISOString(),
    standards: {
      /* The engine's version is optional and the set's facts are not: a node
         serving decisions under a set it loaded knows the hash and the language
         version it loaded them under, whatever `exports` said about a manifest. */
      cedar:
        policy === null
          ? null
          : {
              ...optional('engineVersion', libraries.cedar),
              languageVersion: policy.cedarLangVersion,
              policyHash: policy.hash,
            },
      rats: {
        evidenceDigest: pack.evidenceDigest,
        cloud: pack.cloud,
        cloudBuild: pack.cloudBuild,
        ...optional(
          'lastObservedBy',
          sources.lastObservedBy === null
            ? null
            : { hostname: sources.lastObservedBy.hostname, at: sources.lastObservedBy.at.toISOString() },
        ),
      },
      /* The passport profile is a fact about this code and holds on every
         deployment; the issuer and the client are the pack's and hold on one
         with a provider. A row with the first half and not the second is the
         read-only product of ADR-009, which is a deployment and not a defect. */
      oauth: {
        profile: PASSPORT_PROFILE,
        specification: PASSPORT_SPECIFICATION,
        ...optional('issuer', pack.identityProvider?.issuer),
        ...optional('clientId', pack.identityProvider?.clientId),
      },
      otel:
        receipts === null
          ? null
          : {
              ...optional('sdkVersion', libraries.otel),
              receiptKeyKid: receipts.keyKid,
              receipts: receipts.count,
            },
      mcp: records === null ? null : { ...records, ...optional('sdkVersion', libraries.mcp) },
      a2a: {
        ...optional('sdkVersion', libraries.a2a),
        protocolVersion: A2A_PROTOCOL_VERSION,
        // The card is the gate's, on this node's own hostname: the node composes
        // the address rather than importing the gate, which is the container on
        // the other side of the Pod's one-way dependency.
        agentCardUrl: `https://${pack.hostname}/.well-known/agent-card.json`,
        schemas: [...SCHEMA_NAMES],
      },
      spiffe: identity === null ? null : { spiffeId: identity.spiffeId, instance: identity.instance },
      guardrails: sources.guardrails,
    },
  });
}

/**
 * The passport profile, as a token and a draft rather than a sentence.
 *
 * `packages/passport` is careful to say *compatible with* the WIMSE draft and
 * never "implements WIMSE" — a passport is a key-bound JWS-signed JWT whose
 * subject is a SPIFFE ID, which is that draft's Workload Identity Token, and the
 * delegation chain is this product's own (ADR-005). The row names both halves and
 * the screen's own words say which is which.
 */
const PASSPORT_PROFILE = 'task-bound-jwt-holder-of-key';
const PASSPORT_SPECIFICATION = 'draft-ietf-wimse-workload-creds-02';

/** A field is present or absent, never present and `null` (`console.service.ts`). */
function optional<K extends string, V>(key: K, value: V | null | undefined): Record<K, V> | Record<string, never> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}
