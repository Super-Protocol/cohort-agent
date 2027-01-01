/**
 * Assemble and sign one organization pack (ADR-007 item 6, architecture 1).
 *
 * The committed packs under `policies/` are templates: `trust.roots` is empty
 * and the evidence digests are placeholders, because a pinned root is a
 * certificate a human verified a TEE quote for against a live control plane and
 * an evidence digest can only be read from a real deployment. This is the step
 * that turns a template into the pack a real deployment runs with:
 *
 *   1. `cohort-agent policy pin-root <cloud-control-plane>` — produces the root
 *      entry, with its quote verdict, for the cloud the peers run in.
 *   2. deploy once, read `GET …/deployments/<id>/evidence` — produces the
 *      digests, both this node's own and the ones it approves for its peers.
 *   3. this script — assembles them with the policy set and signs `trust` with
 *      the officer's key.
 *
 * It writes the pack the chart's `organizationPack` value takes: `policies`
 * carries the files of the policy set, because the chart renders them into the
 * same Secret and the node loads them as a directory
 * (`listing/chart/README.md`).
 *
 *   pnpm nx run @cohort-agent/peer-attestation:build   # this script signs with its jcs
 *   pnpm nx run @cohort-agent/boundary:build            # and reads entity ids with its own builder
 *   node tools/make-pack.mjs <spec.json>
 *
 * A spec may also carry `guardrails` (`{directory, version}` — the rails this
 * organization's model calls run under: the directory's files travel in the pack and
 * the hash of them is signed inside `trust.model.guardrails`, ADR-010 §8.2) and
 * `modelEndpoint` and `model` (the Confidential Router: its
 * base path, the model name, the sampling settings and, under `model.apiKey`, the
 * key), `study` (a path to the typed study brief the sponsor asks) and
 * `identityProvider` (the issuer, client id, display name, role claim and, under
 * `identityProvider.clientSecret`, the console's client secret — ADR-010 §1.3).
 * A pack that names a provider also gets `credentials.stateKey`, 32 random bytes
 * generated here, which is what the node's applied state is sealed under
 * (ADR-010 §3.2); a spec may name one to keep a claim that already holds
 * generations readable.
 * All of them are organization-specific and therefore belong in the pack and not
 * in a chart value, which would be rendered into the manifest and make every role
 * attest to a different digest (ADR-007 item 6, SUP-1248).
 *
 * The two credentials are the things a spec hands over that do **not** go under
 * the officer's signature. It is written to the pack's unsigned `credentials` sibling,
 * and `trust.model` is signed without it, because the signed trust section is
 * archived verbatim into the session bundle and published with the recording:
 * inside it the key would travel wherever the evidence travels, and `verify`
 * re-checks the signature over the section, so nothing downstream could take it
 * out (SUP-1296). A spec keeps the key beside the rest of the model because that
 * is where a human writing one looks for it; the split happens here.
 *
 * The officer key it signs with is **not** committed and must not be: a
 * signature anybody can reproduce from this repository proves nothing
 * (`policies/README.md`).
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign as signBytes,
  verify as verifyBytes,
} from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { approvedWithoutOrganization, buildStore, signedAgents } from '../packages/boundary/dist/entities.js';
import { guardrailsConfigHash, guardrailsConfigNames } from '../packages/peer-attestation/dist/guardrails-config.js';
import { jcs } from '../packages/peer-attestation/dist/jcs.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The files a policy set is made of; the node reads the directory the same way. */
const POLICY_FILES = (directory) =>
  readdirSync(directory)
    .filter(
      (file) =>
        file.endsWith('.cedar') ||
        file === 'schema.cedarschema' ||
        file === 'entities.json' ||
        file === 'policy-set.json' ||
        file === 'policy-set.sig',
    )
    .sort();

/**
 * The rails configuration the sidecar runs, and the hash the officer signs over it
 * (ADR-010 §8.2).
 *
 * Both halves come from here so they cannot disagree: the files go into the pack's
 * `guardrails` sibling, which the chart renders into the sidecar's Secret, and the
 * hash goes into `trust.model.guardrails`, which is under the signature. The node
 * recomputes it from what was mounted and refuses to start when it differs, and the
 * hash function is the one the node calls — imported, not reimplemented, because a
 * second implementation here is the `policy-set.sig` mistake with a different file
 * name.
 */
