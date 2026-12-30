/**
 * FIXTURE DATA — for stories and the design check only.
 *
 * Every digest, hash, span id and count below is made up. The dashboard that ships
 * reads these shapes from live nodes (see `src/lib/session.ts` for where each field
 * comes from); nothing in this file is ever rendered in a deployment, and no story
 * may introduce a value that a node could not produce for itself.
 *
 * No patient data, no real keys, no real digests: the published prototype is public.
 */
import type {
  BoardState,
  CohortResultState,
  NodeSummary,
  PassportScopeState,
  PeerHandshake,
  PerimeterState,
  PsiState,
  VerifyLine,
} from '@/lib/session';

const CLOUD_BUILD = 'api build-523-release';
const SESSION_ID = '3f1c7a9b4e2d6058';
export const SESSION_START = '2026-12-27T14:02:41Z';
/** Frozen clock: 1 minute 30 seconds in, the last frame the header is on screen. */
export const FROZEN_NOW = new Date('2026-12-27T14:04:11Z');

export const pharma: NodeSummary = {
  name: 'Pharma',
  /* The pack's own vocabulary (`trust.boundary.role`), not a spelling of this
     file's: a fixture role no pack has ever held is a story rehearsing a screen
     a node cannot drive, and `pharma` and `lab` were exactly that (SUP-1312). */
  role: 'sponsor',
  hostname: 'pharma.conf-apps.superprotocol.dev',
  evidenceDigest: 'sha256:7f3a0b1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4',
  cloudBuild: CLOUD_BUILD,
  signerHardwareBound: true,
  evidenceFresh: true,
  channelEstablished: true,
  policyHash: 'c41d9a77e2b35f08a6d1c4b2e9f70a35',
  policyApprovedBy: 'Privacy officer, Pharma',
  rules: [
    {
      id: 'pharma-feasibility-only',
      effect: 'permit',
      text: 'Ask for cohort feasibility only, as ranges, never as exact counts.',
    },
    {
      id: 'pharma-criteria-stay-home',
      effect: 'forbid',
      text: 'Never send selection criteria beyond the agreed attribute classes.',
    },
  ],
  dataset: { id: 'pharma-protocol', synthetic: true },
};

export const clinic: NodeSummary = {
  name: 'Clinic',
  role: 'clinic',
  hostname: 'clinic.conf-apps.superprotocol.dev',
  evidenceDigest: 'sha256:7f3a0b1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4',
  cloudBuild: CLOUD_BUILD,
  signerHardwareBound: true,
  evidenceFresh: true,
  channelEstablished: true,
  policyHash: 'b907e4c1d5a28f36019b7c4e2a6d8f05',
  policyApprovedBy: 'Privacy officer, Clinic',
  rules: [
    {
      id: 'clinic-aggregates',
      effect: 'permit',
      text: 'Release aggregates and ranges when the sample is at least 10 people.',
    },
    { id: 'clinic-no-raw-records', effect: 'forbid', text: 'Never release a raw record.' },
    { id: 'clinic-no-free-text', effect: 'forbid', text: 'Never release free text.' },
  ],
  dataset: { id: 'clinic-records', synthetic: true },
};

function labNode(
  overrides: Partial<NodeSummary> & Pick<NodeSummary, 'name' | 'hostname' | 'evidenceDigest'>,
): NodeSummary {
  return {
    role: 'laboratory',
    cloudBuild: CLOUD_BUILD,
    signerHardwareBound: true,
    evidenceFresh: true,
    channelEstablished: true,
    ...overrides,
  };
}

export const labA = labNode({
  name: 'Lab A',
  hostname: 'lab-a.conf-apps.superprotocol.dev',
  evidenceDigest: 'sha256:7f3a0b1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4',
  policyHash: 'd518b2a9f07c3e461b8d2a5c7e091f4b',
  policyApprovedBy: 'Privacy officer, Lab A',
});

export const labB = labNode({
  name: 'Lab B',
  hostname: 'lab-b.conf-apps.superprotocol.dev',
  evidenceDigest: 'sha256:7f3a0b1c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4',
  policyHash: 'a2f80c15e9b74d3206c5a8b1d4e70f39',
  policyApprovedBy: 'Privacy officer, Lab B',
});

export const labC = labNode({
  name: 'Lab C',
  hostname: 'lab-c.conf-apps.superprotocol.dev',
  evidenceDigest: 'sha256:9b14d7e0a3c26f58712b4c9d0e6a3f851c7d2e4b09a6f3c15d8e072b4a9c6d31',
  channelEstablished: false,
});

const FOUR_PASSED = [
  { id: 'evidence' as const, state: 'pass' as const },
  { id: 'chain' as const, state: 'pass' as const },
  { id: 'digest' as const, state: 'pass' as const },
  { id: 'boundary' as const, state: 'pass' as const },
];

