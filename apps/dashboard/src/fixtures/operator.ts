/**
 * FIXTURE DATA for the operator console (SUP-1389) — stories and the design
 * check only, never a deployment.
 *
 * The rules of `src/fixtures/session.ts` apply unchanged: every value is made
 * up, nothing here is a real digest, hash, token, subject or hostname, and no
 * story introduces a value a node could not produce itself. The people are
 * invented too, and that one matters more here than anywhere else in this
 * repository — a console under review is published at a **public URL**, and a
 * real name or a real e-mail in a screenshot is a leak with a design review
 * attached to it.
 */

import type { NodeFacts } from '@cohort-agent/schemas';
import type { DownloadRefusal } from '@/components/operator/OrganizationPage';
import type { SectionRefusal } from '@/components/operator/SettingsControl';
import { cedarDiffOf, draftOf, type SlotEdit } from '@/lib/boundary-draft';
import type {
  AgentSettings,
  ApprovedPeer,
  BoundaryGeneration,
  BoundaryPreview,
  Dataset,
  DraftSlot,
  EditableBy,
  Identity,
  OrganizationState,
  PeerEvidence,
  SessionTemplate,
  StandardFact,
  TrustGeneration,
} from '@/lib/operator';
import { boundarySlots, cedarSource } from './product';

export const PROVIDER = 'Clinic ID';

/* ---------------------------------------------------------------- identities */

export const officer: Identity = {
  name: 'M. Halvorsen',
  role: 'officer',
  provider: PROVIDER,
  subjectHash: '9f2b7c10a4d6e835b1c70f94d62a8e53',
  authenticatedMinutesAgo: 2,
  expiresInMinutes: 28,
};

export const operatorIdentity: Identity = {
  ...officer,
  name: 'J. Okonkwo',
  role: 'operator',
  subjectHash: '4c81e7b02d95a3f61b0d8c74e29f5a08',
};

export const viewer: Identity = {
  ...officer,
  name: 'A. Ferreira',
  role: 'viewer',
  subjectHash: '7a0d3e91c6b24f58a9e1d0b73c45f862',
};

/** The longest name and provider that still have to fit the header. */
export const longNameOfficer: Identity = {
  ...officer,
  name: 'Dr M.-A. Halvorsen-Lindqvist',
  provider: 'Universitetssykehuset identity provider',
};

/** Four minutes left: the banner that says a draft is not lost. */
export const expiringOfficer: Identity = { ...officer, expiresInMinutes: 4 };
/** Nothing left: the node will not accept a change under this token. */
export const expiredOfficer: Identity = { ...officer, expiresInMinutes: 0 };
/** Signed in half an hour ago: the node wants a fresh authentication first. */
export const staleAuthOfficer: Identity = { ...officer, authenticatedMinutesAgo: 34 };

/* ------------------------------------------------------------------ boundary */

/**
 * How each slot of the sentence is edited (SUP-1400).
 *
 * Two of the six, which is what the node's documents support: the attribute
 * classes are chosen from the catalogue the officer's signed entity set declares,
 * and the smallest group is typed — no document bounds it, so a list of round
 * numbers here would be a constraint the boundary does not have. The two output
 * kinds carry their own id as their value and the two `forbid` slots carry a
 * context attribute, so neither has anything to choose between.
 */
export const slotEdits: Record<string, SlotEdit> = {
  classes: { choices: ['diagnosis', 'biomarker', 'demographics', 'medication'], list: true },
  minimum: { number: true },
};

/** The sentence as the clinic is running it, with nothing changed. */
export const draftUnchanged: DraftSlot[] = draftOf(boundarySlots, {}, slotEdits);

/** The same sentence with the one change this concept walks through. */
export const draftChanged: DraftSlot[] = draftOf(boundarySlots, { minimum: '25' }, slotEdits);

/** Two slots moved at once, which is what the change line has to fit. */
export const draftTwoChanges: DraftSlot[] = draftOf(
  boundarySlots,
  { minimum: '25', classes: 'diagnosis, biomarker' },
  slotEdits,
);

export const HASH_NOW = 'b907e4c1d5a28f36019b7c4e2a6d8f05';
export const HASH_NEXT = '4d11a7f0c38e526b9a0cf1d74e82b3a6';