async function readGuardrails(spec, specPath) {
  const directory = resolve(dirname(specPath), spec.guardrails.directory);
  const files = guardrailsConfigNames(readdirSync(directory))
    .filter((name) => statSync(join(directory, name)).isFile())
    .map((name) => ({ path: name, bytes: readFileSync(join(directory, name)) }));
  if (files.length === 0) throw new Error(`${directory} holds no rails configuration file`);
  if (!files.some((file) => file.path === 'config.yml' || file.path === 'config.yaml')) {
    throw new Error(`${directory} holds no config.yml; NeMo Guardrails loads a directory by that file`);
  }
  const { hash } = await guardrailsConfigHash(files);
  return {
    files: Object.fromEntries(files.map((file) => [file.path, file.bytes.toString('utf8')])),
    signed: { version: spec.guardrails.version, configHash: hash },
  };
}

const base64url = (input) => Buffer.from(input).toString('base64url');

/** The RFC 7638 thumbprint of an EC public key, which is every `kid` here. */
function thumbprint(jwk) {
  return createHash('sha256')
    .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))
    .digest('base64url');
}

/** A compact ES256 JWS, as `TrustStore.load` verifies it (SUP-1242). */
function compactJws(payload, key) {
  const { d: _private, _warning, _officer, ...jwk } = key;
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: key.kid, typ: 'JOSE' }));
  const body = base64url(jcs(payload));
  const signature = signBytes('sha256', Buffer.from(`${header}.${body}`), {
    key: createPrivateKey({ key: { ...jwk, d: _private }, format: 'jwk' }),
    dsaEncoding: 'ieee-p1363',
  });
  return `${header}.${body}.${signature.toString('base64url')}`;
}

/**
 * The one mistake this script exists to catch: a policy set still signed by the
 * key it was committed with, inside a pack that names another officer. The node
 * refuses it at start-up, but it refuses it on a cloud, twenty minutes later,
 * with a message somebody has to go and read.
 */
