import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import type { OrganizationPack, PolicySetManifest } from '@cohort-agent/schemas';
import { policySetManifestSchema } from '@cohort-agent/schemas';
import { compactVerify, importJWK, type JWK } from 'jose';

import { MAPPING_VERSION } from './authzen.js';
import { canonicalSchemaText } from './cedar-schema.js';
import { BoundaryError } from './errors.js';
import { bytesDigest, type JsonValue, jcs, sha256OfJson } from './hash.js';

const ID_ANNOTATION = /^\s*@id\("([^"]+)"\)\s*$/m;
/**
 * The officer's own one-line reading of the policy.
 *
 * It is an annotation rather than a file next to the policies so that the prose
 * and the rule it describes cannot drift apart, and so the officer signs both at
 * once: an annotation is part of Cedar's AST, so editing the text moves the
 * meaning hash exactly as editing the rule does. The dashboard renders this line
 * (SUP-1249) and nothing paraphrases a policy for a screen.
 */
const SUMMARY_ANNOTATION = /^\s*@summary\("((?:[^"\\]|\\.)*)"\)\s*$/m;
const EFFECT = /^\s*(permit|forbid)\b/m;

const MANIFEST_FILE = 'policy-set.json';
const SIGNATURE_FILE = 'policy-set.sig';
const SCHEMA_FILE = 'schema.cedarschema';

/**
 * The files of one policy set, wherever they are.
 *
 * A policy set used to be a directory, and for the five committed sets and for
 * `verify` it still is. Since ADR-010 §2.2 it is also a document the node
 * **compiles** on an officer's authorized request, holds in memory, and seals
 * into its state — never a plaintext directory on a volume a host operator can
 * read and rewrite. The loader is the same either way, which is the point: a set
 * the console applied is checked by exactly the loader the node refuses to start
 * without — the schema copy, every `@id` and `@summary`, strict validation, the
 * file manifest and the meaning hash.
 *
 * Deliberately not a `Map`: a directory is listed lazily, and a reader of a set
 * should not be able to mutate the bytes a signature covers.
 */
export interface PolicySetFiles {
  /** Every file of the set, in no particular order. */
  list(): string[];
  /** The bytes of one file, or `undefined` when the set does not hold it. */
  read(name: string): Buffer | undefined;
  /** What a diagnostic calls this set — a path, or a generation. */
  readonly label: string;
}

/**
 * A set in a directory.
 *
 * `stat` rather than a `Dirent`'s own type, because in a deployment the set is a
 * Kubernetes Secret volume: a directory of symbolic links into
 * `..data/<timestamp>/`, where every entry reports as a link and not as a file
 * (SUP-1298). The `..`-prefixed entries are the mechanism and not the set.
 */
export function directoryPolicySet(directory: string): PolicySetFiles {
  return {
    label: directory,
    list: () => readdirSync(directory).filter((name) => !name.startsWith('..')),
    read: (name) => {
      if (basename(name) !== name) return undefined;
      try {
        const bytes = readFileSync(join(directory, name));
        return bytes;
      } catch {
        return undefined;
      }
    },
  };
}

/** A set the node holds as bytes: a generation it compiled, signed and sealed. */
export function inMemoryPolicySet(entries: ReadonlyMap<string, Buffer>, label: string): PolicySetFiles {
  const copy = new Map([...entries].map(([name, bytes]) => [name, Buffer.from(bytes)]));
  return {
    label,
    list: () => [...copy.keys()],
    read: (name) => {
      const bytes = copy.get(name);
      return bytes === undefined ? undefined : Buffer.from(bytes);
    },
  };
}

export interface LoadedPolicy {
  /** The id from the `@id("…")` annotation — what appears in the diagnostics. */
  readonly id: string;
  /** The `@summary("…")` annotation: the rule as its author wrote it for a reader. */
  readonly summary: string;
  /** Which way the policy decides, read from the policy itself. */
  readonly effect: 'permit' | 'forbid';
  /** The policy as the officer wrote it. */
  readonly source: string;
  readonly file: string;
  /** Cedar's own JSON form of the policy; the meaning hash is taken over this. */
  readonly ast: unknown;
}

/**
 * A policy set that parses, validates and matches its own file manifest — and
 * whose officer signature has **not** been checked yet.
 *
 * It is a separate type from `PolicySet` so that an unsigned set cannot reach
 * `new BoundaryEngine` by construction rather than by discipline: the only way to
 * obtain a `PolicySet` is `verifyPolicySet`.
 */