/**
 * The set the node compiled out of that one change.
 *
 * Produced by replacing the floor in the clinic's committed file, which is what
 * the compiler does to it: raising the smallest group by one word rewrites a line
 * inside **two** different rules, because running the matching protocol is a
 * decision of its own (SUP-1274). It is the whole argument for showing the Cedar
 * beside the sentence — a console that showed only the sentence would be asking
 * an officer to apply a diff they were never shown.
 */
const compiledCedar = cedarSource.replaceAll('>= 10', '>= 25').replaceAll('at least 10 people', 'at least 25 people');

export const preview: BoundaryPreview = {
  lines: cedarDiffOf(cedarSource, compiledCedar),
  hashNow: HASH_NOW,
  hashNext: HASH_NEXT,
  validation: 'ok',
  /* What the node says applying this would close (ADR-010 appendix). */
  wouldClose: { agreements: 2, sessions: 1 },
};

/**
 * The two rules whose reading still names the floor this draft moved.
 *
 * Pre-filled from the set in force and marked `stale`, which is what puts the
 * field on screen: the node will not write a reading, so a change that leaves a
 * summary naming the old value leaves it to the officer to say what the rule now
 * reads as (ADR-010 §2.2).
 */
export const staleSummaries: readonly { id: string; text: string; stale?: boolean }[] = [
  {
    id: 'clinic-aggregates',
    text: 'Aggregate and range answers about declared classes, for groups of at least 10 people.',
    stale: true,
  },
  {
    id: 'clinic-psi-run',
    text: 'Private set intersection over declared classes, for groups of at least 10 people.',
    stale: true,
  },
  { id: 'clinic-no-raw-records', text: 'Raw records never leave this perimeter.' },
  { id: 'clinic-no-free-text', text: 'Free text never leaves this perimeter.' },
  { id: 'within-passport-ceiling', text: 'Never act above the ceiling a passport granted.' },
  { id: 'within-passport-floor', text: 'Never act below the floor a passport granted.' },
];

/** The same preview on a node where nothing is agreed and nothing is running. */
export const previewQuiet: BoundaryPreview = { ...preview, wouldClose: { agreements: 0, sessions: 0 } };

/**
 * The preview of a draft that has moved nothing.
 *
 * It exists because the `Draft` frame used to pair "Nothing has moved yet" with
 * an aside showing four added and four removed lines — the preview of a
 * *different* draft, carried over because there was only one preview fixture.
 * The node compiles whatever is in the sentence, so a sentence nobody has
 * touched compiles to the set already running, and the aside says so.
 */
export const previewUnchanged: BoundaryPreview = {
  lines: cedarDiffOf(cedarSource, cedarSource),
  hashNow: HASH_NOW,
  hashNext: HASH_NOW,
  validation: 'ok',
};

/** The same draft, refused by the schema check. No hash, because there is none. */
export const previewInvalid: BoundaryPreview = {
  lines: cedarDiffOf(cedarSource, compiledCedar),
  hashNow: HASH_NOW,
  validation: 'failed',
  validationMessage:
    'validation error on policy `clinic-aggregates`: attribute `minSampleSize` for entity type `Cohort::Dataset` not found in the schema\n  --> boundary.cedar:21:3\n   |\n21 |   context.minSampleSize >= 25 &&\n   |   ^^^^^^^^^^^^^^^^^^^^^',
};

/** The applied set, as the node serves it: one entry per file it signed. */
export const policyFiles = [{ file: 'boundary.cedar', text: cedarSource }];

/** The same set with the draft's change in it, for the advanced editor. */
export const compiledFiles = [{ file: 'boundary.cedar', text: compiledCedar }];

export const cedarText = cedarSource;

/**
 * The change history, read from `boundary.applied` receipts, newest first.
 *
 * Generation 0 is the pack's: nobody applied it through a console, so it has no
 * actor, no issuer and no previous hash, and the row says `From the pack`.
 */