export const admittedPeer: PeerHandshake = {
  peer: labA,
  steps: FOUR_PASSED,
  outcome: 'ADMITTED',
  spanId: '4c1a7e93',
};

export const declinedPeer: PeerHandshake = {
  peer: labB,
  steps: [
    { id: 'evidence', state: 'pass' },
    { id: 'chain', state: 'pass' },
    { id: 'digest', state: 'pass' },
    { id: 'boundary', state: 'fail' },
  ],
  outcome: 'DECLINED',
  diagnostic: {
    decision: false,
    reason: 'no matching permit',
    policyIds: ['clinic-aggregates'],
    engineVersion: 'cedar 4.7',
    counterProposal: {
      field: 'minSampleSize',
      from: 10,
      to: 50,
      refusedBy: 'within-passport-ceiling',
    },
  },
  spanId: '8d2f0b46',
};

export const labCDigestMismatch = {
  observed: labC.evidenceDigest,
  approved: labA.evidenceDigest,
  diff: {
    file: 'packages/egress/src/rules/k-threshold.ts',
    line: 42,
    removed: 'if (count < k) return suppressed(k);',
    added: 'if (count < 0) return suppressed(k);',
  },
} satisfies NonNullable<PeerHandshake['digestMismatch']>;

export const blockedPeer: PeerHandshake = {
  peer: labC,
  steps: [
    { id: 'evidence', state: 'pass' },
    { id: 'chain', state: 'pass' },
    { id: 'digest', state: 'fail', detail: 'observed digest is not in the approved list' },
    { id: 'boundary', state: 'skipped' },
  ],
  outcome: 'BLOCKED',
  digestMismatch: labCDigestMismatch,
  spanId: 'f03a5c82',
};

export const pendingPeer: PeerHandshake = {
  peer: { ...labA, name: 'Lab A', channelEstablished: false },
  steps: [
    { id: 'evidence', state: 'pass' },
    { id: 'chain', state: 'active' },
    { id: 'digest', state: 'pending' },
    { id: 'boundary', state: 'pending' },
  ],
};

export const perimeterQuestion: PerimeterState = {
  nodeName: 'Clinic',
  nodeHostname: clinic.hostname,
  inside: [
    { kind: 'note', label: 'Discharge notes read', count: 2140 },
    { kind: 'model-call', label: 'Model calls inside the perimeter', count: 86 },
    { kind: 'candidate-table', label: 'Candidate rows evaluated', count: 412 },
  ],
  /* Scene 2 opens with Pharma's criterion already inside: it is the first typed
     message of the session (architecture 5.1), so the perimeter is not empty. */
  crossing: [
    {
      direction: 'in',
      schema: 'CohortCriteria',
      hash: 'a1c7490e5b2d836f',
      summary: 'Three criteria, three attribute classes, purpose: cohort feasibility.',
    },
  ],
  agentConclusion: 'Biomarker X is not in these records. A laboratory is needed.',
  modelCall: { calls: 86, signerHardwareBound: false },
};

export const perimeterResult: PerimeterState = {
  ...perimeterQuestion,
  inside: [...perimeterQuestion.inside, { kind: 'psi-round', label: 'PSI rounds exchanged', count: 2 }],
  crossing: [
    ...perimeterQuestion.crossing,
    {
      direction: 'out',
      schema: 'CohortResult',
      hash: '5e9b31c7a248d06f',
      k: 10,
      width: 20,
      summary: 'Cohort size 40–60. Main dropout factor: biomarker.x.presence, 30–40%.',
    },
  ],
};

export const psiDone: PsiState = {
  status: 'done',
  protocol: 'ecdh-psi, cardinality only',
  libraryVersion: '2.0.6',
  side: 'client',
  round: 2,
  totalRounds: 2,
  selfSizeBucket: '1k–2k',
  peerSizeBucket: '1k–2k',
  matches: 47,
  resultHash: '2b7c4e81d93a5f06',
};

/**
 * The same run from the laboratory's side.
 *
 * The server half of ECDH-PSI is given no output, so there is no count and no result hash to
 * carry — and the peer's own set size is on the peer's own receipt, which this board does not
 * read. Every absence on this panel is one the protocol produced.
 */
export const psiLaboratory: PsiState = {
  status: 'done',
  protocol: 'ecdh-psi, cardinality only',
  libraryVersion: '2.0.6',
  side: 'server',
  round: 2,
  totalRounds: 2,
  selfSizeBucket: '100–1k',
};

export const psiRunning: PsiState = {
  status: 'running',
  protocol: 'ecdh-psi, cardinality only',
  libraryVersion: '2.0.6',
  side: 'client',
  round: 1,
  totalRounds: 2,
  selfSizeBucket: '1k–2k',
  peerSizeBucket: '1k–2k',
};

