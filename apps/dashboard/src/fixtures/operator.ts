/**
 * FIXTURE DATA for the operator console concept (SUP-1377) — stories and the
 * design check only, never a deployment.
 *
 * The rules of `src/fixtures/session.ts` apply unchanged: every value is made
 * up, nothing here is a real digest, hash, token, subject or hostname, and no
 * story introduces a value a node could not produce itself. The people are
 * invented too — a console under review is published at a public URL, and a real
 * name in a screenshot is a leak with a design review attached to it.
 */

import type {
  ApprovedPeer,
  BoundaryPreview,
  BoundaryVersion,
  DataSource,
  DraftSlot,
  Identity,
  OrganizationState,
  PeerEvidence,
  SessionParameters,
  StandardFact,
} from '@/lib/operator';

export const PROVIDER = 'Clinic ID';

/**
 * The nav of a deployment that serves every page.
 *
 * One map for every story, because the nav does not change with the role or the
 * page and the frames have to show that: a shell drawn from a different map per
 * story made the nav look like it moved (CTO review, 2026-12-31).
 */
export const consoleHrefs = {
  home: '/',
  overview: '/console/overview',
  boundary: '/console',
  versions: '/console/versions',
  peers: '/console/peers',
  sources: '/console/sources',
  settings: '/console/settings',
  sessions: '/sessions',
  receipts: '/receipts',
  passports: '/console/passports',
} as const;

/** What the node counts as open while a change is being reviewed. */
export const impact = { agreements: 2, sessions: 1 };
/** A quiet node: nothing agreed, nothing running. */
export const impactNone = { agreements: 0, sessions: 0 };

export const officer: Identity = { name: 'M. Halvorsen', role: 'officer', provider: PROVIDER };
export const operatorIdentity: Identity = { name: 'J. Okonkwo', role: 'operator', provider: PROVIDER };
export const viewer: Identity = { name: 'A. Ferreira', role: 'viewer', provider: PROVIDER };
/** The longest name and provider that still have to fit the header. */
export const longNameOfficer: Identity = {
  name: 'Dr M.-A. Halvorsen-Lindqvist',
  role: 'officer',
  provider: 'Universitetssykehuset identity provider',
};

/**
 * The sentence as the clinic is running it, with the values each slot may take.
 *
 * `choices` are the values the *policy template* defines, which is the whole of
 * what an edit can be: anything outside them is a new template an officer writes
 * and signs as a file, not a choice a console can offer.
 */
export const draftSlots: DraftSlot[] = [
  { id: 'aggregate', value: 'aggregate', effect: 'permit', source: 'clinic-aggregates', choices: ['aggregate'] },
  { id: 'range', value: 'range', effect: 'permit', source: 'clinic-aggregates', choices: ['range', 'count'] },
  {
    id: 'classes',
    value: 'diagnosis, biomarker, demographics',
    effect: 'permit',
    source: 'clinic-aggregates',
    choices: ['diagnosis', 'biomarker', 'demographics', 'medication'],
  },
  {
    id: 'minimum',
    value: '10',
    effect: 'permit',
    source: 'clinic-aggregates',
    choices: ['5', '10', '25', '50', '100'],
  },
  { id: 'raw', value: 'Raw records', effect: 'forbid', source: 'clinic-no-raw-records' },
  { id: 'free-text', value: 'free text', effect: 'forbid', source: 'clinic-no-free-text' },
];

/** The same sentence with the one change this concept walks through. */
export const changedSlots: DraftSlot[] = draftSlots.map((slot) =>
  slot.id === 'minimum' ? { ...slot, value: '25', changed: true, previous: '10' } : slot,
);

export const HASH_NOW = 'b907e4c1d5a28f36019b7c4e2a6d8f05';
export const HASH_NEXT = '4d11a7f0c38e526b9a0cf1d74e82b3a6';

/**
 * What the node compiled out of that one change.
 *
 * It is the whole argument for showing the Cedar beside the sentence: raising
 * the smallest group by one word rewrites four lines in two different rules,
 * because the protocol run is a decision of its own (SUP-1274). A console that
 * showed only the sentence would be asking an officer to sign a diff they were
 * never shown.
 */