export const generations: BoundaryGeneration[] = [
  {
    generation: 4,
    hash: HASH_NOW,
    previousHash: '77c0b1e9a4d35f82610c9b7d4e2a8f31',
    who: 'M. Halvorsen',
    role: 'officer',
    issuer: PROVIDER,
    when: '27 Dec 2026, 09:14 UTC',
    moved: 'kind of answer aggregate → aggregate, range',
    receiptSpanId: '0f2a91c4',
    current: true,
  },
  {
    generation: 3,
    hash: '77c0b1e9a4d35f82610c9b7d4e2a8f31',
    previousHash: '2b6d4af018c73e95a2f10d8b6c4e7a09',
    who: 'M. Halvorsen',
    role: 'officer',
    issuer: PROVIDER,
    when: '19 Dec 2026, 16:02 UTC',
    moved: 'attribute classes diagnosis, biomarker → diagnosis, biomarker, demographics',
    receiptSpanId: '0c8714b2',
  },
  {
    generation: 2,
    hash: '2b6d4af018c73e95a2f10d8b6c4e7a09',
    previousHash: 'e4a7c2b91f0d6835a4c7e1b920d5f863',
    who: 'K. Devi',
    role: 'officer',
    issuer: PROVIDER,
    when: '11 Dec 2026, 11:47 UTC',
    moved: 'smallest group 5 → 10',
    receiptSpanId: '0a4432e7',
  },
  {
    generation: 1,
    hash: 'e4a7c2b91f0d6835a4c7e1b920d5f863',
    previousHash: 'c1b84e2079a6d3f5b0c7a1e94d82f630',
    who: 'K. Devi',
    role: 'officer',
    issuer: PROVIDER,
    when: '04 Dec 2026, 08:31 UTC',
    moved: 'raw records never left; free text added to the same rule',
    receiptSpanId: '0911074a',
  },
  {
    generation: 0,
    hash: 'c1b84e2079a6d3f5b0c7a1e94d82f630',
    who: 'c1b84e2079a6',
    role: 'officer',
    when: '02 Dec 2026, 07:02 UTC',
    moved: 'the boundary this deployment started from',
    anchored: true,
  },
];

/* --------------------------------------------------------------------- peers */

/**
 * What the node reported about a host nobody has approved yet.
 *
 * `checks` is four verdicts in protocol order, as `POST …/peers/inspect` serves
 * them, and the two `pending` ones are not a gap in the fixture: nothing is
 * approved until this organization approves it, and whether both rules agree is
 * decided between two enclaves at the handshake.
 */
export const fetchedPeer: PeerEvidence = {
  hostname: 'lab-d.conf-apps.superprotocol.dev',
  cloud: 'swarm-eu-west',
  cloudBuild: 'api-6d36444',
  approved: false,
  approvedDigests: [],
  checks: ['pass', 'pass', 'pending', 'pending'],
  details: {},
  observedDigest: '5a1c7e30b9d24f86c0b7a3e1d82f4059c6b7d8e9f0a1b2c3d4e5f60718293a4b',
  tlsFingerprint: 'sha256/Nt9Kz1Qy7Xb3Wc5Vd8Ef0Gh2Ij4Kl6Mn8Op0Qr2St4',
  root: 'pinned',
  rootName: 'CN=swarm-eu-west-root',
  rootFingerprint: 'sha256/Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv1Wx2Yz3Ab4',
  hardwareBound: true,
  bundleIssuedAt: '2026-12-20T09:14:00.000Z',
  keys: [
    { use: 'identity', kid: 'f10c7a2e93b4d85601af7c2e94d8b350' },
    { use: 'receipt', kid: '8b3d1f90a6c27e45b0d9f3a1c82e4076' },
    { use: 'signing', kid: '2e7c4a81b9d36f05a8c1e4b7d20f9635' },
  ],
  spiffeId: 'spiffe://cohort.superprotocol.dev/organization/lab-d/agent',
};

/** A host the same organization already approves a version of. */
export const approvedEvidence: PeerEvidence = {
  ...fetchedPeer,
  hostname: 'lab-a.conf-apps.superprotocol.dev',
  approved: true,
  approvedDigests: ['7c2a9e10b8d35f74c9a0e6b1d42f8035a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3'],
  observedDigest: '7c2a9e10b8d35f74c9a0e6b1d42f8035a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
  checks: ['pass', 'pass', 'pass', 'pending'],
  listingVersion: 'v0.2.1',
};

/** The same host, with evidence older than the maximum age the node allows. */
export const stalePeer: PeerEvidence = {
  ...fetchedPeer,
  checks: ['fail', 'pending', 'pending', 'pending'],
  details: {
    evidence:
      'lab-d.conf-apps.superprotocol.dev published its evidence 9 days ago, and this organization accepts evidence no older than 7 days',
  },
  observedDigest: undefined,
  /* The verification stopped at the first check, so nothing was established
     about the root and the card says nothing about it. */
  root: 'unknown',
  rootName: undefined,
  rootFingerprint: undefined,
  keys: [],
  spiffeId: undefined,
};

