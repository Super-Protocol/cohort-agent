/**
 * Every user-facing string of the dashboard, in one place.
 *
 * The application has no i18n message files and needs none: the screen is filmed
 * in one language and the voice-over carries the narrative. The rule that remains
 * is that no literal is written inside JSX, so the wording can be reviewed as a
 * text — and it has to be, because what the screen claims is bounded by ADR-008.
 *
 * Vocabulary rules applied here:
 * - No vendor or hardware name. `Cedar`, `PSI` and `OpenTelemetry` appear because
 *   they are the standards doing the work, per the storyboard's "Format" note.
 * - The model endpoint is a "verified confidential endpoint", never "attested like
 *   the labs" — its evidence signer is not hardware-bound and the screen says so.
 * - BLOCKED is "0 bytes of payload", never "0 bytes": the handshake metadata did
 *   cross, and ADR-008 says the claim must not outrun that.
 */

export const copy = {
  header: {
    sessionLabel: 'Session',
    clockLabel: 'UTC',
    elapsedLabel: 'Elapsed',
    pinnedLabel: 'Pinned deployment digests',
    pinnedHint: 'Captured at session start. Re-checked by verify at the end.',
    syntheticBadge: 'Synthetic data',
    syntheticTooltip: 'Every record in this session comes from data/synthetic/. No patient data is involved.',
    speedLabel: 'Playback',
  },

  node: {
    digestLabel: 'Deployment digest',
    cloudLabel: 'Cloud build',
    roleLabel: 'Role',
    evidenceFresh: 'Evidence fresh',
    evidenceStale: 'Evidence stale',
    signerHardwareBound: 'Hardware-bound signer',
    signerNotHardwareBound: 'Signer not hardware-bound',
    channelEstablished: 'Trusted channel established',
    channelPending: 'No channel',
    policyLabel: 'Boundary, in Cedar',
    approvedBy: 'Approved by the privacy officer',
    policyHashLabel: 'Policy hash',
    datasetLabel: 'Dataset',
    noPolicy: 'No boundary loaded',
    noPolicyHint: 'The node refuses to serve until a signed policy set is loaded.',
  },

  handshake: {
    title: 'Handshake',
    subtitle: 'Four checks per peer, in order. Any failure stops before a message is sent.',
    steps: {
      evidence: 'Fetch evidence',
      chain: 'Verify chain to the TEE root',
      digest: 'Compare digest with the approved version',
      boundary: 'Evaluate the exchange request in Cedar, both sides',
    },
    stepState: {
      pending: 'Waiting',
      active: 'Checking',
      pass: 'Passed',
      fail: 'Failed',
      skipped: 'Not reached',
    },
    waitingForPeers: 'No peer has been contacted in this session yet.',
    outcomeLabel: 'Outcome',
  },

  outcome: {
    admitted: {
      label: 'ADMITTED',
      summary: 'Evidence verified, digest approved, both boundaries permit.',
    },
    declined: {
      label: 'DECLINED',
      summary: 'Attested; no intersection for this request.',
      engineLabel: 'Cedar decision',
      counterLabel: 'Counter-proposal',
      counterHint: 'One counter-proposal is allowed. It was evaluated and refused.',
    },
    blocked: {
      label: 'BLOCKED',
      summary: 'Valid hardware, unapproved code. Nothing was evaluated.',
      payloadLabel: '0 bytes of payload',
      payloadHint:
        'Handshake metadata did cross: hostnames, key id, policy hash, request hash. No exchange request body, no A2A task message.',
      diffLabel: 'Difference from the approved listing version',
      diffUnavailable:
        'The changed line is a build fact and was not supplied for this session. The digest mismatch above is what the node observed.',
    },
  },

  perimeter: {
    title: 'Perimeter',
    subtitle: 'Inside: records, notes, model calls. Crossing: typed messages only.',
    insideLabel: 'Inside the perimeter',
    outsideLabel: 'Outside the perimeter',
    crossedOut: 'Crossed the boundary, outbound',
    crossedIn: 'Crossed the boundary, inbound',
    nothingCrossed: 'Nothing has crossed the boundary in this session, in either direction.',
    conclusionLabel: 'What the agent concluded',
    conclusionNote:
      'Session state read from the node. The receipts carry the hashes of the model call, never its text, so this line is not a receipt attribute and verify does not check it.',
    modelCallLabel: 'Model call over a verified confidential endpoint',
    modelSignerNote: 'Model endpoint signer: not hardware-bound',
    freeTextNote: 'Raw notes are not addressable from outside this frame.',
  },

  psi: {
    title: 'Private set intersection',
    subtitle: 'ECDH-PSI, cardinality only. Neither side learns the other list.',
    roundsLabel: 'Rounds',
    selfLabel: 'This node',
    peerLabel: 'Peer',
    sealedLabel: 'Encrypted exchange',
    sizesNote: 'Set sizes are inferable from message lengths and are not claimed to be hidden.',
    resultLabel: 'Matches',
    resultHashLabel: 'Result hash',
    /** The version of the library that ran the protocol, from `psi.library_version`. */
    libraryLabel: 'PSI library',
    running: 'Running',
    idle: 'Not started',
    /**
     * A finished run with no count on this side, and the four lines that say so without
     * contradicting the rounds and the result hash beside them (SUP-1284).
     *
     * `Not started` used to serve every one of these states, so a laboratory's board claimed the
     * matching had not begun on a run that had completed two rounds. A run that is over says
     * which kind of nothing it has: the server half of ECDH-PSI produces no output at all, and a
     * node that ran the client half and reported no count is a node whose screen says exactly
     * that rather than borrowing the protocol's answer.
     */
    serverHalf: 'None — this side ran the server half',
    unreported: 'Not reported by this node',
    noResultHash: 'No result on this side',
    peerBucketElsewhere: 'On the peer’s own receipt',
  },

  passport: {
    title: 'Agent passport',
    subtitle: 'Scope narrows at every delegation and can never widen.',
    scopeLabel: 'Scope',
    depthLabel: 'Depth',
    narrowedLabel: 'Narrowed',
    expiresLabel: 'Expires',
    kFloor: 'Minimum sample size',
    kCeiling: 'Maximum sample size',
    classes: 'Attribute classes',
  },

  result: {
    title: 'Result to the requester',
    cohortSizeLabel: 'Cohort size',
    dropoutLabel: 'Main dropout factor',
    suppressedLabel: 'Suppressed',
    thresholdLabel: 'Threshold k',
    roundingLabel: 'Rounded to',
    provenanceLabel: 'Provenance',
    pending: 'No result yet.',
  },

  verify: {
    title: 'verify',
    subtitle: 'Offline re-check of this session against the pinned roots.',
    running: 'Re-checking the bundle…',
    idle: 'Run verify over the session directory to re-check every claim on this screen.',
    emptyBundle: 'No receipts in this directory.',
    notProven: 'not proven',
  },

  common: {
    copyValue: 'Full value',
    loading: 'Loading from the node…',
    unreachable: 'Node unreachable',
    unreachableHint: 'The dashboard reads live state only. Nothing is drawn while a node is down.',
    errorTitle: 'Node error',
    errorHint: 'An error is not a boundary decision. The session stops here.',
  },
} as const;