export interface UnverifiedPolicySet {
  readonly organization: string;
  /**
   * The bytes of the set, whatever holds them.
   *
   * Everything that copies a set — the session bundle, the console's source
   * panel, an export — reads it here rather than off a path, because a set the
   * console applied has no path: it lives sealed in this node's state and in this
   * process's memory (ADR-010 §3.2).
   */
  readonly files: PolicySetFiles;
  /** What a diagnostic calls this set: the directory it was read from, or a generation. */
  readonly directory: string;
  readonly schemaText: string;
  readonly policies: readonly LoadedPolicy[];
  /** `id -> source`, the shape cedar-wasm wants. */
  readonly cedarPolicies: Readonly<Record<string, string>>;
  /** The meaning hash: what travels in handshakes, passports and receipts. */
  readonly hash: string;
  readonly manifest: PolicySetManifest;
  readonly cedarLangVersion: string;
}

export interface PolicySet extends UnverifiedPolicySet {
  /** Key id of the privacy officer whose signature over the manifest verified. */
  readonly signerKid: string;
  /** Present only on a set whose signature was checked. */
  readonly signatureVerified: true;
}

/**
 * Load one organization's policy set from its directory and refuse anything
 * about it that is not exactly right (architecture 4.5, ADR-003 item 6).
 *
 * In order: the schema copy must be byte-identical to the canonical one, every
 * policy must parse and carry an `@id`, the set must validate against the schema
 * in strict mode, the file manifest must list every file with the right digest,
 * and the `meaningHash` the officer approved must equal the one computed here.
 *
 * What it deliberately does not do is check the officer's signature — that is
 * `verifyPolicySet`, and until it has run this is an `UnverifiedPolicySet` that
 * no engine will accept.
 */
export async function loadPolicySet(args: { organization: string; directory: string }): Promise<UnverifiedPolicySet> {
  return await loadPolicySetFiles({ organization: args.organization, files: directoryPolicySet(args.directory) });
}

/**
 * The same load, over a set the node holds as bytes (ADR-010 §2.2).
 *
 * The one loader, so a generation the console applied is held to every check a
 * committed set is: nothing about a compiled set is trusted because this process
 * compiled it.
 */
export async function loadPolicySetFiles(args: {
  organization: string;
  files: PolicySetFiles;
}): Promise<UnverifiedPolicySet> {
  const { organization, files } = args;
  const directory = files.label;

  const schemaText = readPolicySetSchema(files);
  const policies = readPoliciesFrom(files);

  const cedarPolicies: Record<string, string> = {};
  for (const policy of policies) cedarPolicies[policy.id] = policy.source;

  assertValidates(directory, schemaText, cedarPolicies);

  const cedarLangVersion = cedar.getCedarLangVersion();
  const hash = await meaningHash({ schemaText, policies, cedarLangVersion });

  const manifest = readManifest(files);
  assertManifestFiles(files, manifest);
  if (manifest.organization !== organization) {
    throw new BoundaryError(
      'policy-set',
      `${MANIFEST_FILE} belongs to "${manifest.organization}", not to "${organization}"`,
    );
  }
  if (manifest.cedarLangVersion !== cedarLangVersion) {
    throw new BoundaryError(
      'policy-set',
      `${MANIFEST_FILE} was approved against Cedar language ${manifest.cedarLangVersion}, the engine speaks ${cedarLangVersion}`,
    );
  }
  if (manifest.mappingVersion !== MAPPING_VERSION) {
    throw new BoundaryError(
      'policy-set',
      `${MANIFEST_FILE} was approved against AuthZEN mapping version ${manifest.mappingVersion}, this build carries ${MAPPING_VERSION}`,
    );
  }
  if (manifest.meaningHash !== hash) {
    // The realistic attack on a two-hash scheme: edit a policy, fix up the file
    // digests, and hope nobody recomputes what the policies now mean.
    throw new BoundaryError(
      'policy-set',
      `the approved meaningHash ${manifest.meaningHash} is not the meaning of these policies (${hash})`,
    );
  }

  return { organization, files, directory, schemaText, policies, cedarPolicies, hash, manifest, cedarLangVersion };
}

/**
 * Verify the privacy officer's signature over the file manifest and return the
 * policy set the engine will accept.
 *
 * The officer signs what they read: the manifest, in its canonical form.
 * Comparing canonical forms rather than raw bytes lets a checkout reformat
 * `policy-set.json` without breaking the chain, while any change to a value
 * breaks it.
 */
