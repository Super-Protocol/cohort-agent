/**
 * Writes the same synthetic cohort as the OpenMined benchmark uses, in the
 * input formats the APSI and private-join-and-compute CLIs expect, so all
 * three measurements run over identical identifiers.
 *
 *   node bench/gen-data.mjs <n> <overlap> <outDir>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeSet } from '../openmined/src/ids.mjs';

const [n, overlap, outDir] = [Number(process.argv[2]), Number(process.argv[3]), process.argv[4]];
mkdirSync(outDir, { recursive: true });

const sender = makeSet(n, 0);
const receiver = makeSet(n, n - overlap);

// APSI: sender CSV (one item per row, unlabeled), receiver query file.
writeFileSync(join(outDir, 'apsi-sender.csv'), `${sender.join('\n')}\n`);
writeFileSync(join(outDir, 'apsi-receiver.txt'), `${receiver.join('\n')}\n`);

// private-join-and-compute: server CSV is identifiers only, client CSV is
// identifier,value pairs (the protocol computes cardinality + sum of values).
writeFileSync(join(outDir, 'pjc-server.csv'), `${sender.join('\n')}\n`);
writeFileSync(
  join(outDir, 'pjc-client.csv'),
  `${receiver.map((id, i) => `${id},${(i % 100) + 1}`).join('\n')}\n`,
);

console.log(JSON.stringify({ n, overlap, outDir, expected_intersection: overlap }));
