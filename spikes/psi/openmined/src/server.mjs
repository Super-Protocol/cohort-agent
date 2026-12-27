/**
 * PSI server (the "Clinic" side): holds a set of hashed identifiers, answers a
 * single PSI request per connection over mutually authenticated TLS.
 *
 * Nothing but the PSI messages crosses the wire. The server never sees the
 * client's identifiers, only elements blinded under the client's key.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import PSI from '@openmined/psi.js';
import { makeSet } from './ids.mjs';
import { packFrames } from './wire.mjs';

const PORT = Number(process.env.PORT ?? 8443);
const CERT_DIR = process.env.CERT_DIR ?? '/certs';
const SET_SIZE = Number(process.env.SERVER_SET_SIZE ?? 10_000);
const SET_OFFSET = Number(process.env.SERVER_SET_OFFSET ?? 0);
const FPR = Number(process.env.PSI_FPR ?? 1e-9);
const DS = process.env.PSI_DATA_STRUCTURE ?? 'GCS';
const REVEAL = (process.env.PSI_REVEAL ?? 'true') === 'true';

const psi = await PSI();
// The enum keys are exactly Raw / GCS / BloomFilter. Handing the library an
// unknown key gives embind `undefined` and the module traps with an
// out-of-bounds access instead of raising a type error, so resolve it here.
const dsKey = Object.keys(psi.dataStructure).find((k) => k.toLowerCase() === DS.toLowerCase());
if (dsKey === undefined) {
  throw new Error(`unknown data structure "${DS}"; expected one of ${Object.keys(psi.dataStructure).join(', ')}`);
}
const dataStructure = psi.dataStructure[dsKey];

const serverInputs = makeSet(SET_SIZE, SET_OFFSET);
const server = psi.server.createWithNewKey(REVEAL);

const tls = {
  key: readFileSync(`${CERT_DIR}/server.key`),
  cert: readFileSync(`${CERT_DIR}/server.crt`),
  ca: readFileSync(`${CERT_DIR}/ca.crt`),
  requestCert: true,
  rejectUnauthorized: true,
  minVersion: 'TLSv1.3',
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

createServer(tls, async (req, res) => {
  if (req.url === '/health') return res.writeHead(200).end('ok');
  if (req.url !== '/psi') return res.writeHead(404).end();

  const numClientInputs = Number(req.headers['x-psi-client-inputs']);
  const body = await readBody(req);

  // Setup message: the server set under the server key, in the chosen
  // data structure. Recomputed per request here so it is measured; a real
  // deployment caches it per (peer, key) and only pays processRequest.
  const tSetup = process.hrtime.bigint();
  const setup = server.createSetupMessage(FPR, numClientInputs, serverInputs, dataStructure);
  const setupBytes = setup.serializeBinary();
  const tSetupDone = process.hrtime.bigint();

  const request = psi.request.deserializeBinary(body);
  const response = server.processRequest(request);
  const responseBytes = response.serializeBinary();
  const tProcessDone = process.hrtime.bigint();

  const ms = (a, b) => Number(b - a) / 1e6;
  res.writeHead(200, {
    'content-type': 'application/octet-stream',
    'x-psi-setup-ms': ms(tSetup, tSetupDone).toFixed(3),
    'x-psi-process-ms': ms(tSetupDone, tProcessDone).toFixed(3),
    'x-psi-setup-bytes': String(setupBytes.length),
    'x-psi-response-bytes': String(responseBytes.length),
    'x-psi-rss-bytes': String(process.memoryUsage().rss),
  });
  res.end(packFrames([setupBytes, responseBytes]));
}).listen(PORT, () => {
  console.error(
    `psi-server up: port=${PORT} set=${SET_SIZE} offset=${SET_OFFSET} ds=${DS} fpr=${FPR} reveal=${REVEAL}`,
  );
});
