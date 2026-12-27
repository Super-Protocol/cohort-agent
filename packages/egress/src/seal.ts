import type { SchemaName } from '@cohort-agent/schemas'
import { EgressBypassError } from './errors.js'
import type { SealedEnvelope } from './types.js'

const sealed = new WeakSet<object>()

/**
 * Not exported from the package. The only caller is the rule pipeline, so the only envelopes in
 * the registry are envelopes every rule allowed.
 */
export function sealEnvelope(
  envelope: unknown,
  messageHash: string,
  schema: SchemaName,
): SealedEnvelope {
  const token = { envelope, messageHash, schema } as unknown as SealedEnvelope
  sealed.add(token)
  return token
}

/** The last check before a byte leaves: the dispatch refuses anything the rules did not produce. */
export function assertSealed(candidate: SealedEnvelope): void {
  if (typeof candidate !== 'object' || candidate === null || !sealed.has(candidate)) {
    throw new EgressBypassError('the peer transport was handed an envelope the rules did not seal')
  }
}
