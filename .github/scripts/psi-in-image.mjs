#!/usr/bin/env node
/**
 * A real private-set-intersection session inside the built `node` image, and the proof that the
 * packages SUP-1275 prunes are still gone from it.
 *
 * `@openmined/psi.js` declares four code generators as *runtime* dependencies and this workspace
 * takes them out of the tree with `pnpm.overrides` (`pnpm-workspace.yaml`). What makes that safe is
 * that the library's Node build requires nothing but `crypto`, `fs` and `url` — but that is a claim
 * about a WebAssembly module which is instantiated lazily, on the first session. The image's import
 * smoke resolves the DI graph and never reaches it, so a prune that went one package too far would
 * pass every other check in CI and fail on the stand, inside a handshake.
 *
 * So the image plays the protocol against itself: two rounds between a client and a server whose
 * sets overlap by a number this file knows in advance, and the cardinality has to come back as that
 * number. Then it reads the package names the image actually carries and fails if a protobuf code
 * generator is among them again — the SBOM claim of ADR-007, checked against the image rather than
 * against the lockfile.
 *
 * Run it against any built image (the mount path matters: a bare specifier resolves through the
 * image's own `/app/node_modules`, which is the resolution the service itself uses):
 *
 *   docker run --rm --entrypoint node \
 *     -v "$PWD/.github/scripts/psi-in-image.mjs:/app/psi-in-image.mjs:ro" \
 *     cohort-agent/node:ci /app/psi-in-image.mjs
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createPsiClient, createPsiServer, PSI_ROUNDS } from '@cohort-agent/psi';

/** What `pnpm.overrides` removes from `@openmined/psi.js`. None of it may be back in the image. */
const PRUNED = ['google-protobuf', 'protoc-gen-js', 'protoc-gen-ts', 'ts-protoc-gen'];

const MODULES = '/app/node_modules';

/** The sets: 64 against 64, overlapping in 16. Small enough for a second, real bytes in every round. */
const CLIENT_SET = { count: 64, offset: 0 };
const SERVER_SET = { count: 64, offset: 48 };
const EXPECTED_CARDINALITY = 16;

/** Identifiers as the application hashes them: sha-256 over a salted record number, lower-case hex. */
function identifiers({ count, offset }) {
  return Array.from({ length: count }, (_, index) =>
    createHash('sha256')
      .update(`cohort-agent-in-image:${offset + index}`)
      .digest('hex'),
  );
}

async function runSession() {
  const clientInputs = identifiers(CLIENT_SET);
  const serverInputs = identifiers(SERVER_SET);

  const client = await createPsiClient({ inputs: clientInputs, peerSetSize: serverInputs.length });
  let server;
  try {
    server = await createPsiServer({ inputs: serverInputs, peerSetSize: clientInputs.length });
    const round1 = client.createRound1();
    const round2 = server.createRound2(round1);
    const cardinality = client.readCardinality(round2);
    if (cardinality !== EXPECTED_CARDINALITY) {
      throw new Error(`the session reported ${cardinality} of ${EXPECTED_CARDINALITY} shared identifiers`);
    }
    return { cardinality, facts: client.facts, bytes: round1.byteLength + round2.byteLength };
  } finally {
    client.close();
    server?.close();
  }
}

/**
 * Every package name the application's own tree carries, read the way a software bill of materials
 * is: from the manifests on disk. `/app` is the production closure and the only part of the image
 * this check speaks for — the base image's own `npm` lives elsewhere and is not in question here. Only real directories are walked — in a pnpm store every other entry under
 * `node_modules` is a symlink into `.pnpm`, and following those would walk the same tree many times.
 */
async function installedPackageNames(root) {
  const names = new Set();
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        pending.push(join(directory, entry.name));
      } else if (entry.isFile() && entry.name === 'package.json') {
        try {
          const { name } = JSON.parse(await readFile(join(directory, entry.name), 'utf8'));
          if (typeof name === 'string') names.add(name);
        } catch {
          // A manifest this process cannot read is not a package this check can speak about.
        }
      }
    }
  }
  return names;
}

const [session, installed] = await Promise.all([runSession(), installedPackageNames(MODULES)]);

const back = PRUNED.filter((name) => installed.has(name));
if (back.length > 0) {
  throw new Error(
    `the image carries ${back.join(', ')} again: a protobuf code generator is back in the SBOM. ` +
      'Either the override in pnpm-workspace.yaml no longer covers the dependency that pulls it, ' +
      'or something in the production closure now needs it and ADR-007 wants that written down.',
  );
}

console.log(
  `${session.facts.library}@${session.facts.libraryVersion}: ${PSI_ROUNDS} rounds, ${session.bytes} bytes, ` +
    `cardinality ${session.cardinality}; ${installed.size} packages under ${MODULES}, none a protobuf generator`,
);