export const preview: BoundaryPreview = {
  hashNow: HASH_NOW,
  hashNext: HASH_NEXT,
  lines: [
    { text: '@id("clinic-aggregates")' },
    {
      text: '@summary("Release aggregates and ranges when the sample is at least 10 people, …")',
      state: 'removed',
    },
    {
      text: '@summary("Release aggregates and ranges when the sample is at least 25 people, …")',
      state: 'added',
    },
    { text: 'permit (' },
    { text: '  principal,' },
    { text: '  action == Cohort::Action::"Exchange",' },
    { text: '  resource == Cohort::Dataset::"clinic-records"' },
    { text: ') when {' },
    { text: '  context.outputKind == "aggregate" || context.outputKind == "range"' },
    { text: '} when {' },
    { text: '  context.minSampleSize >= 10 &&', state: 'removed' },
    { text: '  context.minSampleSize >= 25 &&', state: 'added' },
    { text: '  resource.attributeClasses.containsAll(context.attributeClasses)' },
    { text: '};' },
    { text: '' },
    { text: '@id("clinic-psi-run")' },
    { text: '@summary("Run a private set intersection … at least 10 people, …")', state: 'removed' },
    { text: '@summary("Run a private set intersection … at least 25 people, …")', state: 'added' },
    { text: 'permit (' },
    { text: '  principal,' },
    { text: '  action == Cohort::Action::"RunPsi",' },
    { text: '  resource == Cohort::Dataset::"clinic-records"' },
    { text: ') when {' },
    { text: '  context.outputKind == "psi-cardinality"' },
    { text: '} when {' },
    { text: '  context.minSampleSize >= 10 &&', state: 'removed' },
    { text: '  context.minSampleSize >= 25 &&', state: 'added' },
    { text: '  resource.attributeClasses.containsAll(context.attributeClasses)' },
    { text: '};' },
  ],
};

export const versions: BoundaryVersion[] = [
  {
    version: 'v4',
    hash: HASH_NOW,
    previousHash: '77c0b1e9a4d35f82610c9b7d4e2a8f31',
    who: 'M. Halvorsen',
    when: '27 Dec 2026, 09:14 UTC',
    change: 'Running the matching protocol became a decision of its own.',
    receiptId: 'rc-0f2a91',
    current: true,
  },
  {
    version: 'v3',
    hash: '77c0b1e9a4d35f82610c9b7d4e2a8f31',
    previousHash: '2b6d4af018c73e95a2f10d8b6c4e7a09',
    who: 'M. Halvorsen',
    when: '19 Dec 2026, 16:02 UTC',
    change: 'Added demographics to the attribute classes.',
    receiptId: 'rc-0c8714',
  },
  {
    version: 'v2',
    hash: '2b6d4af018c73e95a2f10d8b6c4e7a09',
    previousHash: 'e4a7c2b91f0d6835a4c7e1b920d5f863',
    who: 'K. Devi',
    when: '11 Dec 2026, 11:47 UTC',
    change: 'Raised the smallest group from 5 to 10 people.',
    receiptId: 'rc-0a4432',
  },
  {
    version: 'v1',
    hash: 'e4a7c2b91f0d6835a4c7e1b920d5f863',
    who: 'K. Devi',
    when: '02 Dec 2026, 08:31 UTC',
    change: 'The boundary this deployment started from.',
    receiptId: 'rc-091107',
  },
];

/** A host the console has just fetched evidence from, approved by nobody yet. */
export const fetchedPeer: PeerEvidence = {
  hostname: 'lab-d.conf-apps.superprotocol.dev',
  name: 'Lab D',
  cloud: 'Confidential cloud, eu-west',
  versionDigest: 'sha256:5a1c7e30b9d24f86c0b7a3e1d82f4059c6b7d8e9f0a1b2c3d4e5f60718293a4b',
  boundaryHash: '9c2e71a0b4d58f36c1a9e7b2d4f80a65',
  evidenceFresh: true,
  hardwareGenuine: true,
};

/** The same host, with evidence older than the maximum age. */
export const stalePeer: PeerEvidence = { ...fetchedPeer, evidenceFresh: false };

export const approvedPeers: ApprovedPeer[] = [
  {
    name: 'Sponsor',
    hostname: 'sponsor.conf-apps.superprotocol.dev',
    cloud: 'Confidential cloud, eu-west',
    versionDigest: 'sha256:3f8b1d20a7c64e95b0d8c2f1e73a4068b5c6d7e8f9a0b1c2d3e4f5061728394a',
    approvedBy: 'M. Halvorsen',
    approvedWhen: '19 Dec 2026',
  },
  {
    name: 'Lab A',
    hostname: 'lab-a.conf-apps.superprotocol.dev',
    cloud: 'Confidential cloud, eu-west',
    versionDigest: 'sha256:7c2a9e10b8d35f74c9a0e6b1d42f8035a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
    approvedBy: 'M. Halvorsen',
    approvedWhen: '19 Dec 2026',
  },
  {
    name: 'Lab B',
    hostname: 'lab-b.conf-apps.superprotocol.dev',
    cloud: 'Confidential cloud, us-east',
    versionDigest: 'sha256:1e9d7c40a2b68f35c0d9a7e3b51f4082d6c7b8a9e0f1d2c3b4a5968778695a4b',
    approvedBy: 'K. Devi',
    approvedWhen: '11 Dec 2026',
  },
];

