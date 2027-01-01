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

import { buildStore, missingAgentEntities } from '../packages/boundary/dist/entities.js';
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
 * The second mistake this script exists to catch: a trust section that approves
 * one version and an entity store that describes another (SUP-1417).
 *
 * The two halves of a pack are produced at different moments — a digest is read
 * back from a deployment, `entities.json` is written and signed with the rules —
 * and the id that joins them embeds the first twelve hex of the digest, so a
 * re-pinned listing silently leaves every `Cohort::Agent` naming the version
 * before it. Nothing downstream notices: the officer signs the pack, the node
 * starts, the console works, the four checks pass, and then every exchange is
 * refused at the Cedar pre-check as an unknown principal. That is how `0.2.1`
 * reached the recording stand and how the walkthrough lost its session chapters.
 *
 * Checked here rather than only at the node's start-up for the reason the officer
 * check is: this is where somebody can still regenerate `entities.json` and
 * re-sign the set, and there it is a cloud, twenty minutes later, with a message
 * somebody has to go and read.
 *
 * The **peers'** approvals, and not this organization's own entry in the same list.
 * A pack records a digest for its own host too, and that entry is about nobody: the
 * principal of an exchange this deployment requests is built from
 * `boundary.evidenceDigest`, which is the version it actually runs and which may
 * deliberately differ — Laboratory C of the storyboard attests a version its own
 * pack does not approve, so that the refusal can be demonstrated. The node holds
 * its own agent to `boundary.evidenceDigest` at start-up, where the hostname it
 * answers on is known; here only the peers can be checked exactly, and they are the
 * half a re-pin breaks.
 */
async function assertEntityStoreNamesApprovedAgents(directory, spec) {
  const path = join(directory, 'entities.json');
  const store = await buildStore(JSON.parse(readFileSync(path, 'utf8')));
  const peers = new Set((spec.peers ?? []).map((peer) => peer.hostname));
  const missing = missingAgentEntities(
    store,
    spec.approvedDigests
      .filter((approved) => peers.has(approved.hostname))
      .map((approved) => ({ hostname: approved.hostname, digest: approved.digest })),
  );
  if (missing.length === 0) return;
  throw new Error(
    `${path} does not name ${missing.length === 1 ? 'the agent' : 'the agents'} of ${missing.length === 1 ? 'a peer version' : 'peer versions'} this pack approves:\n` +
      `${missing.map((id) => `  ${id}`).join('\n')}\n` +
      `A Cedar principal embeds the first twelve hex of the deployment digest, so an approved version ` +
      `with no agent entity is refused at the pre-check as an unknown principal and no exchange with ` +
      `that host can be admitted. Regenerate the entity store for the digests this spec approves and ` +
      `re-sign the set:\n` +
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
  await assertEntityStoreNamesApprovedAgents(directory, spec);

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
