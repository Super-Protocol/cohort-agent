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
  /* The organization-level receipts of the operator console (ADR-010 §2.3).
     Each one records a change that was *applied* — compiled, signed, written to
     the sealed state and switched in — together with the role, the opaque
     subject hash and the issuer that authorized it. They carry no name, no
     e-mail and no free text, because they are published: the ledger is served at
     `/.well-known/cohort-agent/ledger/` so that "every change is a receipt" is a
     claim a peer can check.

     Only the four SUP-1380 writes are emitted today; the rest are named here
     because the table is one table, and a span name invented at a call site is
     how `verify` ends up reading a receipt nobody declared. */
  boundaryApplied: 'boundary.applied',
  consoleInitialised: 'console.initialised',
  stateRestored: 'state.restored',
  sessionClosed: 'session.closed',
  peersApplied: 'peers.applied',
  settingsApplied: 'settings.applied',
  sessionStarted: 'session.started',
  sessionStopped: 'session.stopped',
  keyRotated: 'key.rotated',
  setImported: 'set.imported',
  /* A cloud root an officer pinned with the command-line tool and imported here.
     `quote.verified_by: cli` on every one of them: the quote verifier is confined
     to `apps/verify`, so the enclave checks the document's shape and the pin-time
     verdict and never the quote itself (ADR-010 §4.4). */
  rootImported: 'root.imported',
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
