import { isOnShareGrid, messageHash } from '@cohort-agent/egress';
import type { CohortResult, SchemaName } from '@cohort-agent/schemas';
import { SCHEMA_NAMES, sharedValidator } from '@cohort-agent/schemas';
import { type DisplayNames, fit, handle } from '../brief.js';
import { BUNDLE, type Bundle } from '../bundle.js';
import type { StepRecorder } from '../report.js';
import { count, type Receipt, text } from '../spans.js';

export interface MessageCheckParams {
  bundle: Bundle;
  step: StepRecorder;
  /** One name per party on screen (SUP-1287). */
  names: DisplayNames;
  receipts: readonly Receipt[];
}

/**
 * Step 7 — every `egress.message` span names a stored message that validates and respects `k`.
 *
 * `k` and the rounding width are read from the **receipt**, which recorded what the handshake
 * admitted, and never from the message being checked: a gateway that took its threshold from the
 * thing it was checking would be no gateway at all (ADR-004 decision 3), and a verifier that did
 * the same would confirm whatever the message claimed about itself.
 *
 * A rejection is checked too, in the other direction: `message.hash` is empty for a refused
 * message because a refused message is not stored, so a rejection span with a hash — or a stored
 * message no span names — is a message that crossed outside the gateway.
 */
export function checkMessages(params: MessageCheckParams): void {
  const { bundle, step } = params;
  const spans = params.receipts.filter((receipt) => receipt.name === 'egress.message');
  const cited = new Set<string>();

  for (const span of spans) {
    const where = `${span.node} ${text(span.attributes['message.schema']) ?? '<no schema>'}`;
    const shown = `${params.names.ofNode(span.node)} ${text(span.attributes['message.schema']) ?? '<no schema>'}`;
    const decision = text(span.attributes['egress.decision']);
    const hash = text(span.attributes['message.hash']) ?? '';

    if (decision === 'reject') {
      if (hash.length > 0) {
        step.fail(
          `${where}: the gateway rejected the message and the receipt names a stored hash ${hash}`,
          undefined,
          fit(`${shown}: rejected, and the receipt names a stored message ${handle(hash)}`),
        );
      } else {
        step.pass(
          `${where}: rejected by ${text(span.attributes['egress.rule']) ?? 'the gateway'} — ${text(span.attributes['egress.reason']) ?? 'no reason recorded'}`,
        );
      }
      continue;
    }

    if (hash.length === 0) {
      step.fail(
        `${where}: the gateway allowed the message and the receipt names no hash`,
        undefined,
        fit(`${shown}: allowed, and the receipt names no stored message`),
      );
      continue;
    }
    cited.add(hash);

    const stored = bundle.json<Record<string, unknown>>(BUNDLE.message(hash));
    if (stored === undefined) {
      step.missing(
        `${where}: ${BUNDLE.message(hash)} is not in the bundle`,
        undefined,
        fit(`${shown}: message ${handle(hash)} is not in the bundle`),
      );
      continue;
    }
    if (stored === null) {
      step.fail(
        `${where}: ${BUNDLE.message(hash)} is not JSON`,
        undefined,
        fit(`${shown}: message ${handle(hash)} is not JSON`),
      );
      continue;
    }
    if (messageHash(stored) !== hash) {
      step.fail(
        `${where}: ${BUNDLE.message(hash)} hashes to ${messageHash(stored)}`,
        undefined,
        fit(`${shown}: message ${handle(hash)} hashes to ${handle(messageHash(stored))}`),
      );
      continue;
    }

    const schema = text(span.attributes['message.schema']);
    if (schema === undefined || !(SCHEMA_NAMES as readonly string[]).includes(schema)) {
      step.fail(
        `${where}: the receipt names schema ${String(schema)}, which this application does not advertise`,
        undefined,
        fit(`${shown}: the receipt names a schema this application does not advertise`),
      );
      continue;
    }
    if (stored.messageType !== schema) {
      step.fail(
        `${BUNDLE.message(hash)} declares ${String(stored.messageType)} and the receipt names ${schema}`,
        undefined,
        fit(`${shown}: message ${handle(hash)} declares another schema than the receipt names`),
      );
      continue;
    }
    const validation = sharedValidator().validate(schema as SchemaName, stored);
    if (!validation.valid) {
      step.fail(
        `${BUNDLE.message(hash)} does not validate against ${schema}: ${validation.errors.join('; ')}`,
        undefined,
        fit(`${shown}: message ${handle(hash)} does not validate against ${schema}`),
      );
      continue;
    }

    const problems = schema === 'CohortResult' ? boundsOf(stored as unknown as CohortResult, span) : [];
    if (problems.length > 0) {
      for (const problem of problems) {
        step.fail(
          `${BUNDLE.message(hash)}: ${problem}`,
          undefined,
          fit(`${shown}: message ${handle(hash)} — ${problem}`),
        );
      }
      continue;
    }

    step.pass(
      `${where} ${hash.slice(0, 12)}… validates, k=${count(span.attributes['egress.k']) ?? '?'}, width=${count(span.attributes['egress.width']) ?? '?'}${span.attributes['egress.suppressed'] === true ? ', suppressed' : ''}`,
    );
  }

  for (const key of bundle.under('messages')) {
    if (!key.endsWith('.json')) continue;
    const hash = key.slice('messages/'.length, -'.json'.length);
    if (!cited.has(hash)) {
      step.fail(
        `${key} is stored and no egress.message receipt names it`,
        undefined,
        fit(`message ${handle(hash)} is stored and no egress.message receipt names it`),
      );
    }
  }

  if (spans.length === 0) {
    step.notProven('the bundle carries no egress.message span, so no message crossing a boundary is recorded');
  }
}

/** What `k` and the width admitted, applied to the one message that carries a count. */
function boundsOf(result: CohortResult, span: Receipt): string[] {
  const problems: string[] = [];
  const k = count(span.attributes['egress.k']);
  const width = count(span.attributes['egress.width']);
  const suppressed = span.attributes['egress.suppressed'] === true;

  if (result.cohortSize.kind === 'suppressed') {
    if (!suppressed) problems.push('the message suppresses the count and the receipt does not record a suppression');
    if (k !== undefined && result.cohortSize.k !== k) {
      problems.push(`the suppression names k=${result.cohortSize.k} and the handshake admitted k=${k}`);
    }
  } else {
    if (suppressed) problems.push('the receipt records a suppression and the message reports a bucket');
    const bucket = result.cohortSize;
    if (width !== undefined && bucket.width < width) {
      problems.push(`the bucket is ${bucket.width} wide and the handshake admitted a width of at least ${width}`);
    }
    if (bucket.high - bucket.low !== bucket.width) {
      problems.push(`the bucket ${bucket.low}-${bucket.high} is not ${bucket.width} wide`);
    }
    if (bucket.width > 0 && bucket.low % bucket.width !== 0) {
      problems.push(`the bucket ${bucket.low}-${bucket.high} is not on the ${bucket.width} grid`);
    }
  }

  for (const factor of result.dropoutFactor) {
    const share = factor.share;
    if (!isOnShareGrid(share.low, share.width) || !isOnShareGrid(share.high, share.width)) {
      problems.push(`the share for ${factor.criterionId} is not on the ${share.width} grid`);
    }
  }

  return problems;
}