function assertPolicySetSignedBy(directory, key) {
  const manifest = readFileSync(join(directory, 'policy-set.json'), 'utf8');
  const [header, body, signature] = readFileSync(join(directory, 'policy-set.sig'), 'utf8').trim().split('.');
  const { kid } = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
  if (kid !== key.kid) {
    throw new Error(
      `${directory}/policy-set.sig was signed by ${kid}, and this pack names officer ${key.kid}.\n` +
        `Re-sign it first:\n` +
        `  node packages/boundary/dist/cli/main.js sign ${directory} --key <officer-key.json> ...`,
    );
  }
  if (base64url(jcs(JSON.parse(manifest))) !== body) {
    throw new Error(`${directory}/policy-set.sig does not cover the ${directory}/policy-set.json on disk`);
  }
  const { d: _private, _warning, _officer, ...jwk } = key;
  const ok = verifyBytes(
    'sha256',
    Buffer.from(`${header}.${body}`),
    { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  );
  if (!ok) throw new Error(`${directory}/policy-set.sig does not verify under officer ${key.kid}`);
}

/**
 * The second mistake this script exists to catch: an entity store that still
 * restates the agents of the digests beside it, or one that approves a host it
 * names no organization for (SUP-1417, reduced by SUP-1428).
 *
 * The digests themselves are no longer restated in `entities.json` — the node
 * derives one `Cohort::Agent` per approved `(hostname, digest)` at load time — so
 * the pair that used to come apart on a re-pin cannot. What is left is the half
 * only the officer can say: an approved trust domain needs a
 * `Cohort::Organization` entry, because every agent derived for it is a child of
 * that organization. An approved host without one gets no agent, and every
 * exchange with it is refused at the Cedar pre-check as an unknown principal.
 *
 * The peer's **role** is checked nowhere, here or at start-up. It travels in the
 * trust section beside `boundary.role` (`peers[].role`) and a pack signed before
 * it existed carries none; no policy dereferences `principal.role`, so its absence
 * costs a label on a screen and never a decision.
 *
 * Checked here rather than only at the node's start-up for the reason the officer
 * check is: this is where somebody can still regenerate `entities.json` and
 * re-sign the set, and there it is a cloud, twenty minutes later, with a message
 * somebody has to go and read. One question, two places, one implementation
 * (`approvedWithoutOrganization`).
 *
 * The **peers'** approvals, as the digest check it replaces also had it. A pack
 * pins more than organizations in `approvedDigests` — the Confidential Router's
 * endpoint and its own identity provider are in the same list — and neither of
 * those ever asks this node anything, so neither is a Cedar principal and neither
 * needs an organization. And this organization's own host is not a field of a
 * spec: the hostname is rendered by the chart, so the node's start-up check is
 * what holds its own entry, against the digest it actually runs.
 */
async function assertEntityStoreNamesApprovedOrganizations(directory, spec) {
  const path = join(directory, 'entities.json');
  const store = await buildStore(JSON.parse(readFileSync(path, 'utf8')));

  /* And no agents at all, which is the half the digests used to be restated in.
     The node refuses such a store at start-up, and this is the place SUP-1417's
     rule puts the same question: where somebody can still regenerate the file and
     re-sign the set, rather than in a cloud twenty minutes later. */
  const restated = signedAgents(store);
  if (restated.length > 0) {
    throw new Error(
      `${path} names ${restated.length === 1 ? 'the agent' : 'the agents'}:\n` +
        `${restated.map((id) => `  ${id}`).join('\n')}\n` +
        `Since SUP-1428 a node derives one Cohort::Agent per approved (hostname, digest) from the signed ` +
        `trust section, so a store that restates them is the pair a re-pin breaks. Take the agent entries ` +
        `out of the entity store and re-sign the set:\n` +
        `  node packages/boundary/dist/cli/main.js sign ${directory} --key <officer-key.json> ...`,
    );
  }

  const peers = new Set((spec.peers ?? []).map((peer) => peer.hostname));
  const missing = approvedWithoutOrganization(
    store,
    spec.approvedDigests
      .filter((approved) => peers.has(approved.hostname))
      .map((approved) => ({ hostname: approved.hostname, digest: approved.digest })),
  );
  if (missing.length === 0) return;
  throw new Error(
    `${path} names no Cohort::Organization for ${missing.length === 1 ? 'a host' : 'hosts'} this pack approves a version for:\n` +
      `${missing.map((hostname) => `  ${hostname}`).join('\n')}\n` +
      `A node derives one Cohort::Agent per approved (hostname, digest), as a child of the ` +
      `Cohort::Organization of that trust domain, so an approved host with no organization gets no ` +
      `principal and no exchange with it can be admitted. Add the organization — a Cohort::Organization ` +
      `whose trustDomain is that hostname — to the entity store and re-sign the set:\n` +
      `  node packages/boundary/dist/cli/main.js sign ${directory} --key <officer-key.json> ...`,
  );
}

/**
 * The study brief, read from the file the spec points at.
 *
 * A path and not an inline object, because the brief a deployment asks is the committed one under
 * `data/synthetic/pharma/` — the same file the suites run against — and a spec that restated it
 * would be a second copy to keep in step. Its shape is checked by `studyBriefSchema` in
 * `apps/node`, which is also the only thing that reads it.
 */
function readStudy(spec, specPath) {
  return JSON.parse(readFileSync(resolve(dirname(specPath), spec.study), 'utf8'));
}

/**
 * The names that end up on screen. `boundary.displayName` is this organization's
 * own; `peers[].displayName` is what it calls each approved peer, which is what a
 * card for a peer whose own status page is unreachable — a blocked one, say — is
 * labelled with.
 */
function assertDisplayNames(spec) {
  if (typeof spec.boundary?.displayName !== 'string' || spec.boundary.displayName === '') {
    throw new Error("boundary.displayName is required: it is the name on this organization's card");
  }
  for (const peer of spec.peers ?? []) {
    if (typeof peer.displayName !== 'string' || peer.displayName === '') {
      throw new Error(`peers[${peer.hostname}].displayName is required: it is the name on that peer's card`);
    }
  }
}

async function main(argv) {
  const specPath = argv[0];
  if (specPath === undefined) {
    process.stderr.write('usage: node tools/make-pack.mjs <spec.json>\n');
    return 2;
  }
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  const directory = resolve(repoRoot, spec.policyDirectory);
  const key = JSON.parse(readFileSync(resolve(dirname(specPath), spec.officerKey), 'utf8'));
  key.kid ??= thumbprint(key);
  if (key.kid !== thumbprint(key)) {
    throw new Error(`the officer key's kid ${key.kid} is not the thumbprint of the key it labels`);
  }

  assertPolicySetSignedBy(directory, key);
  await assertEntityStoreNamesApprovedOrganizations(directory, spec);

  // Every pinned root comes from `cohort-agent policy pin-root`, which writes
  // the entry with the quote verdict that made it pinnable. Nothing here may
  // invent one: a root this script assembled would be a certificate nobody
  // verified a quote for.
  const roots = spec.roots.map((path) => JSON.parse(readFileSync(resolve(dirname(specPath), path), 'utf8')));
  if (roots.length === 0) throw new Error('a pack with no pinned root trusts no cloud; run `policy pin-root` first');

  // Both display names are what the dashboard puts on a card (SUP-1249), and a
  // card titled from an organization id would be titled from outside the officer's
  // signature. Checked here rather than at the node's start-up, because that is
  // where an operator can still do something about it.
  assertDisplayNames(spec);

  // Three optional sections, all organization-specific and therefore all in the
  // pack rather than in a chart value: a value would be rendered into the
  // manifest and every role would attest to a different digest (ADR-007 item 6,
  // SUP-1248). `modelEndpoint` is what the Confidential Router is verified
  // against, `model` is what a request to it needs, and `study` is the typed
  // question a sponsor asks.
  //
  // `model.apiKey` is lifted out before `trust` is assembled: what the officer
  // signs about the model is the endpoint, the name and the sampling settings —
  // the reproducibility claim — and the key goes to the unsigned `credentials`
  // sibling below (SUP-1296).
  const { apiKey: modelApiKey, ...model } = spec.model ?? {};
  if (spec.model !== undefined && (typeof modelApiKey !== 'string' || modelApiKey === '')) {
    throw new Error('model.apiKey is required beside a model dependency: a node cannot call the Router without it');
  }

  // The rails, where the spec names them. A spec that names rails and no model is
  // refused rather than silently dropped: the sidecar is given its configuration by
  // the node's deployment and runs rails around a model that does not exist, which
  // is a pack somebody wrote expecting rails to run.
  if (spec.guardrails !== undefined && spec.model === undefined) {
    throw new Error('guardrails beside no model: there is nothing for the rails to run around');
  }
  const guardrails = spec.guardrails === undefined ? undefined : await readGuardrails(spec, specPath);
  if (guardrails !== undefined) model.guardrails = guardrails.signed;

  // The identity provider is split the same way and for the same reason: who may
  // authorize a change to this organization's boundary is signed state, and the
  // client secret it authorizes with is a credential (ADR-010 §1.3, SUP-1379).
  // A provider with no secret is a public client, which is allowed; the schema
  // refuses a secret in a pack that names no provider.
  const { clientSecret: oidcClientSecret, ...identityProvider } = spec.identityProvider ?? {};
  if (spec.identityProvider !== undefined && typeof identityProvider.issuer !== 'string') {
    throw new Error('identityProvider.issuer is required: a node compares `iss` to it by equality');
  }

  // The key the node's applied state is sealed under (ADR-010 §3.2).
  //
  // **Generated here, not asked for.** A deployment that can apply a boundary
  // change writes it to a `PersistentVolumeClaim`, which is outside the TEE and
  // which a host operator can read and rewrite; everything on it is therefore an
  // AES-256-GCM envelope under this key, which lives in the pack Secret and
  // nowhere else. It is 32 random bytes and nobody has to choose them, so a spec
  // that carried one would be a spec with a secret in it for no reason — and a
  // spec is a file a human edits and may commit.
  //
  // A spec may still name one, for the one case that needs it: re-signing a pack
  // for a deployment whose claim already holds applied generations, where a new
  // key would be a claim the node cannot open and so a refusal to start. The
  // officer keeps it where they keep the client secret.
  const stateKey =
    spec.identityProvider === undefined ? undefined : (spec.stateKey ?? randomBytes(32).toString('base64'));
  if (stateKey !== undefined && Buffer.from(stateKey, 'base64').length !== 32) {
    throw new Error('stateKey must be 32 random bytes, base64: the node derives its envelope key from exactly that');
  }
  if (spec.stateKey !== undefined && spec.identityProvider === undefined) {
    throw new Error('stateKey is refused: this pack names no identityProvider, so nothing here applies a change');
  }

  const trust = {
    version: '1',
    organization: spec.organization,
    roots,
    peers: spec.peers,
    approvedDigests: spec.approvedDigests,
    ...(spec.modelEndpoint === undefined ? {} : { modelEndpoint: spec.modelEndpoint }),
    ...(spec.model === undefined ? {} : { model }),
    ...(spec.study === undefined ? {} : { study: readStudy(spec, specPath) }),
    ...(spec.identityProvider === undefined ? {} : { identityProvider }),
    boundary: spec.boundary,
  };

  const { d: _private, _warning, _officer, ...publicJwk } = key;
  const pack = {
    version: '1',
    organization: spec.organization,
    officer: { kid: key.kid, jwk: publicJwk },
    trust,
    trustSignature: compactJws(trust, key),
    // Outside `trust` and outside the signature, but inside the same Secret: the
    // key travels in the pack and nowhere else, as it always has (architecture 1).
    ...(spec.model === undefined && oidcClientSecret === undefined && stateKey === undefined
      ? {}
      : {
          credentials: {
            ...(spec.model === undefined ? {} : { modelApiKey }),
            ...(oidcClientSecret === undefined ? {} : { oidcClientSecret }),
            ...(stateKey === undefined ? {} : { stateKey }),
          },
        }),
    policies: Object.fromEntries(
      POLICY_FILES(directory).map((file) => [file, readFileSync(join(directory, file), 'utf8')]),
    ),
    // Beside `policies` and read the same way by the chart: a directory of files
    // that is mounted whole, with the hash of it under the officer's signature.
    ...(guardrails === undefined ? {} : { guardrails: guardrails.files }),
  };

  const out = resolve(dirname(specPath), spec.out);
  writeFileSync(out, `${JSON.stringify(pack, null, 2)}\n`, 'utf8');
  process.stdout.write(`${spec.organization}: pack written to ${out}\n`);
  process.stdout.write(`  officer       ${key.kid}\n`);
  process.stdout.write(`  roots         ${roots.map((root) => root.fingerprint).join(', ')}\n`);
  process.stdout.write(`  peers         ${spec.peers.map((peer) => peer.hostname).join(', ') || '<none>'}\n`);
  process.stdout.write(`  approves      ${spec.approvedDigests.length} digest(s)\n`);
  process.stdout.write(`  own digest    ${spec.boundary.evidenceDigest}\n`);
  process.stdout.write(`  policy files  ${Object.keys(pack.policies).join(', ')}\n`);
  process.stdout.write(`  dataset       ${spec.boundary.datasetId ?? '<none>'}\n`);
  process.stdout.write(`  model         ${trust.model === undefined ? '<none>' : trust.model.name}\n`);
  // The key itself is never printed, here or anywhere: this says whether one was written.
  process.stdout.write(
    `  router key    ${pack.credentials?.modelApiKey === undefined ? '<none>' : 'in credentials (unsigned)'}\n`,
  );
  process.stdout.write(
    `  identity      ${trust.identityProvider === undefined ? '<none>' : trust.identityProvider.issuer}\n`,
  );
  process.stdout.write(
    `  client secret ${pack.credentials?.oidcClientSecret === undefined ? '<none>' : 'in credentials (unsigned)'}\n`,
  );
  // Which one it is, never: a state key printed to a terminal is a state key in a
  // scrollback. What matters to whoever runs this is whether the pack carries the
  // key the claim already holds or a fresh one, because the second refuses to
  // start on an existing claim.
  process.stdout.write(
    `  state key     ${
      pack.credentials?.stateKey === undefined
        ? '<none>'
        : spec.stateKey === undefined
          ? 'generated, in credentials (unsigned) — a node with an existing claim will not open it'
          : "the spec's, in credentials (unsigned)"
    }\n`,
  );
  process.stdout.write(`  study         ${trust.study === undefined ? '<none>' : trust.study.studyId}\n`);
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`make-pack: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