/** A host on a cloud whose root nobody has pinned: not approvable here. */
export const unpinnedPeer: PeerEvidence = {
  ...fetchedPeer,
  hostname: 'lab-e.conf-apps.superprotocol.dev',
  cloud: 'swarm-ap-south',
  checks: ['pass', 'fail', 'pending', 'pending'],
  details: {
    chain:
      'this organization pins no attestation root for swarm-ap-south, so nothing served by lab-e.conf-apps.superprotocol.dev could be verified; import a root for that cloud first',
  },
  root: 'missing',
  rootName: undefined,
  rootFingerprint: undefined,
  observedDigest: undefined,
};

export const approvedPeers: ApprovedPeer[] = [
  {
    name: 'Sponsor',
    organization: 'pharma',
    hostname: 'pharma.conf-apps.superprotocol.dev',
    cloud: 'swarm-eu-west',
    cloudBuild: 'api-6d36444',
    versions: ['3f8b1d20a7c64e95b0d8c2f1e73a4068b5c6d7e8f9a0b1c2d3e4f5061728394a'],
    source: 'pack',
    approvedBy: 'M. Halvorsen',
    approvedWhen: '19 Dec 2026, 11:04 UTC',
    receiptSpanId: '0c8714b2',
    /* What is open with this peer right now — what a revoke would close. */
    open: { agreements: 2, sessions: 1 },
    observedDigest: '3f8b1d20a7c64e95b0d8c2f1e73a4068b5c6d7e8f9a0b1c2d3e4f5061728394a',
  },
  {
    name: 'Lab A',
    organization: 'lab-a',
    hostname: 'lab-a.conf-apps.superprotocol.dev',
    cloud: 'swarm-eu-west',
    cloudBuild: 'api-6d36444',
    /* Two builds approved for one host, which a pack written across a cloud move
       has to say — and which is why the screen lists versions rather than one. */
    versions: [
      '7c2a9e10b8d35f74c9a0e6b1d42f8035a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
      '0d5f8b21c7a93e46b1c8d0a2e53f7049b6a7c8d9e0f1a2b3c4d5e6f708192a3b',
    ],
    source: 'applied',
    approvedBy: 'M. Halvorsen',
    approvedWhen: '19 Dec 2026, 11:06 UTC',
    receiptSpanId: '0c8714b3',
    open: { agreements: 0, sessions: 0 },
  },
  {
    name: 'Lab B',
    organization: 'lab-b',
    hostname: 'lab-b.conf-apps.superprotocol.dev',
    cloud: 'swarm-us-east',
    cloudBuild: 'api-7a1f003',
    /* A peer whose every version an officer withdrew: still a peer, with nothing
       approved against it, which is what the next handshake is BLOCKED at the
       digest stage for (ADR-010 §4.2). */
    versions: [],
    source: 'pack',
    open: { agreements: 0, sessions: 0 },
    observedDigest: '1e9d7c40a2b68f35c0d9a7e3b51f4082d6c7b8a9e0f1d2c3b4a5968778695a4b',
  },
];

/** The trust chain behind them, newest first, as the history table reads it. */
export const trustGenerations: TrustGeneration[] = [
  {
    generation: 3,
    hash: 'sha256/Qr2St4Uv6Wx8Yz0Ab2Cd4Ef6Gh8Ij0Kl2Mn4Op6Qr8',
    previousHash: 'sha256/Kl6Mn8Op0Qr2St4Uv6Wx8Yz0Ab2Cd4Ef6Gh8Ij0Kl2',
    who: 'M. Halvorsen',
    role: 'officer',
    when: '19 Dec 2026, 11:06 UTC',
    moved: 'revoked 1e9d7c40a2b6 of Lab B',
    reason: 'Laboratory B is re-publishing under the new cloud build',
    receiptSpanId: '0c8714b4',
    current: true,
  },
  {
    generation: 2,
    hash: 'sha256/Kl6Mn8Op0Qr2St4Uv6Wx8Yz0Ab2Cd4Ef6Gh8Ij0Kl2',
    previousHash: 'sha256/Ef6Gh8Ij0Kl2Mn4Op6Qr8St0Uv2Wx4Yz6Ab8Cd0Ef2',
    who: 'M. Halvorsen',
    role: 'officer',
    when: '19 Dec 2026, 11:04 UTC',
    moved: 'added Lab A · approved 7c2a9e10b8d3 for lab-a.conf-apps.superprotocol.dev',
    reason: 'Laboratory A joined the cohort and published its first build',
    receiptSpanId: '0c8714b3',
  },
  {
    generation: 1,
    hash: 'sha256/Ef6Gh8Ij0Kl2Mn4Op6Qr8St0Uv2Wx4Yz6Ab8Cd0Ef2',
    previousHash: 'sha256/Cd4Ef6Gh8Ij0Kl2Mn4Op6Qr8St0Uv2Wx4Yz6Ab8Cd0',
    who: 'M. Halvorsen',
    role: 'officer',
    when: '18 Dec 2026, 16:20 UTC',
    moved: 'pinned the root of swarm-us-east',
    reason: 'the root of swarm-us-east was pinned with the command-line tool',
    receiptSpanId: '0c8714b1',
  },
  {
    generation: 0,
    hash: 'sha256/Cd4Ef6Gh8Ij0Kl2Mn4Op6Qr8St0Uv2Wx4Yz6Ab8Cd0',
    when: '02 Dec 2026, 07:02 UTC',
    moved: 'the section the officer signed',
    anchored: true,
  },
];