export async function verifyPolicySet(
  set: UnverifiedPolicySet,
  officer: OrganizationPack['officer'],
): Promise<PolicySet> {
  const signature = readTextFile(set.files, SIGNATURE_FILE, 'the policy-set signature').trim();

  let key: Awaited<ReturnType<typeof importJWK>>;
  try {
    key = await importJWK(officer.jwk as JWK, 'ES256');
  } catch (cause) {
    throw new BoundaryError(
      'policy-signature',
      `the officer key ${officer.kid} in the pack is not a usable ES256 key`,
      [String(cause)],
    );
  }

  let payload: Uint8Array;
  let kid: string | undefined;
  try {
    const verified = await compactVerify(signature, key, { algorithms: ['ES256'] });
    payload = verified.payload;
    kid = verified.protectedHeader.kid;
  } catch (cause) {
    throw new BoundaryError(
      'policy-signature',
      `${SIGNATURE_FILE} does not verify with the officer key ${officer.kid}`,
      [String(cause)],
    );
  }

  if (kid !== officer.kid) {
    throw new BoundaryError(
      'policy-signature',
      `${SIGNATURE_FILE} names key "${kid}", the pack names "${officer.kid}"`,
    );
  }

  const signed = new TextDecoder().decode(payload);
  if (signed !== jcs(set.manifest as unknown as JsonValue)) {
    throw new BoundaryError(
      'policy-signature',
      `${SIGNATURE_FILE} covers a different ${MANIFEST_FILE} than the one on disk`,
    );
  }

  return { ...set, signerKid: officer.kid, signatureVerified: true };
}

/**
 * The meaning hash (architecture 4.5).
 *
 * Taken over Cedar's own JSON form of each policy rather than over the file
 * bytes, so comments, formatting and line endings do not move it while any
 * change in meaning does. The schema is hashed with the policies because the
 * same text means something else under a different schema, and the Cedar
 * language version is hashed in because the engine decides what the AST means.
 */
export async function meaningHash(args: {
  schemaText: string;
  policies: readonly LoadedPolicy[];
  cedarLangVersion: string;
}): Promise<string> {
  const schemaJson = cedar.schemaToJson(args.schemaText);
  if (schemaJson.type === 'failure') {
    throw new BoundaryError('policy-set', 'the schema does not convert to JSON', errorMessages(schemaJson.errors));
  }
  return await sha256OfJson({
    v: 1,
    cedarLangVersion: args.cedarLangVersion,
    schema: schemaJson.json,
    policies: [...args.policies]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((policy) => ({ id: policy.id, ast: policy.ast })),
  } as unknown as JsonValue);
}

function readPolicySetSchema(files: PolicySetFiles): string {
  const text = readTextFile(files, SCHEMA_FILE, 'the policy set schema');
  if (text !== canonicalSchemaText()) {
    throw new BoundaryError(
      'policy-set',
      `${SCHEMA_FILE} in ${files.label} is not the canonical Cohort schema this build evaluates against`,
    );
  }
  const parsed = cedar.checkParseSchema(text);
  if (parsed.type === 'failure') {
    throw new BoundaryError('policy-set', `${SCHEMA_FILE} does not parse`, errorMessages(parsed.errors));
  }
  return text;
}

/**
 * Every policy in a directory, parsed and annotated.
 *
 * Exported because the officer's signing tool has to read a set exactly the way
 * the engine will: a second parser in the CLI was one `@summary` annotation away
 * from signing a set the node would then refuse to load.
 */
export function readPolicies(directory: string): LoadedPolicy[] {
  return readPoliciesFrom(directoryPolicySet(directory));
}

/** Every policy of a set the caller already holds the bytes of. */
export function readPoliciesFrom(files: PolicySetFiles): LoadedPolicy[] {
  const names = files
    .list()
    .filter((file) => file.endsWith('.cedar'))
    .sort();
  if (names.length === 0) throw new BoundaryError('policy-set', `${files.label} holds no .cedar file`);

  const policies: LoadedPolicy[] = [];
  for (const file of names) {
    const text = readTextFile(files, file, `policy file ${file}`);
    const parts = cedar.policySetTextToParts(text);
    if (parts.type === 'failure') {
      throw new BoundaryError('policy-set', `${file} does not parse`, errorMessages(parts.errors));
    }
    if (parts.policy_templates.length > 0) {
      throw new BoundaryError('policy-set', `${file} carries a policy template; templates are not part of this design`);
    }
    for (const source of parts.policies) {
      const match = ID_ANNOTATION.exec(source);
      if (match?.[1] === undefined) {
        throw new BoundaryError(
          'policy-set',
          `${file} holds a policy without an @id("…") annotation; the id is what the diagnostics and the receipt name, so a human has to write it`,
        );
      }
      const summary = SUMMARY_ANNOTATION.exec(source);
      if (summary?.[1] === undefined) {
        throw new BoundaryError(
          'policy-set',
          `${file}: policy ${match[1]} has no @summary("…") annotation; the dashboard renders that line and nothing paraphrases a policy for a screen (SUP-1249)`,
        );
      }
      const effect = EFFECT.exec(source);
      if (effect?.[1] === undefined) {
        throw new BoundaryError('policy-set', `${file}: policy ${match[1]} is neither a permit nor a forbid`);
      }
      const json = cedar.policyToJson(source);
      if (json.type === 'failure') {
        throw new BoundaryError(
          'policy-set',
          `${file}: policy ${match[1]} does not convert to JSON`,
          errorMessages(json.errors),
        );
      }
      policies.push({
        id: match[1],
        summary: unescapeAnnotation(summary[1]),
        effect: effect[1] as 'permit' | 'forbid',
        source,
        file: basename(file),
        ast: json.json,
      });
    }
  }

  policies.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const duplicate = policies.find((policy, index) => index > 0 && policies[index - 1]?.id === policy.id);
  if (duplicate) throw new BoundaryError('policy-set', `${files.label} holds two policies with the id ${duplicate.id}`);
  return policies;
}

