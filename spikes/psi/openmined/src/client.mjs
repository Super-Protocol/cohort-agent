/**
 * PSI client (the "Pharma" side): holds a set of hashed identifiers, learns the
 * intersection (or only its cardinality) and nothing else about the peer's set.
 *
 * Emits one JSON line per run on stdout so bench/run.sh can collect it.
 */
import { readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import PSI from '@openmined/psi.js';
import { makeSet } from './ids.mjs';
import { unpackFrames } from './wire.mjs';

const HOST = process.env.PSI_SERVER_HOST ?? 'psi-server';
const PORT = Number(process.env.PSI_SERVER_PORT ?? 8443);
const CERT_DIR = process.env.CERT_DIR ?? '/certs';
const SET_SIZE = Number(process.env.CLIENT_SET_SIZE ?? 10_000);
const SET_OFFSET = Number(process.env.CLIENT_SET_OFFSET ?? 0);
const EXPECTED = Number(process.env.EXPECTED_INTERSECTION ?? -1);
const REVEAL = (process.env.PSI_REVEAL ?? 'true') === 'true';
const LABEL = process.env.RUN_LABEL ?? 'run';
const FPR = Number(process.env.PSI_FPR ?? 1e-9);
const DS = (process.env.PSI_DATA_STRUCTURE ?? 'GCS');

const tls = {
  key: readFileSync(`${CERT_DIR}/client.key`),
  cert: readFileSync(`${CERT_DIR}/client.crt`),
  ca: readFileSync(`${CERT_DIR}/ca.crt`),
  servername: 'psi-server',
  minVersion: 'TLSv1.3',
};

const post = (body, headers) =>
  new Promise((resolve, reject) => {
    const req = httpsRequest(
      { ...tls, host: HOST, port: PORT, path: '/psi', method: 'POST', headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });

const ms = (a, b) => Number(b - a) / 1e6;
const psi = await PSI();
const clientInputs = makeSet(SET_SIZE, SET_OFFSET);
const client = psi.client.createWithNewKey(REVEAL);

const t0 = process.hrtime.bigint();
const psiRequest = client.createRequest(clientInputs);
const requestBytes = psiRequest.serializeBinary();
const t1 = process.hrtime.bigint();

const { headers, body } = await post(Buffer.from(requestBytes), {
  'content-type': 'application/octet-stream',
  'content-length': String(requestBytes.length),
  'x-psi-client-inputs': String(clientInputs.length),
});
const t2 = process.hrtime.bigint();

const [setupBytes, responseBytes] = unpackFrames(body);
const setup = psi.serverSetup.deserializeBinary(setupBytes);
const response = psi.response.deserializeBinary(responseBytes);
const intersection = REVEAL
  ? client.getIntersection(setup, response)
  : client.getIntersectionSize(setup, response);
const t3 = process.hrtime.bigint();

const size = REVEAL ? intersection.length : intersection;
console.log(
  JSON.stringify({
    label: LABEL,
    reveal: REVEAL,
    client_set: SET_SIZE,
    fpr: FPR,
    ds: DS,
    intersection_size: size,
    expected_intersection: EXPECTED,
    correct: EXPECTED < 0 ? null : size === EXPECTED,
    client_request_ms: +ms(t0, t1).toFixed(3),
    round_trip_ms: +ms(t1, t2).toFixed(3),
    client_intersect_ms: +ms(t2, t3).toFixed(3),
    total_ms: +ms(t0, t3).toFixed(3),
    server_setup_ms: +headers['x-psi-setup-ms'],
    server_process_ms: +headers['x-psi-process-ms'],
    bytes_request: requestBytes.length,
    bytes_setup: +headers['x-psi-setup-bytes'],
    bytes_response: +headers['x-psi-response-bytes'],
    bytes_total: requestBytes.length + +headers['x-psi-setup-bytes'] + +headers['x-psi-response-bytes'],
    client_rss_bytes: process.memoryUsage().rss,
    // /proc/loadavg inside the container reports the host. The agent host is
    // shared, so every number here is reported with the load it was taken under.
    host_loadavg_1m: +readFileSync('/proc/loadavg', 'utf8').split(' ')[0],
    server_rss_bytes: +headers['x-psi-rss-bytes'],
  }),
);