/* ------------------------------------------------------------------ sessions */

export const sessionTemplate: SessionTemplate = {
  outputKind: 'aggregate',
  outputKinds: ['aggregate', 'range', 'psi-cardinality'],
  classes: [
    { id: 'diagnosis', selected: true, declared: true },
    { id: 'biomarker', selected: true, declared: true },
    { id: 'demographics', selected: false, declared: true },
    { id: 'medication', selected: false, declared: false },
  ],
  minimum: 10,
  kMin: 10,
  kMax: 50,
  peers: [
    { name: 'Lab A', organization: 'lab-a', selected: true, approved: true },
    { name: 'Lab B', organization: 'lab-b', selected: true, approved: true },
    { name: 'Lab D', organization: 'lab-d', selected: false, approved: false },
  ],
  /* The three shapes a criterion takes on this screen: members of a closed
     domain, a range the brief states and the form does not rewrite, and an id the
     published vocabulary no longer names — which cannot be asked at all. */
  criteria: [
    {
      id: 'dx.primary',
      op: 'eq',
      selected: true,
      named: true,
      value: 'c50',
      values: [
        { value: 'c50', selected: true },
        { value: 'c34', selected: false },
        { value: 'c18', selected: false },
        { value: 'c61', selected: false },
      ],
    },
    {
      id: 'age.band',
      op: 'in',
      selected: true,
      named: true,
      value: ['45-54', '55-64'],
      values: [
        { value: '35-44', selected: false },
        { value: '45-54', selected: true },
        { value: '55-64', selected: true },
        { value: '65-74', selected: false },
      ],
    },
    {
      id: 'enrolment.window',
      op: 'between',
      selected: true,
      named: false,
      value: { low: 2026, high: 2027 },
      values: [],
      literal: '2026–2027',
    },
  ],
};

export const agentSettings: AgentSettings = {
  endpoint: {
    hostname: 'model.clinic.conf-apps.superprotocol.dev',
    cloud: 'eu-west',
    cloudBuild: 'router',
    basePath: '/v1',
    model: 'llama-3.1-8b-instruct',
  },
  sampling: { temperature: '0', topP: '1', seed: '7', maxOutputTokens: '2048' },
};

/** A laboratory's pack: no model dependency, so neither half exists. */
export const noModelSettings: AgentSettings = {};

/** `editableBy`, as the node serves it for a deployment that applies changes. */
export const editableBy: EditableBy = {
  organization: 'officer',
  'model.endpoint': 'officer',
  'model.sampling': 'operator',
  'data.source': 'operator',
  'identity.provider': 'officer',
};

/**
 * A section the node stopped describing — the "uncheckable field" state.
 *
 * `editableBy` is a partial record on purpose: a section missing from it is one
 * nothing on this surface may change, and the screen draws no control at any
 * role. Not a theoretical state — it is exactly what a future appendix taking a
 * section back would look like, and the screen has to be the page without the
 * control on it rather than a button the node answers 403 to.
 */
export const editableByWithoutSampling: EditableBy = {
  organization: 'officer',
  'model.endpoint': 'officer',
  'data.source': 'operator',
  'identity.provider': 'officer',
};

