import type { Context } from '@opentelemetry/api'
import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace-base'
import { jcs } from './jcs.js'
import { signDetached } from './jws.js'
import type { NodeKeyPair } from './keys.js'
import { spanIdOf, toReceiptPayload } from './otlp.js'
import type { ReceiptStore } from './store.js'

const encoder = new TextEncoder()

export class UnsignedSpansError extends Error {
  readonly failures: readonly Error[]
  constructor(failures: readonly Error[]) {
    super(`${failures.length} span(s) could not be signed`)
    this.name = 'UnsignedSpansError'
    this.failures = failures
  }
}

/**
 * Signs every span as it ends (ADR-006 decision 2).
 *
 * `SpanProcessor.onEnd` is synchronous and WebCrypto signing is not, so `onEnd` only enqueues and
 * a worker chain does the signing. `forceFlush` and `shutdown` drain that chain and raise anything
 * that failed, so a session cannot be closed while a span is still unsigned — `handshake.outcome`
 * is the last span of a session and must never be written without a signature.
 */
export class SigningSpanProcessor implements SpanProcessor {
  readonly #store: ReceiptStore
  readonly #key: NodeKeyPair
  readonly #queue: ReadableSpan[] = []
  readonly #failures: Error[] = []
  #chain: Promise<void> = Promise.resolve()
  #signed = 0

  constructor(store: ReceiptStore, key: NodeKeyPair) {
    this.#store = store
    this.#key = key
  }

  /** How many spans have been signed and journalled. */
  get signedCount(): number {
    return this.#signed
  }

  onStart(_span: Span, _parentContext: Context): void {
    // Nothing to do: a receipt records a completed step.
  }

  onEnd(span: ReadableSpan): void {
    this.#queue.push(span)
    this.#chain = this.#chain.then(() => this.#drain())
  }

  async forceFlush(): Promise<void> {
    // A span may end while we are waiting, which appends another link to the chain; loop until
    // the queue is empty and the chain we awaited is still the current one.
    for (;;) {
      const awaited = this.#chain
      await awaited
      if (this.#queue.length === 0 && awaited === this.#chain) break
    }
    if (this.#failures.length > 0) throw new UnsignedSpansError([...this.#failures])
  }

  async shutdown(): Promise<void> {
    await this.forceFlush()
  }

  async #drain(): Promise<void> {
    for (;;) {
      const span = this.#queue.shift()
      if (!span) return
      try {
        const payload = toReceiptPayload(span)
        const jws = await signDetached(
          encoder.encode(jcs(payload)),
          this.#key.privateKey,
          this.#key.kid,
        )
        await this.#store.appendReceipt({ spanId: spanIdOf(payload), jws, payload })
        this.#signed += 1
      } catch (error) {
        this.#failures.push(error instanceof Error ? error : new Error('span signing failed'))
      }
    }
  }
}