/** Cedar annotation strings escape `\` and `"`; nothing else is special in them. */
function unescapeAnnotation(raw: string): string {
  return raw.replace(/\\(["\\])/g, '$1');
}

/**
 * A policy that can never match — a typo in an attribute name, say — is a
 * boundary that silently does nothing, so a set that does not validate in strict
 * mode never reaches a handshake. Warnings are refused too: Cedar warns about
 * exactly the shapes that make a policy inert.
 */
function assertValidates(directory: string, schemaText: string, cedarPolicies: Record<string, string>): void {
  const answer = cedar.validate({
    schema: schemaText,
    policies: { staticPolicies: cedarPolicies },
    validationSettings: { mode: 'strict' },
  });
  if (answer.type === 'failure') {
    throw new BoundaryError('policy-set', `${directory} does not validate`, errorMessages(answer.errors));
  }
  const problems = [
    ...answer.validationErrors.map((error) => `${error.policyId}: ${error.error.message}`),
    ...answer.validationWarnings.map((warning) => `${warning.policyId}: ${warning.error.message}`),
    ...answer.otherWarnings.map((warning) => warning.message),
  ];
  if (problems.length > 0) {
    throw new BoundaryError('policy-set', `${directory} does not validate cleanly against the Cohort schema`, problems);
  }
}

function readManifest(files: PolicySetFiles): PolicySetManifest {
  const text = readTextFile(files, MANIFEST_FILE, MANIFEST_FILE);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new BoundaryError('policy-set', `${MANIFEST_FILE} is not JSON`, [String(cause)]);
  }
  const parsed = policySetManifestSchema.safeParse(value);
  if (!parsed.success) {
    throw new BoundaryError(
      'policy-set',
      `${MANIFEST_FILE} does not match the published schema`,
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    );
  }
  return parsed.data;
}

/**
 * Every file the manifest lists must be on disk with the recorded digest, and
 * every `.cedar` file, the schema and `entities.json` must be listed. An
 * unlisted policy file would be a boundary the officer never read.
 */
function assertManifestFiles(files: PolicySetFiles, manifest: PolicySetManifest): void {
  const listed = new Map(manifest.files.map((file) => [file.path, file.sha256]));
  const problems: string[] = [];

  for (const [path, sha256] of listed) {
    if (basename(path) !== path) {
      problems.push(`${path}: escapes the policy set directory`);
      continue;
    }
    const bytes = files.read(path);
    if (bytes === undefined) {
      problems.push(`${path}: listed in the manifest and missing on disk`);
      continue;
    }
    const actual = bytesDigest(bytes);
    if (actual !== sha256) problems.push(`${path}: on disk as ${actual}, approved as ${sha256}`);
  }

  const mustBeListed = files
    .list()
    .filter((file) => file.endsWith('.cedar') || file === SCHEMA_FILE || file === 'entities.json');
  for (const file of mustBeListed) {
    if (!listed.has(file)) problems.push(`${file}: on disk and not listed in the manifest`);
  }

  if (problems.length > 0) {
    throw new BoundaryError('policy-set', `${MANIFEST_FILE} does not describe ${files.label}`, problems);
  }
}

function readTextFile(files: PolicySetFiles, name: string, what: string): string {
  const bytes = files.read(name);
  if (bytes === undefined) {
    throw new BoundaryError('policy-set', `${what} is missing: ${name} of ${files.label}`);
  }
  return bytes.toString('utf8');
}

function errorMessages(errors: readonly { message: string }[]): string[] {
  return errors.map((error) => error.message);
}
