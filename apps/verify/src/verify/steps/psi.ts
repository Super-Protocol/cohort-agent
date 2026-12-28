import type { CohortResult } from '@cohort-agent/schemas';
import { type DisplayNames, fit, handle } from '../brief.js';
import type { Bundle } from '../bundle.js';
import type { StepRecorder } from '../report.js';
import { type Receipt, text } from '../spans.js';

export interface PsiCheckParams {
  bundle: Bundle;
  step: StepRecorder;
  /** One name per party on screen (SUP-1287). */
  names: DisplayNames;
  receipts: readonly Receipt[];
}

/**
 * Step 8 — the `psi.run` result hash and the `CohortResult` provenance describe one run.
 *
 * The two values are **compared and neither is recomputed**, and that is a privacy decision
 * rather than a shortcut. The hash commits to the cardinality under a 32-byte per-session salt
 * the node never publishes: a cardinality is a small integer, and a session's exchange hash and
 * cohort handle are both in the published bundle, so an unsalted commitment could be inverted by
 * trying every count — handing a reader the exact number `k` and the rounding exist to withhold
 * (SUP-1246, ADR-006 step 8). With the salt, the hash proves exactly what this step needs and
 * nothing more: that the span and the message are about the same run.
 *
 * The responder's own `psi.run` carries an empty result hash, because in cardinality mode it
 * learns no result. A responder that recorded one would be a party that learned the intersection.
 */
export function checkPsi(params: PsiCheckParams): void {
  const { bundle, step } = params;
  const runs = params.receipts.filter((receipt) => receipt.name === 'psi.run');
  if (runs.length === 0) {
    step.notProven('the bundle carries no psi.run span, so no private set intersection is recorded');
    return;
  }

  const bySpanId = new Map(runs.map((run) => [`${run.node}/${run.spanId}`, run]));

  for (const run of runs) {
    const name = params.names.ofNode(run.node);
    const side = text(run.attributes['psi.side']);
    const hash = text(run.attributes['psi.result_hash']) ?? '';
    const sizeBucket = text(run.attributes['psi.input_size_self_bucket']);

    if (side === 'server') {
      if (hash.length > 0) {
        step.fail(
          `${run.node}: the responder's psi.run records a result hash, so it learned a result it must not have`,
          undefined,
          fit(`${name}: the responder's PSI run records a result hash it must not have`),
        );
        continue;
      }
      step.pass(`${run.node}: responded to a ${text(run.attributes['psi.protocol']) ?? 'psi'} run, learning no result`);
      continue;
    }

    if (hash.length === 0) {
      step.fail(
        `${run.node}: the client's psi.run records no result hash, so nothing commits to the run`,
        undefined,
        fit(`${name}: its PSI run records no result hash, so nothing commits to the run`),
      );
      continue;
    }
    if (sizeBucket === undefined || /^\d+$/.test(sizeBucket)) {
      step.fail(
        `${run.node}: psi.input_size_self_bucket is ${String(sizeBucket)}; set sizes are published as buckets, never exactly (architecture 5.4)`,
        undefined,
        fit(`${name}: its PSI run publishes an exact set size, not a bucket`),
      );
      continue;
    }

    // The message that cites this run, found through the provenance it publishes.
    const citing = citingResults(bundle).filter((result) => result.provenance.receiptSpanIds.includes(run.spanId));
    if (citing.length === 0) {
      step.notProven(
        `${run.node}: no stored CohortResult cites psi.run ${run.spanId}`,
        undefined,
        fit(`${name}: no stored CohortResult cites PSI run ${handle(run.spanId)}`),
      );
      continue;
    }
    let broken = false;
    for (const result of citing) {
      if (result.provenance.psiResultHash !== hash) {
        step.fail(
          `${run.node}: psi.run ${run.spanId} records ${hash} and the CohortResult it is cited by carries ${String(result.provenance.psiResultHash)}`,
          undefined,
          fit(`${name}: PSI run ${handle(run.spanId)} and the CohortResult it is cited by name different results`),
        );
        broken = true;
      }
    }
    if (!broken) {
      step.headline(
        `${run.node}: ${text(run.attributes['psi.protocol']) ?? 'psi'} run ${run.spanId}, result hash matches the CohortResult provenance, own set ${sizeBucket}`,
        undefined,
        `${params.names.ofNode(run.node)}  PSI result hash matches the CohortResult provenance`,
      );
    }
  }

  // A result that names a run the bundle does not carry is a claim resting on a missing receipt.
  for (const result of citingResults(bundle)) {
    if (result.provenance.psiResultHash === undefined) continue;
    const named = result.provenance.receiptSpanIds.some((spanId) =>
      [...bySpanId.values()].some((run) => run.spanId === spanId),
    );
    if (!named) {
      step.missing(
        `a stored CohortResult carries psiResultHash ${result.provenance.psiResultHash} and cites no psi.run span in this bundle`,
        undefined,
        'a stored CohortResult cites no psi.run span in this bundle',
      );
    }
  }
}

function citingResults(bundle: Bundle): CohortResult[] {
  const results: CohortResult[] = [];
  for (const key of bundle.under('messages')) {
    if (!key.endsWith('.json')) continue;
    const stored = bundle.json<CohortResult>(key);
    if (stored === undefined || stored === null) continue;
    if (stored.messageType === 'CohortResult' && Array.isArray(stored.provenance?.receiptSpanIds)) {
      results.push(stored);
    }
  }
  return results;
}
