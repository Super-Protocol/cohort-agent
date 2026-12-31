import type { webcrypto } from 'node:crypto';

import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import type { PolicySetManifest } from '@cohort-agent/schemas';
import { policySetManifestSchema } from '@cohort-agent/schemas';
import { CompactSign } from 'jose';

import { MAPPING_VERSION } from './authzen.js';
import { canonicalSchemaText } from './cedar-schema.js';
import { bytesDigest, type JsonValue, jcs } from './hash.js';
import {
  inMemoryPolicySet,
  loadPolicySetFiles,
  meaningHash,
  readPoliciesFrom,
  type UnverifiedPolicySet,
} from './policy-set.js';

/**
 * Assembling and signing a policy set — the write half of ADR-003 item 6, which
 * until ADR-010 §2.2 only `policy-set sign` on an officer's machine had
 * (`src/cli/policy-set.ts`).
 *
 * The order is the decision. A set is assembled, **re-loaded through the loader
 * the node refuses to start without**, and only then signed: the manifest's file
 * digests, the strict Cedar validation and the meaning hash are all re-derived
 * from the bytes that will be signed, rather than trusted because this process
 * computed them on the way in. A compiler bug therefore produces a refusal, not a
 * signed set nobody can replay.
 *
 * Nothing here decides *who* signs. `apply` signs with the organization signing
 * key the node generated and sealed (ADR-010 §2.1) and the officer's own tooling
 * signs with the officer key; the layout is the same, which is what keeps
 * `loadPolicySet` and `verifyPolicySet` working for both.
 */

export const POLICY_SET_FILE = {
  boundary: 'boundary.cedar',
  entities: 'entities.json',
  schema: 'schema.cedarschema',
  manifest: 'policy-set.json',
  signature: 'policy-set.sig',
} as const;

/** The manifest fields a writer chooses; the rest are derived from the bytes. */
export interface PolicySetProvenance {
  readonly version: string;
  readonly author: string;
  readonly approvedBy: string;
  readonly approvedAt: string;
}

export interface AssembledPolicySet {
  /** Every file of the set but the signature, by name. */
  readonly files: ReadonlyMap<string, Buffer>;
  /** The set as the loader read it back: hash, policies, manifest. */
  readonly set: UnverifiedPolicySet;
}

/**
 * Put a compiled boundary into a loadable, unsigned policy set.
 *
 * The three provenance strings and `approvedAt` are the writer's; everything a
 * reader checks — the schema copy, the file digests, the Cedar language version,
 * the AuthZEN mapping version and the meaning hash — is derived here and
 * re-derived by the load at the end.
 */
export async function assemblePolicySet(args: {
  organization: string;
  /** `boundary.cedar`, as `boundaryOf` wrote it. */
  cedar: string;
  /** `entities.json`, likewise. */
  entities: string;
  provenance: PolicySetProvenance;
  /** What a diagnostic calls this set, e.g. `generation 3 of clinic`. */
  label: string;
}): Promise<AssembledPolicySet> {
  const body = new Map<string, Buffer>([
    [POLICY_SET_FILE.boundary, Buffer.from(args.cedar, 'utf8')],
    [POLICY_SET_FILE.entities, Buffer.from(args.entities, 'utf8')],
    [POLICY_SET_FILE.schema, Buffer.from(canonicalSchemaText(), 'utf8')],
  ]);

  const cedarLangVersion = cedar.getCedarLangVersion();
  const manifest: PolicySetManifest = policySetManifestSchema.parse({
    version: args.provenance.version,
    organization: args.organization,
    author: args.provenance.author,
    approvedBy: args.provenance.approvedBy,
    approvedAt: args.provenance.approvedAt,
    cedarLangVersion,
    mappingVersion: MAPPING_VERSION,
    files: [...body.entries()]
      .map(([path, bytes]) => ({ path, sha256: bytesDigest(bytes) }))
      .sort((left, right) => (left.path < right.path ? -1 : 1)),
    meaningHash: await meaningHash({
      schemaText: canonicalSchemaText(),
      policies: readPoliciesFrom(inMemoryPolicySet(body, args.label)),
      cedarLangVersion,
    }),
  } satisfies PolicySetManifest);

  const files = new Map(body);
  files.set(POLICY_SET_FILE.manifest, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));

  return {
    files,
    set: await loadPolicySetFiles({ organization: args.organization, files: inMemoryPolicySet(files, args.label) }),
  };
}

/**
 * Sign an assembled set, in the layout ADR-003 item 6 fixed.
 *
 * The signer signs what they read: the manifest, in its canonical form —
 * `verifyPolicySet` compares canonical forms and not bytes, so a checkout may
 * reformat `policy-set.json` without breaking the chain while any change to a
 * value breaks it.
 */
export async function signPolicySet(args: {
  assembled: AssembledPolicySet;
  signer: { readonly kid: string; readonly privateKey: webcrypto.CryptoKey };
  label?: string;
}): Promise<{ files: ReadonlyMap<string, Buffer>; signature: string; set: UnverifiedPolicySet }> {
  const { assembled } = args;
  const signature = await new CompactSign(new TextEncoder().encode(jcs(assembled.set.manifest as unknown as JsonValue)))
    .setProtectedHeader({ alg: 'ES256', kid: args.signer.kid, typ: 'JOSE' })
    .sign(args.signer.privateKey);

  const files = new Map(assembled.files);
  files.set(POLICY_SET_FILE.signature, Buffer.from(`${signature}\n`, 'utf8'));
  const label = args.label ?? assembled.set.directory;
  return {
    files,
    signature,
    set: await loadPolicySetFiles({
      organization: assembled.set.organization,
      files: inMemoryPolicySet(files, label),
    }),
  };
}
