#!/usr/bin/env node
/**
 * The standards table's library versions, read inside the built `node` image.
 *
 * `GET /internal/console/facts` says what this node is **running** of each
 * standard, and a version is only that if it comes from the package the process
 * loaded (ADR-010 §9 as built, SUP-1387). The read walks from the specifier the
 * source imports to the nearest manifest whose `name` matches, which is three
 * resolution faults deep — pnpm's layout, packages that export no manifest, and
 * one whose exported manifest is a `{"type":"module"}` stub — and all three are
 * properties of a **tree on disk**.
 *
 * The image's tree is not the repository's: `pnpm deploy` prunes it, so a prune
 * that went one package too far would leave `installedVersion` returning `null`
 * and the Overview quietly showing three facts where it showed four. Every unit
 * test and every end-to-end suite would still pass — they run in the workspace.
 * So the image reads its own versions here, for the same reason the PSI smoke
 * plays a real session in it (CTO review of PR #99).
 *
 * A version that is absent is not a crash anywhere: the row shows the facts it
 * has. That is exactly what makes this worth a check of its own — the failure is
 * silent on the screen it is about.
 *
 * Run it against any built image (the mount path matters: `/app/dist/...` is the
 * image's own build, and the resolution under test is the one the service uses):
 *
 *   docker run --rm --entrypoint node \
 *     -v "$PWD/.github/scripts/standards-in-image.mjs:/app/standards-in-image.mjs:ro" \
 *     cohort-agent/node:ci /app/standards-in-image.mjs
 */
import { STANDARD_LIBRARIES, standardLibraryVersions } from '/app/dist/console/installed-version.js';

const SEMVER = /^\d+\.\d+\.\d+/;

const versions = standardLibraryVersions();
const missing = [];

for (const [library, target] of Object.entries(STANDARD_LIBRARIES)) {
  const version = versions[library];
  console.log(`${library}\t${target.name}\t${version ?? '<unresolved>'}`);
  if (version === null || !SEMVER.test(version)) missing.push(`${library} (${target.name})`);
}

if (missing.length > 0) {
  console.error(
    `the image cannot read the version of: ${missing.join(', ')}.\n` +
      'The standards table would show that row without a version. Check what the deploy step pruned.',
  );
  process.exit(1);
}
