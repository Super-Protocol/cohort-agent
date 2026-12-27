/**
 * `policy-set` — the privacy officer's tool.
 *
 *   policy-set sign  <dir> --key <officer-jwk.json> --organization <org> --version <v> \
 *                         --author <name> --approved-by <name> [--approved-at <iso>]
 *   policy-set check <dir> --pack <pack.json>
 *
 * `sign` writes `policy-set.json` (the file manifest, including the meaning
 * hash) and `policy-set.sig` (a compact ES256 JWS over its canonical form).
 * `check` is what a node does at start-up, run from a terminal: it loads the set,
 * verifies the officer's signature with the key in the organization pack and
 * prints the meaning hash.
 *
 * The tool refuses to sign a policy set that does not load, so an officer cannot
 * approve a boundary the engine would reject at start-up.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import type { OrganizationPack, PolicySetManifest } from '@cohort-agent/schemas';
import { organizationPackSchema, policySetManifestSchema } from '@cohort-agent/schemas';
import { CompactSign, importJWK, type JWK } from 'jose';

import { MAPPING_VERSION } from '../authzen.js';
import { canonicalSchemaText } from '../cedar-schema.js';
import { loadEntityStore } from '../entities.js';
import { BoundaryError } from '../errors.js';
import { bytesDigest, type JsonValue, jcs } from '../hash.js';
import { type LoadedPolicy, loadPolicySet, meaningHash, verifyPolicySet } from '../policy-set.js';

interface Options {
  readonly command: string;
  readonly directory: string;
  readonly flags: Readonly<Record<string, string>>;
}

export async function run(argv: readonly string[]): Promise<number> {
  const options = parse(argv);
  switch (options.command) {
    case 'sign':
      return await sign(options);
    case 'check':
      return await check(options);
    default:
      process.stderr.write(usage());
      return 2;
  }
}

function usage(): string {
  return [
    'usage:',
    '  policy-set sign  <dir> --key <officer-jwk.json> --organization <org> --version <v> \\',
    '                         --author <name> --approved-by <name> [--approved-at <iso>]',
    '  policy-set check <dir> --pack <pack.json>',
    '',
  ].join('\n');
}

function parse(argv: readonly string[]): Options {
  const [command = '', directory = ''] = argv;
  const flags: Record<string, string> = {};
  for (let index = 2; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (name === undefined || !name.startsWith('--') || value === undefined) {
      throw new BoundaryError('policy-set', `cannot read the argument list at "${name ?? ''}"`);
    }
    flags[name.slice(2)] = value;
  }
  return { command, directory, flags };
}

/**
 * The manifest lists the schema, every policy file and the entity set — exactly
 * the files that decide what the boundary means. A file on disk that is not
 * listed is a boundary the officer never read, so `loadPolicySet` refuses it.
 */
function manifestFiles(directory: string): PolicySetManifest['files'] {
  return readdirSync(directory)
    .filter((file) => file.endsWith('.cedar') || file === 'schema.cedarschema' || file === 'entities.json')
    .sort()
    .map((file) => ({ path: basename(file), sha256: bytesDigest(readFileSync(join(directory, file))) }));
}

async function sign(options: Options): Promise<number> {
  const { directory, flags } = options;
  const keyPath = required(flags, 'key');
  const organization = required(flags, 'organization');

  const officerJwk = JSON.parse(readFileSync(keyPath, 'utf8')) as JWK & { kid?: string };
  if (officerJwk.kid === undefined) throw new BoundaryError('policy-signature', `${keyPath} has no kid`);

  // Load with the engine before signing: a set that does not load is a set an
  // officer must not approve.
  const schemaText = canonicalSchemaText();
  const policies = readPoliciesForSigning(directory);
  await loadEntityStore(directory);

  const manifest: PolicySetManifest = policySetManifestSchema.parse({
    version: required(flags, 'version'),
    organization,
    author: required(flags, 'author'),
    approvedBy: required(flags, 'approved-by'),
    approvedAt: flags['approved-at'] ?? new Date().toISOString(),
    cedarLangVersion: cedar.getCedarLangVersion(),
    mappingVersion: MAPPING_VERSION,
    files: manifestFiles(directory),
    meaningHash: await meaningHash({ schemaText, policies, cedarLangVersion: cedar.getCedarLangVersion() }),
  });

  const key = await importJWK(officerJwk, 'ES256');
  const jws = await new CompactSign(new TextEncoder().encode(jcs(manifest as unknown as JsonValue)))
    .setProtectedHeader({ alg: 'ES256', kid: officerJwk.kid, typ: 'JOSE' })
    .sign(key);

  writeFileSync(join(directory, 'policy-set.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  writeFileSync(join(directory, 'policy-set.sig'), `${jws}\n`, 'utf8');
  process.stdout.write(`signed ${directory}\n  meaningHash ${manifest.meaningHash}\n  officer     ${officerJwk.kid}\n`);
  return 0;
}

async function check(options: Options): Promise<number> {
  const { directory, flags } = options;
  const pack = readPack(required(flags, 'pack'));
  const unverified = await loadPolicySet({ organization: pack.organization, directory });
  const set = await verifyPolicySet(unverified, pack.officer);
  process.stdout.write(
    [
      `policy set   ${directory}`,
      `organization ${set.organization}`,
      `version      ${set.manifest.version}`,
      `policies     ${set.policies.map((policy) => policy.id).join(', ')}`,
      `meaningHash  ${set.hash}`,
      `approved by  ${set.manifest.approvedBy} (${set.signerKid}) at ${set.manifest.approvedAt}`,
      `cedar        language ${set.cedarLangVersion}, engine ${cedar.getCedarVersion()}, mapping ${MAPPING_VERSION}`,
      '',
    ].join('\n'),
  );
  return 0;
}

function readPack(path: string): OrganizationPack {
  const parsed = organizationPackSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
  if (!parsed.success) {
    throw new BoundaryError(
      'policy-set',
      `${path} is not an organization pack`,
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    );
  }
  return parsed.data;
}

function readPoliciesForSigning(directory: string): LoadedPolicy[] {
  const policies: LoadedPolicy[] = [];
  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith('.cedar'))
    .sort()) {
    const text = readFileSync(join(directory, file), 'utf8');
    const parts = cedar.policySetTextToParts(text);
    if (parts.type === 'failure') {
      throw new BoundaryError(
        'policy-set',
        `${file} does not parse`,
        parts.errors.map((error) => error.message),
      );
    }
    for (const source of parts.policies) {
      const id = /^\s*@id\("([^"]+)"\)\s*$/m.exec(source)?.[1];
      if (id === undefined)
        throw new BoundaryError('policy-set', `${file} holds a policy without an @id("…") annotation`);
      const json = cedar.policyToJson(source);
      if (json.type === 'failure') {
        throw new BoundaryError(
          'policy-set',
          `${file}: ${id} does not convert to JSON`,
          json.errors.map((e) => e.message),
        );
      }
      policies.push({ id, source, file, ast: json.json });
    }
  }
  return policies.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function required(flags: Readonly<Record<string, string>>, name: string): string {
  const value = flags[name];
  if (value === undefined) throw new BoundaryError('policy-set', `--${name} is required`);
  return value;
}
