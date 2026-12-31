import { sha256Of, sha256OfJson } from './hash.js';

/**
 * The canonical form of a rails configuration directory, and its hash
 * (ADR-010 §8.2).
 *
 * It lives here, beside the other hashes a pack is signed over, because two
 * places compute it and they must agree: `tools/make-pack.mjs` computes it from
 * the directory the officer signs, and the node computes it from the directory
 * that was mounted. A second implementation in the tool would be the
 * `policy-set.sig` mistake again — a set signed one way and loaded another, with
 * the disagreement surfacing on a cloud twenty minutes later.
 *
 * Neither function touches the filesystem. The two callers read their own
 * directory — one from a repository, one from a Kubernetes Secret mount — and
 * hand the bytes over, which is also what makes this testable without a mount.
 */

/** One file of a rails configuration: the name it is mounted under, and its bytes. */
export interface GuardrailsConfigFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** The per-file digest a canonical form and an archived bundle both carry. */
export interface GuardrailsConfigDigest {
  readonly path: string;
  readonly sha256: string;
}

/**
 * Which directory entries belong to a rails configuration.
 *
 * Everything, by name, except the two things a Kubernetes Secret volume puts
 * beside the keys: the timestamped data directory and the `..data` symlink that
 * points at it. A filter by extension would have been tidier and wrong — NeMo
 * Guardrails loads `config.yml`, `*.co`, `prompts.yml` *and* a `config.py` of
 * custom actions, so a filter that named the first three would leave the fourth
 * out of the hash and in the sidecar. What is signed is the directory.
 *
 * The caller still has to check that each of these is a regular file; a name is
 * all this function sees.
 */
export function guardrailsConfigNames(names: readonly string[]): string[] {
  return names.filter((name) => !name.startsWith('..') && name !== '.' && name !== '..').sort();
}

/**
 * The hash the officer signs and the node re-checks.
 *
 * SHA-256 over the JCS form of `{files: [{path, sha256}]}`, sorted by path — the
 * same shape as a policy set's manifest, for the same reason: a hash over
 * concatenated bytes cannot say *which* file moved, and the per-file digests are
 * what a bundle archives so a reader can tell.
 */
export async function guardrailsConfigHash(
  files: readonly GuardrailsConfigFile[],
): Promise<{ hash: string; files: GuardrailsConfigDigest[] }> {
  if (files.length === 0) {
    throw new Error('a rails configuration with no files in it has nothing to hash');
  }
  const digests: GuardrailsConfigDigest[] = [];
  for (const file of [...files].sort((left, right) => (left.path < right.path ? -1 : 1))) {
    digests.push({ path: file.path, sha256: await sha256Of(file.bytes) });
  }
  const paths = new Set(digests.map((digest) => digest.path));
  if (paths.size !== digests.length) {
    throw new Error('a rails configuration lists the same file twice');
  }
  return { hash: await sha256OfJson({ files: digests } as never), files: digests };
}
