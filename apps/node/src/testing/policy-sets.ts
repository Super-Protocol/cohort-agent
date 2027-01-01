import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  bytesDigest,
  canonicalSchemaText,
  type JsonValue,
  jcs,
  meaningHash,
  ORGANIZATION_TYPE,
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

  await reSign(args.organization, directory);
  return directory;
}

/**
 * A committed policy set whose signed entity store also names organizations the
 * committed one does not, re-signed with the same demonstration officer key
 * (SUP-1428).
 *
 * What it is for: an officer adding a peer on the console. Every derived agent is
 * a child of the `Cohort::Organization` entry of its trust domain, so
 * `PeersApplyService` refuses to add a host the signed store names no organization
 * for — which is every host outside the five of the storyboard. A suite that wants
 * to exercise the add needs a set whose officer has named the organization, and
 * this is that set.
 *
 * The signature is real, exactly as in {@link policySetWithout}: the manifest is
 * rebuilt the way `policy-set sign` builds it and signed with the organization's
 * committed key, so the node under test loads it through the same
 * `verifyPolicySet` path as a committed one. The meaning hash does not move —
 * entities are not part of it — which is itself the property SUP-1428 rests on.
 */
export async function policySetNaming(args: {
  organization: string;
  organizations: readonly { id: string; trustDomain: string }[];
}): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), `cohort-policies-${args.organization}-`));
  cpSync(join(repoRoot, 'policies', args.organization), directory, { recursive: true });

  const path = join(directory, 'entities.json');
  const entities = JSON.parse(readFileSync(path, 'utf8')) as { uid: { type: string; id: string } }[];
  for (const organization of args.organizations) {
    if (entities.some((entity) => entity.uid.type === ORGANIZATION_TYPE && entity.uid.id === organization.id)) {
      throw new Error(`${args.organization} already names the organization ${organization.id}`);
    }
    entities.push({
      uid: { type: ORGANIZATION_TYPE, id: organization.id },
      attrs: { trustDomain: organization.trustDomain },
      parents: [],
    } as never);
  }
  writeFileSync(path, `${JSON.stringify(entities, null, 2)}\n`, 'utf8');

  await reSign(args.organization, directory);
  return directory;
}

/** The manifest rebuilt over what is on disk now, signed with the committed demonstration key. */
async function reSign(organization: string, directory: string): Promise<void> {
  const officer = JSON.parse(
    readFileSync(join(repoRoot, 'policies', organization, 'officer-key.demo.json'), 'utf8'),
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