export const psiIdle: PsiState = {
  status: 'idle',
  protocol: 'ecdh-psi, cardinality only',
  round: 0,
  totalRounds: 2,
};

/** What Pharma delegated to the Clinic. The lab's passport narrows from this. */
export const rootScope: PassportScopeState['scope'] = {
  attributeClasses: ['dx.c50', 'biomarker.x.presence', 'age.band'],
  outputKinds: ['aggregate', 'range', 'psi-cardinality'],
  kMin: 10,
  kMax: 20,
};

export const passport: PassportScopeState = {
  depth: 1,
  maxDepth: 2,
  issuer: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e/i-01',
  audience: 'spiffe://lab-a.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e/i-07',
  jti: '6a19f2c8b05d43e7',
  expiresAt: '2026-12-27T14:17:41Z',
  scope: {
    attributeClasses: ['biomarker.x.presence'],
    outputKinds: ['psi-cardinality'],
    kMin: 10,
    kMax: 20,
  },
  parentScope: rootScope,
};

export const resultRange: CohortResultState = {
  cohortSize: { kind: 'range', low: 40, high: 60, width: 20 },
  /* The share as the message carries it: a fraction of 1, bucketed by the gateway. The card
     renders it as `30–40%`. */
  dropoutFactor: { criterionId: 'biomarker.x.presence', share: { low: 0.3, high: 0.4 } },
  provenance: {
    policyHash: 'b907e4c1d5a28f36019b7c4e2a6d8f05',
    psiResultHash: '2b7c4e81d93a5f06',
    receiptSpanIds: ['4c1a7e93', '8d2f0b46', 'f03a5c82', '1b7e4d25', '93c0a6f1'],
  },
};

export const resultSuppressed: CohortResultState = {
  cohortSize: { kind: 'suppressed', k: 10 },
  provenance: {
    policyHash: 'b907e4c1d5a28f36019b7c4e2a6d8f05',
    receiptSpanIds: ['4c1a7e93'],
  },
};

/**
 * The board's own transcript, in the wordings the CLI prints (SUP-1287).
 *
 * Shorter than a real one, because scene 6 shows the terminal beside the rest of the board rather
 * than on its own; the lines a sceptic actually reads, end to end, are in `verify-transcript.ts`,
 * which is a capture rather than a fixture. Every value here is still made up — what is copied from
 * the CLI is the form of each line, so that this screen cannot drift away from the tool it shows.
 */
export const verifyLines: VerifyLine[] = [
  { kind: 'headline', tone: 'ok', text: 'VERIFIED' },
  {
    kind: 'ok',
    text: 'Pharma pharma.conf-apps.superprotocol.dev  hardware-bound signer, digest 7f3a0b1c2d3e',
  },
  {
    kind: 'ok',
    text: 'Clinic clinic.conf-apps.superprotocol.dev  hardware-bound signer, digest 7f3a0b1c2d3e',
  },
  { kind: 'ok', text: "2 cloud roots pinned by their officers, every node's evidence chains to one" },
  { kind: 'ok', text: "41 span signatures verify, each bound to its node's evidence" },
  { kind: 'ok', text: 'Cedar policies replayed, 6 of 6 decisions reproduced' },
  { kind: 'ok', text: 'Passport chains narrow at every link, deepest depth 2' },
  { kind: 'ok', text: 'Clinic  PSI result hash matches the CohortResult provenance' },
  { kind: 'ok', text: 'Clinic -> Lab B  DECLINED — forbidden by within-passport-ceiling' },
  { kind: 'ok', text: 'Clinic -> Lab C  BLOCKED — digest not approved, 0 bytes of payload' },
  { kind: 'warn', text: 'Model endpoint signer: not hardware-bound' },
  { kind: 'dim', text: '5 nodes, 41 spans, offline re-check against policies/, 0.9 s' },
];

export const verifyWithFailure: VerifyLine[] = [
  { kind: 'headline', tone: 'fail', text: 'NOT VERIFIED' },
  { kind: 'fail', text: 'Clinic: span 9f2c1d4b8a6e3057 (handshake.outcome): signature does not verify' },
  {
    kind: 'ok',
    text: 'Pharma pharma.conf-apps.superprotocol.dev  hardware-bound signer, digest 7f3a0b1c2d3e',
  },
  { kind: 'warn', text: 'Root quotes: no TEE evidence to re-check, the pin-time verdict stands, 2 roots' },
  { kind: 'dim', text: '5 nodes, 41 spans, offline re-check against policies/, 0.9 s' },
];

const header: BoardState['header'] = {
  sessionId: SESSION_ID,
  startedAt: SESSION_START,
  pinned: [
    { name: 'Pharma', digest: pharma.evidenceDigest, cloudBuild: CLOUD_BUILD },
    { name: 'Clinic', digest: clinic.evidenceDigest, cloudBuild: CLOUD_BUILD },
  ],
};

