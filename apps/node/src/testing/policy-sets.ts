import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  bytesDigest,
  canonicalSchemaText,
  type JsonValue,
  jcs,
  meaningHash,
  readPolicies,
} from '@cohort-agent/boundary';
import { type PolicySetManifest, policySetManifestSchema } from '@cohort-agent/schemas';
import { CompactSign, importJWK, type JWK } from 'jose';

import { repoRoot } from './cohort.js';

/**
 * A committed policy set with one policy taken out, re-signed with the same demonstration officer
 * key, in a directory of its own.
 *
 * What it is for: an organization whose boundary permits an exchange and not everything that
 * exchange could lead to. The repository commits five sets that all permit `RunPsi` (SUP-1274),
 * so the case where a run is DECLINED while the handshake was ADMITTED has no committed set to
 * run against — and inventing one by hand would be a second answer to "what does a policy set
 * look like" next to `tools/make-demo-policies.mjs`. Removing a named policy from the committed
 * set keeps the rest of the boundary exactly as the officer approved it.
 *
 * The signature is real: the manifest is rebuilt the way `policy-set sign` builds it and signed
 * with the organization's committed key, so the node under test loads it through the same
 * `verifyPolicySet` path as a committed one. Nothing here relaxes a check.
 */
export async function policySetWithout(args: { organization: string; policyId: string }): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), `cohort-policies-${args.organization}-`));
  cpSync(join(repoRoot, 'policies', args.organization), directory, { recursive: true });

  const path = join(directory, 'boundary.cedar');
  const source = readFileSync(path, 'utf8');
  const without = withoutPolicy(source, args.policyId);
  if (without === source) throw new Error(`${args.organization} has no policy ${args.policyId} to remove`);
  writeFileSync(path, without, 'utf8');
  if (readPolicies(directory).some((policy) => policy.id === args.policyId)) {
    throw new Error(`${args.policyId} survived its removal from ${args.organization}`);
  }

  const officer = JSON.parse(
    readFileSync(join(repoRoot, 'policies', args.organization, 'officer-key.demo.json'), 'utf8'),
  ) as Record<string, unknown>;
  const { _warning, _officer, ...jwk } = officer;

  const manifestPath = join(directory, 'policy-set.json');
  const approved = JSON.parse(readFileSync(manifestPath, 'utf8')) as PolicySetManifest;
  const manifest: PolicySetManifest = policySetManifestSchema.parse({
    ...approved,
    files: approved.files.map((file) => ({
      path: file.path,
      sha256: bytesDigest(readFileSync(join(directory, file.path))),
    })),
    meaningHash: await meaningHash({
      schemaText: canonicalSchemaText(),
      policies: readPolicies(directory),
      cedarLangVersion: '4.7',
    }),
  });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  writeFileSync(
    join(directory, 'policy-set.sig'),
    `${await new CompactSign(new TextEncoder().encode(jcs(manifest as unknown as JsonValue)))
      .setProtectedHeader({ alg: 'ES256', kid: String(officer.kid), typ: 'JOSE' })
      .sign(await importJWK(jwk as JWK, 'ES256'))}\n`,
    'utf8',
  );
  return directory;
}

/**
 * One Cedar statement removed from a policy file, with the comment paragraph that introduces it.
 *
 * A statement runs from its `@id` annotation to the `};` that closes it, which is the first one
 * after the annotation in both shapes the committed sets use — a multi-line `permit` whose body
 * lines end in `} when {`, and a one-line `forbid`. The comment above it goes too, or the file
 * would explain a rule it no longer carries.
 */
function withoutPolicy(source: string, policyId: string): string {
  const annotation = source.indexOf(`@id("${policyId}")`);
  if (annotation < 0) return source;
  const end = source.indexOf('};', annotation);
  if (end < 0) return source;

  const lines = source.slice(0, annotation).split('\n');
  // Back over the blank line the policies are separated by, then over the comment paragraph.
  while (lines.at(-1)?.trim() === '') lines.pop();
  while (lines.at(-1)?.startsWith('//') === true) lines.pop();
  while (lines.at(-1)?.trim() === '') lines.pop();
  return `${lines.join('\n')}\n\n${source.slice(end + '};'.length).replace(/^\n+/, '')}`;
}