/** What a 422 on the model endpoint looks like, with the node's own sentence. */
export const uncheckableCloud: SectionRefusal = {
  kind: 'uncheckable',
  field: 'model.cloud',
  reason: 'this organization pins no cloud root for us-central, so an endpoint there could not be verified',
};

/**
 * What a 422 on the identity provider looks like.
 *
 * The one apply that can take the organization's own console away from it: the
 * node fetches the discovery document and its key set before anything is in force
 * precisely so this is a refusal at apply time and not a locked-out deployment
 * (ADR-010 §1.2, §3.4).
 */
export const uncheckableIssuer: SectionRefusal = {
  kind: 'uncheckable',
  field: 'identityProvider.issuer',
  reason:
    'https://id.clinic.conf-apps.superprotocol.dev/realms/clnic/.well-known/openid-configuration could not be read, so this issuer cannot be applied: fetch failed',
};

/** What a 403 `stale-auth` looks like: the node answered, and nothing landed. */
export const staleAuthRefusal: SectionRefusal = { kind: 'stale-auth' };

/**
 * What a 422 on an imported archive looks like (ADR-010 §3.7, SUP-1429).
 *
 * `field: officer` is the one refusal of this route every reader is owed in
 * words: an archive whose generation 0 another officer signed is refused by
 * design, because changing officers is a re-signed pack and not an import. *It
 * does not import* would be useless beside the node's own sentence.
 */
export const archiveAnotherOfficer: SectionRefusal = {
  kind: 'uncheckable',
  field: 'officer',
  reason:
    'generation 0 of this archive does not verify against the officer key of the pack this node runs with; moving an organization to a different officer is a re-signed pack and not an import',
};

/**
 * The three answers a refused **download** comes back as (SUP-1447).
 *
 * `exportUnserved` is SUP-1445 as QA measured it on listing `0.2.2`: the node
 * answered the private half 500 with `Internal server error` on it, the browser
 * followed the link into nothing, and the officer clicked and nothing happened.
 * The sentence is thin because the node's was thin — which is the point of
 * printing the code beside it.
 */
export const exportUnserved: DownloadRefusal = { kind: 'unserved', http: 500, reason: 'Internal server error' };

/**
 * The relay answered and the node did not: `readArchive`'s own 503.
 *
 * A code with no sentence under it, because there was none to relay — the third
 * shape the answer takes, and the one that proves the eyebrow reads *the answer*
 * rather than *the node answered* (CTO review).
 */
export const exportNodeSilent: DownloadRefusal = { kind: 'unserved', http: 503 };

/**
 * The relay did not answer at all, which is this container and not the node.
 *
 * No code and no sentence of the node's, so the panel says whose silence it is
 * rather than putting this screen's own in the node's mouth.
 */
export const exportUnreachable: DownloadRefusal = { kind: 'unserved' };

/** The ten minutes crossed between the screen being drawn and the button pressed. */
export const exportStaleAuth: DownloadRefusal = { kind: 'stale-auth' };

/** The role claim changed under an open screen: the node accepted it and refused the file. */
export const exportForbidden: DownloadRefusal = { kind: 'forbidden', requiredRole: 'officer' };

/** What a 422 on the data source looks like. */
export const uncheckableDataset: SectionRefusal = {
  kind: 'uncheckable',
  field: 'datasetId',
  reason: 'the signed entity set declares no Cohort::Dataset "clinic-records-2025"; widening it is a boundary change',
};

/* --------------------------------------------------------------- the records */

export const RECORDS_SERVER = 'http://records.clinic.svc.cluster.local:8080/mcp';

export const datasets: Dataset[] = [
  {
    datasetId: 'clinic-records',
    declaredInBoundary: true,
    attributeClasses: ['age.band', 'biomarker.x.presence', 'dx.c50'],
    synthetic: true,
    noteCount: 120,
    bound: true,
  },
  {
    datasetId: 'clinic-records-2025',
    declaredInBoundary: false,
    attributeClasses: ['age.band', 'dx.c50', 'medication.class'],
    synthetic: true,
    noteCount: 86,
  },
];

/**
 * Laboratory A, which is the state all three laboratories ship in (SUP-1425).
 *
 * Its records server lists the image's note corpus — `clinic-records`, the same
 * corpus in every role's container — and its own dataset is a pseudonymous
 * identifier set that MCP does not list and the PSI party reads. `lab-a-aliquots`
 * is the third state: declared by the officer and held by neither reader.
 */
