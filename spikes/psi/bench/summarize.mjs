/**
 * Reduce the raw JSONL from the three harnesses to median-per-configuration
 * tables. Median, not mean: a single container cold-start outlier should not
 * move the headline number.
 */
import { readFileSync, existsSync } from 'node:fs';

const read = (p) =>
  existsSync(p)
    ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];

const median = (xs) => {
  const v = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : +(((v[m - 1] + v[m]) / 2).toFixed(1));
};

const groupBy = (rows, key) =>
  rows.reduce((acc, r) => ((acc[key(r)] ??= []).push(r), acc), {});

const kb = (b) => (b == null ? '—' : `${(b / 1024).toFixed(1)} KB`);
const mb = (b) => (b == null ? '—' : `${(b / 1048576).toFixed(2)} MB`);
const ms = (v) => (v == null ? '—' : `${v.toFixed(0)} ms`);

console.log('## OpenMined PSI 2.0.6 (GCS, fpr 1e-9)\n');
console.log('| n (both sides) | mode | reps | correct | server setup | server process | client request | client intersect | total | on the wire | host load |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const [k, rows] of Object.entries(
  groupBy(read('results/openmined.jsonl'), (r) => `${r.client_set}|${r.reveal}`),
)) {
  const [n, reveal] = k.split('|');
  console.log(
    `| ${(+n).toLocaleString()} | ${reveal === 'true' ? 'intersection' : 'cardinality'} | ${rows.length} | ` +
      `${rows.every((r) => r.correct) ? 'yes' : '**NO**'} | ${ms(median(rows.map((r) => r.server_setup_ms)))} | ` +
      `${ms(median(rows.map((r) => r.server_process_ms)))} | ${ms(median(rows.map((r) => r.client_request_ms)))} | ` +
      `${ms(median(rows.map((r) => r.client_intersect_ms)))} | ${ms(median(rows.map((r) => r.total_ms)))} | ` +
      `${mb(median(rows.map((r) => r.bytes_total)))} | ${median(rows.map((r) => r.host_loadavg_1m)) ?? '—'} |`,
  );
}

console.log('\n## Microsoft APSI 2.0.0\n');
console.log('| sender set | receiver set | params | reps | matches correct | SenderDB build | online query | R→S | S→R | host load |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const [k, rows] of Object.entries(
  groupBy(read('results/apsi.jsonl'), (r) => `${r.sender_set}|${r.receiver_set}|${r.params}`),
)) {
  const [sn, rn, params] = k.split('|');
  console.log(
    `| ${(+sn).toLocaleString()} | ${(+rn).toLocaleString()} | \`${params}\` | ${rows.length} | ` +
      `${rows.every((r) => r.correct) ? 'yes' : '**NO**'} | ${ms(median(rows.map((r) => r.senderdb_build_ms)))} | ` +
      `${ms(median(rows.map((r) => r.online_ms)))} | ${kb(median(rows.map((r) => r.kb_receiver_to_sender)) * 1024)} | ` +
      `${kb(median(rows.map((r) => r.kb_sender_to_receiver)) * 1024)} | ${median(rows.map((r) => r.host_loadavg_1m)) ?? '—'} |`,
  );
}

console.log('\n## private-join-and-compute @bf7b099\n');
console.log('| n (both sides) | reps | ok | cardinality correct | Paillier keygen | round 1 | rounds 2–3 | total | C→S | S→C | host load |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const [k, rows] of Object.entries(groupBy(read('results/pjc.jsonl'), (r) => String(r.n)))) {
  const ok = rows.every((r) => r.exit_code === 0);
  console.log(
    `| ${(+k).toLocaleString()} | ${rows.length} | ${ok ? 'yes' : '**NO**'} | ` +
      `${ok && rows.every((r) => r.intersection_size === r.expected_intersection) ? 'yes' : '**NO**'} | ` +
      `${ms(median(rows.map((r) => r.keygen_ms)))} | ${ms(median(rows.map((r) => r.server_round_one_ms)))} | ` +
      `${ms(median(rows.map((r) => r.rounds_two_three_ms)))} | ${ms(median(rows.map((r) => r.total_ms)))} | ` +
      `${mb(median(rows.map((r) => r.bytes_client_to_server)))} | ${mb(median(rows.map((r) => r.bytes_server_to_client)))} | ${median(rows.map((r) => r.host_loadavg_1m)) ?? '—'} |`,
  );
  const failed = rows.find((r) => r.exit_code !== 0);
  if (failed) console.log(`\n> n=${k} failed: \`${(failed.error ?? '').trim().split('\n').slice(-2).join(' ')}\`\n`);
}
