/**
 * Span names and resource attributes, per architecture section 7. `verify` relies on these exact
 * strings, so they live in one place and nothing composes them from fragments.
 *
 * The four `agent.*` names are the local agent's steps (SUP-1248). Like every other receipt they
 * carry hashes, ids, decisions and buckets and never text: `agent.plan` and `agent.conclusion`
 * name the hash of a typed document the node holds, `agent.tool.call` names a tool and the hashes
 * of its arguments and result, and `agent.model.call` names the hashes of a prompt and a
 * completion whose text stays inside the perimeter (ADR-006 decision 4).
 */
export const SPAN = {
  policyLoaded: 'policy.loaded',
  handshakePeerTls: 'handshake.peer.tls',
  handshakePeerEvidence: 'handshake.peer.evidence',
  handshakePeerDigest: 'handshake.peer.digest',
  handshakePeerIdentity: 'handshake.peer.identity',
  handshakePolicyEvaluate: 'handshake.policy.evaluate',
  handshakeOutcome: 'handshake.outcome',
  passportIssue: 'passport.issue',
  passportVerify: 'passport.verify',
  psiRun: 'psi.run',
  egressMessage: 'egress.message',
  agentPlan: 'agent.plan',
  agentToolCall: 'agent.tool.call',
  agentModelCall: 'agent.model.call',
  agentConclusion: 'agent.conclusion',
} as const;

export type SpanName = (typeof SPAN)[keyof typeof SPAN];

export const RESOURCE_ATTRIBUTES = {
  sessionId: 'cohort.session_id',
  spiffeId: 'cohort.node.spiffe_id',
  evidenceDigest: 'cohort.node.evidence_digest',
  cloudBuild: 'cohort.node.cloud_build',
  /** The host the node's Deployment Evidence and `identity.json` are served on. */
  evidenceHost: 'cohort.node.evidence_host',
} as const;

/** The instrumentation scope every receipt is recorded under. */
export const TRACER_NAME = 'cohort-agent';