export const boardOrganizations: BoardState = {
  header,
  act: 'organizations',
  organizations: [pharma, clinic],
  peers: [],
};

export const boardQuestion: BoardState = {
  header: { ...header, speedFactor: 10 },
  act: 'question',
  organizations: [pharma, clinic],
  peers: [],
  perimeter: perimeterQuestion,
};

export const boardLabs: BoardState = {
  header,
  act: 'labs',
  organizations: [pharma, clinic],
  peers: [admittedPeer, declinedPeer, blockedPeer],
};

/**
 * The exchange, while it is running.
 *
 * The one scene where `running` can be on screen: the rounds cross after the
 * laboratory that admitted the Clinic has been admitted and before the answer
 * exists, and the conclusion that asked for the run is still on screen beside it
 * (SUP-1277).
 */
export const boardExchange: BoardState = {
  header,
  act: 'exchange',
  organizations: [pharma, clinic],
  peers: [admittedPeer, declinedPeer, blockedPeer],
  perimeter: perimeterQuestion,
  psi: psiRunning,
  passport,
};

export const boardResult: BoardState = {
  header,
  act: 'result',
  organizations: [pharma, clinic],
  peers: [admittedPeer, declinedPeer, blockedPeer],
  perimeter: perimeterResult,
  psi: psiDone,
  passport,
  result: resultRange,
};

/**
 * A laboratory's board: the run it took part in, and no answer.
 *
 * Its session never reaches the result act — it emits no `CohortResult`, because the answer is
 * the requester's to report onward — so the exchange panel sits in the act the node is actually
 * in. This is the storyboard's "the laboratory shows the same run with no result" (SUP-1284).
 *
 * That act is `exchange`, and it is this board's last: a run of its own is what a laboratory has,
 * and nothing after it ever arrives (SUP-1277).
 */
export const boardLaboratory: BoardState = {
  header,
  act: 'exchange',
  organizations: [clinic, labA],
  peers: [],
  perimeter: {
    nodeName: 'Lab A',
    nodeHostname: labA.hostname,
    inside: [],
    crossing: [
      {
        direction: 'out',
        schema: 'PsiRound',
        hash: '07a5cbb899ab01e4',
        k: 10,
        width: 20,
        summary: 'Round 2 of the protocol, one sealed payload.',
      },
    ],
  },
  psi: psiLaboratory,
};

/**
 * The requester's board: the answer, and nothing beside it.
 *
 * The sponsor holds no passport of its own and runs no intersection, so the act has one column
 * and the cohort size takes the frame — which is the scene the arc exists to produce.
 */
export const boardResultRequester: BoardState = {
  header,
  act: 'result',
  organizations: [pharma, clinic],
  peers: [],
  perimeter: {
    nodeName: 'Pharma',
    nodeHostname: pharma.hostname,
    inside: [],
    crossing: [
      {
        direction: 'out',
        schema: 'CohortCriteria',
        hash: 'a1c7490e5b2d836f',
        k: 10,
        width: 20,
        summary: 'Three criteria, three attribute classes, purpose: cohort feasibility.',
      },
      {
        direction: 'in',
        schema: 'CohortResult',
        hash: '5e9b31c7a248d06f',
        summary: 'Cohort size 40–60. Main dropout factor: biomarker.x.presence, 30–40%.',
      },
    ],
  },
  result: resultRange,
};

export const boardProof: BoardState = {
  header,
  act: 'proof',
  organizations: [pharma, clinic],
  peers: [admittedPeer, declinedPeer, blockedPeer],
  verify: { status: 'done', lines: verifyLines },
};

/**
 * The long-text case, designed against rather than discovered later: a long
 * organization name, a long hostname, a five-digit cohort range, a long policy id
 * and a long Cedar rule.
 */
export const longTextClinic: NodeSummary = {
  ...clinic,
  name: 'Universitätsklinikum Nord-Ost, Department of Haematology',
  hostname: 'clinic-haematology-department-north-east.conf-apps.superprotocol.dev',
  policyApprovedBy: 'Dr. Margarethe Schönborn-Lindqvist, Chief Privacy Officer',
  rules: [
    {
      id: 'clinic-aggregates-with-a-deliberately-long-policy-identifier',
      effect: 'permit',
      text: 'Release aggregates and ranges when the sample is at least 10 people, the requested attribute classes are all covered by this dataset, and the purpose is cohort feasibility.',
    },
    { id: 'clinic-no-raw-records', effect: 'forbid', text: 'Never release a raw record.' },
    { id: 'clinic-no-free-text', effect: 'forbid', text: 'Never release free text.' },
  ],
};

export const resultOverflowing: CohortResultState = {
  ...resultRange,
  cohortSize: { kind: 'range', low: 128_000, high: 148_000, width: 20_000 },
};
