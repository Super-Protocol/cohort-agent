import type { Tracer } from '@opentelemetry/api';
import { BasicTracerProvider } from '@opentelemetry/sdk-trace-base';
import { TRACER_NAME } from './attributes.js';
import { generateNodeKey, type NodeKeyPair } from './keys.js';
import { createNodeResource, type NodeIdentityFacts } from './resource.js';
import { SigningSpanProcessor } from './signing-span-processor.js';
import { ReceiptStore } from './store.js';

export interface ReceiptRecorderOptions {
  /** Directory the session's store lives under. */
  root: string;
  /** Name of this node in the bundle, for example `clinic`. */
  node: string;
  facts: NodeIdentityFacts;
  /** Reuse an existing receipt key; one is generated inside the workload when omitted. */
  receiptKey?: NodeKeyPair;
  version?: string;
}

/**
 * The receipt side of a node: the standard tracer, the signing processor and the store, wired
 * together. `apps/node` adds an OTLP/HTTP exporter alongside this when a customer's APM should
 * see the same spans; the signature and the file spool do not depend on it.
 */
export interface ReceiptRecorder {
  tracer: Tracer;
  store: ReceiptStore;
  processor: SigningSpanProcessor;
  receiptKey: NodeKeyPair;
  /** Drain the signing queue. A session is not closed until this has completed. */
  flush(): Promise<void>;
  shutdown(): Promise<void>;
}

export async function createReceiptRecorder(options: ReceiptRecorderOptions): Promise<ReceiptRecorder> {
  const receiptKey = options.receiptKey ?? (await generateNodeKey());
  const store = await ReceiptStore.open(options.root, options.facts.sessionId, options.node);
  const processor = new SigningSpanProcessor(store, receiptKey);
  const provider = new BasicTracerProvider({
    resource: createNodeResource(options.facts),
    spanProcessors: [processor],
  });
  const tracer = provider.getTracer(TRACER_NAME, options.version ?? '0.0.0');

  return {
    tracer,
    store,
    processor,
    receiptKey,
    async flush(): Promise<void> {
      await provider.forceFlush();
      await processor.forceFlush();
    },
    async shutdown(): Promise<void> {
      await provider.shutdown();
      await processor.shutdown();
      await store.close();
    },
  };
}
