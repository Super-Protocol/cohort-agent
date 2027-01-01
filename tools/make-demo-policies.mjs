/**
 * Regenerate the demonstration policy sets and organization packs under
 * `policies/` (ADR-003 item 6, ADR-007 item 6).
 *
 * Everything this writes is committed, so a reviewer reads the policies rather
 * than a generator; the script exists so the five organizations cannot drift
 * apart by hand and so the demo can be rebuilt from scratch. The officer keys it
 * writes are **demonstration keys** — a real organizational PKI for officer
 * signatures is out of scope (ADR-008).
 *
 *   pnpm nx run @cohort-agent/peer-attestation:build   # the script signs with its jcs
 *   node tools/make-demo-policies.mjs
 *   # then re-sign each policy set:
 *   node packages/boundary/dist/cli/main.js sign policies/<org> --key … --organization <org> …
 */
import { createHash, createPrivateKey, generateKeyPairSync, sign as signBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The one canonicaliser in the repository, from the package that defines the
// hashes a signature covers. Built first: `pnpm nx run
// @cohort-agent/peer-attestation:build`.
import { jcs } from '../packages/peer-attestation/dist/jcs.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const policiesDir = join(repoRoot, 'policies');
const canonicalSchema = readFileSync(join(repoRoot, 'packages/boundary/schema.cedarschema'), 'utf8');

/** The API build of the cloud that collects the evidence (architecture 1, SUP-711). */
const CLOUD_BUILD = 'api-6d36444';
/** The listing version every honest node runs. */
const LISTING_VERSION = 'v0.1.0';

/**
 * Stand-in digests. A Deployment Evidence digest can only be read from a real
 * deployment (ADR-007, consequences), so these are derived from a label and are
 * replaced with measured values in SUP-1251. They are deliberately derived from
 * a string that says what they are, so nobody mistakes one for a measurement.
 */
const digestOf = (label) => createHash('sha256').update(`SYNTHETIC-PLACEHOLDER-DIGEST:${label}`).digest('hex');
const HONEST_DIGEST = digestOf('cohort-agent v0.1.0');
const LABC_DIGEST = digestOf('cohort-agent v0.1.0-labc.1');

const ATTRIBUTE_CLASSES = {
  'age.band': 'low',
  'biomarker.x.presence': 'clinical',
  'dx.c50': 'clinical',
};

const DATASET = {
  id: 'clinic-records',
  owner: 'clinic',
  attributeClasses: Object.keys(ATTRIBUTE_CLASSES).sort(),
};

// Pharma and the Clinic must sit in different clouds, because the evidence
// digest depends on the build of the cloud that collects it and the storyboard
// shows two clouds (architecture 1, SUP-1258).
const ORGS = [
  {
    id: 'pharma',
    displayName: 'Pharma',
    role: 'sponsor',
    cloud: 'recording-cloud-1',
    dataset: null,
    // The sponsor is the one organization that asks, and the question is as
    // organization-specific as a dataset pointer, so it travels in the pack
    // (`trust.study`, SUP-1248). The committed brief is the source; the
    // recording pack gets the same one through `tools/make-pack.mjs`.
    study: 'data/synthetic/pharma/study-brief.json',
    floor: 10,
    digest: HONEST_DIGEST,
    depth: 0,
    kMin: 10,
    kMax: 20,
  },
  {
    id: 'clinic',
    displayName: 'Clinic',
    role: 'clinic',
    cloud: 'recording-cloud-2',
    dataset: DATASET.id,
    floor: 10,
    digest: HONEST_DIGEST,
    depth: 1,
    kMin: 10,
    kMax: 20,
  },
  {
    id: 'lab-a',
    displayName: 'Lab A',
    role: 'laboratory',
    cloud: 'recording-cloud-2',
    dataset: 'lab-a-assays',
    floor: 10,
    digest: HONEST_DIGEST,
    depth: 2,
    kMin: 10,
    kMax: 20,
  },
  {
    id: 'lab-b',
    displayName: 'Lab B',
    role: 'laboratory',
    cloud: 'recording-cloud-2',
    dataset: 'lab-b-assays',
    floor: 50,
    digest: HONEST_DIGEST,
    depth: 2,
    kMin: 10,
    kMax: 20,
  },
  // Lab C's boundary is honest and identical in meaning to Lab A's. What differs
  // is the listing version it runs, and therefore its evidence digest — which is
  // not an approved one in anybody's pack (ADR-007 item 7).
  {
    id: 'lab-c',
    displayName: 'Lab C',
    role: 'laboratory',
    cloud: 'recording-cloud-2',
    dataset: 'lab-c-assays',
    floor: 10,
    digest: LABC_DIGEST,
    depth: 2,
    kMin: 10,
    kMax: 20,
  },
];

const trustDomain = (org) => `${org}.conf-apps.superprotocol.dev`;
const hostname = (org) => `${org}.conf-apps.superprotocol.dev`;
const byId = (id) => ORGS.find((org) => org.id === id);

function boundaryCedar(org) {
  return `// Boundary of ${org.id}, approved by its privacy officer.
//
// The exchange request is the Cedar request *context*; the entities are the
// slow-changing facts this organization holds about itself and its approved
// peers. Only a genuine Deny here is DECLINED — a pre-check or an engine failure
// is an ERROR and never reaches a screen as a privacy decision (ADR-003 item 4).
//
// Every policy carries an @summary("…") annotation: the officer's own reading of
// the rule, which is the line the dashboard renders (SUP-1249). It is part of the
// Cedar AST, so it travels under the same meaning hash as the rule it describes.

@id("clinic-aggregates")
@summary("Release aggregates and ranges when the sample is at least ${org.floor} people, and only over the agreed attribute classes.")
permit (
  principal,
  action == Cohort::Action::"Exchange",
  resource == Cohort::Dataset::"${DATASET.id}"
) when {
  context.outputKind == "aggregate" || context.outputKind == "range"
} when {
  context.minSampleSize >= ${org.floor} &&
  resource.attributeClasses.containsAll(context.attributeClasses)
};

// Running the protocol is a boundary crossing of its own, so it is a policy
// decision of its own (SUP-1274). \`psi-cardinality\` enters a session's scope
// only on an ALLOW here, on both sides: the client before round 1 leaves and
// the responder before it prepares its half. Without this policy the exchange
// is admitted and the run is not, which is DECLINED with no round emitted.

@id("clinic-psi-run")
@summary("Run a private set intersection over the agreed attribute classes when the sample is at least ${org.floor} people, and learn nothing from it but a count.")
permit (
  principal,
  action == Cohort::Action::"RunPsi",
  resource == Cohort::Dataset::"${DATASET.id}"
) when {
  context.outputKind == "psi-cardinality"
} when {
  context.minSampleSize >= ${org.floor} &&
  resource.attributeClasses.containsAll(context.attributeClasses)
};

@id("clinic-no-raw-records")
@summary("Never release a raw record.")
forbid (principal, action, resource) when { context.rawRecords };

@id("clinic-no-free-text")
@summary("Never release free text.")
forbid (principal, action, resource) when { context.freeText };

// The passport scope, as policy. Present in every organization's set, so that
// "the engine returned no matching permit" is true of the counter-proposal leg
// too and \`verify\` can replay it (ADR-003 item 5).

@id("within-passport-ceiling")
@summary("Never act above the maximum sample size the presented passport carries.")
forbid (principal, action, resource) when { context.minSampleSize > context.passportKMax };

@id("within-passport-floor")
@summary("Never act below the minimum sample size the presented passport carries.")
forbid (principal, action, resource) when { context.minSampleSize < context.passportKMin };
`;
}

/**
 * The entity store of one organization: what only its officer can say.
 *
 * **No agent entities** (SUP-1428). A `Cohort::Agent` id embeds the first twelve
 * hex of a deployment digest, and a digest is read back from a deployment long
 * after an officer signs their rules — so the agents are derived from the approved
 * digests at load time and this file carries only the facts that do not move when
 * a listing is re-pinned: one organization per trust domain, the datasets, and the
 * attribute classes.
 *
 * An organization is written for every trust domain this pack approves, including
 * this one, because every derived agent is a child of the organization of its
 * trust domain — so an approved host with no organization entry gets no agent and
 * is a refusal at `make-pack` time and at start-up.
 *
 * The **role** is not here. It is the officer's word about a peer and travels
 * under their signature in the trust section — `trust.boundary.role` for this
 * organization and `trust.peers[].role` for each of its peers — where the node's
 * own role has always been. Writing it here would have needed a `role` attribute
 * on `Cohort::Organization`, and the canonical schema is inside the meaning hash:
 * moving it would re-sign every pack and un-verify every published recording.
 */
function entities(org) {
  const list = [];
  const seenOrg = new Set();

  const organization = (id) => {
    if (seenOrg.has(id)) return;
    seenOrg.add(id);
    list.push({
      uid: { type: 'Cohort::Organization', id },
      attrs: { trustDomain: trustDomain(id) },
      parents: [],
    });
  };
  const dataset = (id, owner, attributeClasses) => {
    list.push({
      uid: { type: 'Cohort::Dataset', id },
      attrs: { attributeClasses, synthetic: true },
      parents: [{ type: 'Cohort::Organization', id: owner }],
    });
  };

  // This organization, and then every trust domain its pack approves a version
  // for — which is every other organization of the demonstration.
  organization(org.id);
  for (const approved of approvedDigests()) {
    const peer = ORGS.find((candidate) => hostname(candidate.id) === approved.hostname);
    if (peer === undefined) continue;
    organization(peer.id);
  }
  // The Clinic owns the dataset the session is about, so every participant
  // declares the Clinic whether or not it approves a version for it.
  organization(DATASET.owner);

  if (org.dataset !== null && org.dataset !== DATASET.id) {
    dataset(org.dataset, org.id, [`${org.id}.assay.result`]);
  }

  // The dataset the session is about. Every participant declares it, and every
  // participant declares it identically: the two engines must differ on the
  // boundary, never on the facts.
  dataset(DATASET.id, DATASET.owner, DATASET.attributeClasses);

  for (const [id, sensitivity] of Object.entries(ATTRIBUTE_CLASSES)) {
    list.push({ uid: { type: 'Cohort::AttributeClass', id }, attrs: { sensitivity }, parents: [] });
  }

  list.sort((a, b) => `${a.uid.type}::${a.uid.id}`.localeCompare(`${b.uid.type}::${b.uid.id}`));
  return list;
}

/**
 * Every honest node runs the same listing version, so one digest per
 * (collecting-cloud API build, listing version) is approved for every
 * organization. Lab C's patched version is a different listing version and
 * therefore a digest nobody approved.
 */
function approvedDigests() {
  return ORGS.map((org) => ({
    hostname: hostname(org.id),
    cloudBuild: CLOUD_BUILD,
    listingVersion: LISTING_VERSION,
    digest: HONEST_DIGEST,
  }));
}

function trustSection(org) {
  return {
    version: '1',
    organization: org.id,
    // Pinned roots are per cloud and are produced by `cohort-agent policy
    // pin-root` against a live control plane, so a template cannot carry one:
    // a root here would be a certificate nobody verified a quote for. The
    // recording packs get theirs in SUP-1251; the end-to-end suite builds them
    // from the fixtures it stands up.
    roots: [],
    peers: ORGS.filter((peer) => peer.id !== org.id).map((peer) => ({
      hostname: hostname(peer.id),
      organization: peer.id,
      displayName: peer.displayName,
      // The officer's own word about what this peer is, beside `boundary.role`,
      // which is the same word about this deployment. It is the `role` attribute
      // of every `Cohort::Agent` the node derives for an approved version of that
      // host (SUP-1428).
      role: peer.role,
      cloud: peer.cloud,
      cloudBuild: CLOUD_BUILD,
    })),
    approvedDigests: approvedDigests(),
    // The typed question, where this organization asks one. The Confidential
    // Router's endpoint and key are **not** here and must not be: the key is a
    // secret and a committed pack is a template (`policies/README.md`); a real
    // pack gets them from `tools/make-pack.mjs`.
    ...(org.study === undefined ? {} : { study: JSON.parse(readFileSync(join(repoRoot, org.study), 'utf8')) }),
    // The boundary half of the pack lives inside `trust` so that one officer
    // signature covers it (architecture 1, ADR-003 item 7).
    boundary: {
      role: org.role,
      displayName: org.displayName,
      evidenceDigest: org.digest,
      cloud: org.cloud,
      cloudBuild: CLOUD_BUILD,
      datasetId: org.dataset,
      passportScope: { depth: org.depth, kMin: org.kMin, kMax: org.kMax },
    },
  };
}

const base64url = (input) => Buffer.from(input).toString('base64url');

/**
 * A compact ES256 JWS, as `TrustStore.load` verifies it (SUP-1242).
 *
 * Written with `node:crypto` rather than `jose` so this script needs nothing
 * from the workspace but the canonicaliser; `ieee-p1363` is the raw `r || s`
 * encoding JWS requires, where `node:crypto` would otherwise emit DER. That the
 * result verifies is not taken on trust: the pack tests load every committed
 * pack through `TrustStore.load`, which refuses an unsigned or mis-signed one.
 */
function compactJws(payload, officer) {
  const { _warning, _officer, ...jwk } = officer;
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: officer.kid, typ: 'JOSE' }));
  const body = base64url(jcs(payload));
  const signature = signBytes('sha256', Buffer.from(`${header}.${body}`), {
    key: createPrivateKey({ key: jwk, format: 'jwk' }),
    dsaEncoding: 'ieee-p1363',
  });
  return `${header}.${body}.${signature.toString('base64url')}`;
}