export const laboratoryDatasets: Dataset[] = [
  {
    datasetId: 'clinic-records',
    declaredInBoundary: true,
    attributeClasses: ['age.band', 'biomarker.x.presence', 'dx.c50'],
    synthetic: true,
    noteCount: 120,
  },
  {
    datasetId: 'lab-a-aliquots',
    declaredInBoundary: true,
    attributeClasses: ['lab-a.aliquot.state'],
    synthetic: true,
  },
  {
    datasetId: 'lab-a-assays',
    declaredInBoundary: true,
    attributeClasses: ['lab-a.assay.result'],
    synthetic: true,
    identifierCount: 900,
    bound: true,
  },
];

/** What this Pod's records server says it is (`GET …/facts`, the `mcp` row). */
export const recordsServer = {
  name: 'cohort-agent-records',
  version: '0.1.0',
  tools: ['records.listDatasets', 'records.count', 'records.range'],
};

/** The same source, bound to a dataset the records server reports as real. */
export const realDatasets: Dataset[] = datasets.map((dataset) =>
  dataset.bound === true ? { ...dataset, synthetic: false } : dataset,
);

/* ---------------------------------------------------------- the organization */

export const organization: OrganizationState = {
  displayName: 'Clinic',
  provider: {
    name: PROVIDER,
    issuer: 'https://id.clinic.conf-apps.superprotocol.dev/realms/clinic',
    clientId: 'cohort-console',
    roleClaim: '/realm_access/roles',
    evidenceDigest: 'sha256:2d7f1a90c4b63e85a0d7c1b94e82f3605a6b7c8d9e0f1a2b3c4d5e6f70819a2b',
    adminHref: 'https://id.clinic.conf-apps.superprotocol.dev/admin/clinic/console/',
  },
  officers: [
    { subjectHash: '9f2b7c10a4d6e835b1c70f94d62a8e53', name: 'M. Halvorsen' },
    { subjectHash: '3a1f6d08b2c54e97a0b6d1c84f29e357', name: 'K. Devi' },
    // The honest third row: a hash the private store has no name for, which is a
    // restore, or a state volume this process did not write.
    { subjectHash: 'c84f29e3573a1f6d08b2c54e97a0b6d1' },
  ],
  fourEyes: false,
  export: { schedule: 'weekly', includePrivate: false },
  key: { kid: '0d7e2a91c3b85f46a0c7e1b9d24f8350', since: '02 Dec 2026' },
  retiredKeys: [{ kid: 'a91c3b85f460d7e20c7e1b9d24f83506', retired: '19 Dec 2026' }],
  generation: 4,
};

/** The organization this node started with: one key, no succession behind it. */
export const organizationAnchored: OrganizationState = {
  ...organization,
  officers: [],
  key: { kid: '0d7e2a91c3b85f46a0c7e1b9d24f8350' },
  retiredKeys: [],
  export: { schedule: 'off', includePrivate: false },
  generation: 0,
};

/**
 * The same organization with the identity provider's own version not pinned.
 *
 * `evidenceDigest` is *dropped* rather than set to `undefined`: the screen reads
 * the absence of the key, and `exactOptionalPropertyTypes` is what keeps "absent"
 * and "present and undefined" from being the same thing on this surface.
 */
export const organizationUnpinned: OrganizationState = {
  ...organization,
  provider: {
    name: PROVIDER,
    issuer: organization.provider?.issuer ?? '',
    clientId: organization.provider?.clientId ?? '',
    roleClaim: organization.provider?.roleClaim ?? '',
  },
};

/** A deployment whose pack names no identity provider: no door, no applied state. */
export const organizationNoProvider: OrganizationState = (({ provider: _dropped, ...rest }) => rest)(organization);

/* ----------------------------------------------------------------- standards */

/**
 * What `GET /internal/console/facts` serves for the clinic (ADR-010 §9).
 *
 * The library versions are the ones this repository actually pins — a made-up
 * version number in a table about honesty would be a poor joke — and every
 * identifier, hash and count is invented, as every fixture value here is.
 */
