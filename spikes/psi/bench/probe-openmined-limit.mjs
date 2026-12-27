/**
 * Finds where `@openmined/psi.js` 2.0.6 stops working. `createSetupMessage`
 * aborts with an opaque `Error: Assertion failed` somewhere above 10k; this
 * locates the edge per data structure, so the finding is a boundary, not an
 * anecdote. Run inside the image: it only needs the library.
 */
import PSI from '@openmined/psi.js';
import { makeSet } from '/app/src/ids.mjs';

const psi = await PSI();
const cases = JSON.parse(process.env.PROBE_CASES);

for (const { server: n, client: m, ds, fpr = 1e-9 } of cases) {
  // The enum keys are Raw / GCS / BloomFilter. Passing an unknown key hands
  // embind `undefined` and the module traps with an out-of-bounds access
  // instead of raising a type error, which is a trap worth not walking into.
  const dataStructure = psi.dataStructure[ds];
  if (dataStructure === undefined) throw new Error(`unknown data structure ${ds}`);
  const s = psi.server.createWithNewKey(true);
  const inputs = makeSet(n, 0);
  const t = Date.now();
  let row;
  try {
    const setup = s.createSetupMessage(fpr, m, inputs, dataStructure);
    row = { server: n, client: m, ds, fpr, ok: true, ms: Date.now() - t, bytes: setup.serializeBinary().length };
  } catch (e) {
    row = { server: n, client: m, ds, fpr, ok: false, ms: Date.now() - t, error: `${e.constructor.name}: ${e.message}` };
  }
  console.log(JSON.stringify(row));
  s.delete();
}