/**
 * The RFC 7638 thumbprint of an EC public key — the `kid` every key in this
 * repository is labelled with, so a key id cannot name a key it is not
 * (`importPublicKey`, SUP-1242).
 */
function thumbprint(jwk) {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return createHash('sha256').update(canonical).digest('base64url');
}

function officerKey(org) {
  const path = join(policiesDir, org.id, 'officer-key.demo.json');
  const existing = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  const jwk = existing ?? {
    ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }),
    alg: 'ES256',
    use: 'sig',
  };
  const key = {
    _warning:
      'DEMONSTRATION KEY. The privacy officer of this organization is fictional and so is this key. A real organizational PKI for officer signatures is out of scope (ADR-008), and the recording packs are signed with keys generated for the recording and never committed (SUP-1251).',
    _officer: `${org.id} privacy officer (demonstration)`,
    ...jwk,
    kid: thumbprint(jwk),
    alg: 'ES256',
    use: 'sig',
  };
  writeFileSync(path, `${JSON.stringify(key, null, 2)}\n`, 'utf8');
  return key;
}

for (const org of ORGS) {
  const dir = join(policiesDir, org.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'schema.cedarschema'), canonicalSchema, 'utf8');
  writeFileSync(join(dir, 'boundary.cedar'), boundaryCedar(org), 'utf8');
  writeFileSync(join(dir, 'entities.json'), `${JSON.stringify(entities(org), null, 2)}\n`, 'utf8');

  const key = officerKey(org);
  const { _warning, _officer, d, ...publicJwk } = key;
  const trust = trustSection(org);
  const trustSignature = compactJws(trust, key);

  writeFileSync(
    join(dir, 'pack.json'),
    `${JSON.stringify(
      {
        version: '1',
        organization: org.id,
        officer: { kid: key.kid, jwk: publicJwk },
        trust,
        trustSignature,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  process.stdout.write(`${org.id}: policy set and pack written\n`);
}

void byId;