export const standardFacts: StandardFact[] = [
  {
    id: 'mcp',
    facts: ['records-mcp', '@modelcontextprotocol/sdk 1.32.3', '4 tools'],
    href: '/console/sources',
    where: 'sources',
  },
  {
    id: 'a2a',
    facts: ['@a2a-js/sdk 1.3.0', '4 message schemas on the Agent Card'],
    href: '/sessions',
    where: 'sessions',
  },
  {
    id: 'spiffe',
    facts: ['spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e/i-01'],
    href: '/console/passports',
    where: 'passports',
  },
  {
    id: 'oauth',
    facts: ['Task-bound JWT, holder-of-key', 'id.clinic.conf-apps.superprotocol.dev/realms/clinic'],
    href: '/console/settings',
    where: 'settings',
  },
  {
    id: 'cedar',
    facts: ['@cedar-policy/cedar-wasm 4.16.0', `meaning hash ${HASH_NOW.slice(0, 8)}`, 'generation 4'],
    href: '/console',
    where: 'boundary',
  },
  { id: 'guardrails', facts: ['NeMo Guardrails 0.19.1', 'config 5c1ab83f'], href: '/sessions', where: 'sessions' },
  {
    id: 'rats',
    facts: ['tdx-azure', 'evidence 7f3a0b1c2d3e', 'last observed by pharma.conf-apps.superprotocol.dev, 2 h ago'],
    href: '/console/peers',
    where: 'peers',
  },
  {
    id: 'otel',
    facts: ['@opentelemetry/sdk-trace-base 2.0.0', 'receipt key 0d7e2a91', '412 receipts'],
    href: '/receipts',
    where: 'receipts',
  },
];

/**
 * What `GET /internal/console/facts` actually puts on the wire (SUP-1387).
 *
 * The same clinic as `standardFacts` above, one layer earlier: this is the node's
 * own document, and the shipped page draws it through `standardFactsOf` — the
 * projection that turns `tools: [...]` into `3 tools` and decides which rows have
 * a screen to link to in this release. The fixture above is the design's own
 * eight-link frame; this one is what a person opens, and the two stories stand
 * beside each other on purpose.
 *
 * Invented like every value here, with two exceptions that would be a poor joke
 * anywhere else: the library versions are the ones this repository pins, and the
 * tool names are the three `records-mcp` actually advertises.
 */
export const servedFacts: NodeFacts = {
  version: '1',
  observedAt: '2026-12-31T14:09:00.000Z',
  standards: {
    cedar: {
      engineVersion: '4.16.0',
      languageVersion: '4.7',
      policyHash: `sha256/${HASH_NOW}${'b'.repeat(43 - HASH_NOW.length)}`,
    },
    rats: {
      evidenceDigest: '7f3a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a',
      cloud: 'recording-cloud-2',
      cloudBuild: 'api-6d36444',
      lastObservedBy: { hostname: 'pharma.conf-apps.superprotocol.dev', at: '2026-12-31T12:09:00.000Z' },
    },
    oauth: {
      profile: 'task-bound-jwt-holder-of-key',
      specification: 'draft-ietf-wimse-workload-creds-02',
      issuer: 'https://id.clinic.conf-apps.superprotocol.dev/realms/clinic',
      clientId: 'cohort-agent',
    },
    otel: { sdkVersion: '2.12.0', receiptKeyKid: '0d7e2a91f4c85b36', receipts: 412 },
    mcp: {
      server: 'cohort-agent-records',
      serverVersion: '0.1.0',
      sdkVersion: '1.32.3',
      tools: ['search_notes', 'read_note', 'list_cohort_candidates'],
    },
    a2a: {
      sdkVersion: '1.3.0',
      protocolVersion: '0.3.0',
      agentCardUrl: 'https://clinic.conf-apps.superprotocol.dev/.well-known/agent-card.json',
      schemas: ['CohortCriteria', 'LabRequest', 'PsiRound', 'CohortResult'],
    },
    spiffe: {
      spiffeId: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/7f3a0b1c2d3e',
      instance: 'i-01',
    },
    /* The clinic's pack names no rails, like every deployment today: the row says
       so and shows no version, which is the row that makes the other seven worth
       reading. */
    guardrails: null,
  },
};

/** A laboratory: its pack names no model, so the node serves no guardrails fact. */
export const standardFactsNoModel: StandardFact[] = standardFacts.map((fact) =>
  fact.id === 'guardrails' ? { id: fact.id, facts: null } : fact,
);

/** The three figures the Overview opens with, as the node serves them. */
export const deploymentFigures = { generation: '4', peers: '3', sessions: '12' };