export const sessionParameters: SessionParameters = {
  kind: 'aggregate',
  kinds: ['aggregate', 'range'],
  classes: [
    { id: 'diagnosis', label: 'diagnosis', selected: true },
    { id: 'biomarker', label: 'biomarker', selected: true },
    { id: 'demographics', label: 'demographics', selected: false },
  ],
  minimum: '10',
  minimums: ['10', '25', '50'],
  peers: [
    { name: 'Lab A', selected: true, approved: true },
    { name: 'Lab B', selected: true, approved: true },
    { name: 'Lab D', selected: false, approved: false },
  ],
};

export const boundSource: DataSource = {
  endpoint: 'mcp://records.clinic.svc.cluster.local/records',
  dataset: 'clinic-records',
  datasets: ['clinic-records', 'clinic-records-2025'],
  probe: { ok: true, when: '2 minutes ago' },
  classes: ['diagnosis', 'biomarker', 'demographics', 'medication'],
  synthetic: true,
};

export const unreachableSource: DataSource = {
  ...boundSource,
  probe: { ok: false, when: '14 minutes ago' },
};

export const organization: OrganizationState = {
  name: 'Clinic',
  provider: {
    name: PROVIDER,
    issuer: 'https://id.clinic.conf-apps.superprotocol.dev/realms/clinic',
    clientId: 'cohort-console',
  },
  key: { digest: 'sha256:0d7e2a91c3b85f46a0c7e1b9d24f8350a6b7c8d9e0f1a2b3c4d5e6f708192a3b', since: '02 Dec 2026' },
  people: [
    { name: 'M. Halvorsen', role: 'officer' },
    { name: 'K. Devi', role: 'officer' },
    { name: 'J. Okonkwo', role: 'operator' },
    { name: 'A. Ferreira', role: 'viewer' },
  ],
};

/** A deployment whose records server answers and has nothing bound yet. */
export const unboundSource: DataSource = { ...boundSource, dataset: '' };

/** The settings the clinic's agent runs under, as the node serves them. */
export const agentSettings = {
  model: 'https://model.clinic.svc.cluster.local/v1',
  sampling: 'temperature 0 · top-p 1',
  rails: 'config 5c1ab83f',
};

/** A laboratory: its pack names no model, so there are no rails to show. */
export const agentSettingsNoModel = { model: '—', sampling: '—' };

/**
 * What `GET /internal/console/facts` serves for the clinic (ADR-010 §9).
 *
 * The library versions are the ones this repository actually pins, because a
 * made-up version number in a frame about honesty would be a poor joke; every
 * identifier, hash and count is invented, as every fixture value is.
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
    id: 'oauth21',
    facts: ['Task-bound JWT, holder-of-key', 'id.clinic.conf-apps.superprotocol.dev/realms/clinic'],
    href: '/console/settings',
    where: 'settings',
  },
  {
    id: 'cedar',
    facts: ['@cedar-policy/cedar-wasm 4.16.0', 'meaning hash b907e4c1', 'generation 4'],
    href: '/console',
    where: 'boundary',
  },
  { id: 'guardrails', facts: ['NeMo Guardrails 0.19.1', 'config 5c1ab83f'], href: '/sessions', where: 'sessions' },
  {
    id: 'rats',
    facts: ['tdx-azure', 'evidence 7f3a0b1c2d3e', 'last observed by sponsor.conf-apps.superprotocol.dev, 2 h ago'],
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

/** A laboratory: no model in its pack, so no guardrails fact at all. */
export const standardFactsNoModel: StandardFact[] = standardFacts.map((fact) =>
  fact.id === 'guardrails' ? { id: fact.id, facts: null } : fact,
);

/** What the Overview says about the deployment itself. */
export const deployment = {
  boundaryVersion: 'v4',
  peers: '3',
  sessions: '12',
};

/**
 * A set an officer wrote by hand, outside the five shapes the console compiles
 * (Q19 of ADR-010). It is signed, it is in force, and no screen offers to edit it.
 */
export const handWrittenSource = [
  {
    file: 'boundary.cedar',
    text: `// Boundary of clinic, approved by its privacy officer.
// Hand-written: this set carries a rule the console's five shapes cannot say,
// so the console shows it and never rewrites it.

@id("clinic-aggregates-weekday")
@summary("Release aggregates and ranges when the sample is at least 10 people, on weekdays only.")
permit (
  principal,
  action == Cohort::Action::"Exchange",
  resource == Cohort::Dataset::"clinic-records"
) when {
  context.outputKind == "aggregate" || context.outputKind == "range"
} when {
  context.minSampleSize >= 10 &&
  resource.attributeClasses.containsAll(context.attributeClasses) &&
  context.dayOfWeek >= 1 && context.dayOfWeek <= 5
};

@id("clinic-no-raw-records")
@summary("Never release a raw record.")
forbid (principal, action, resource) when { context.rawRecords };`,
  },
];
