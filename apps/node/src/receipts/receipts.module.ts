import { createReceiptRecorder, type ReceiptRecorder } from '@cohort-agent/receipts';
import { Global, Module } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { type NodeReceipts, RECEIPTS } from './receipts.port.js';
import { TracerReceipts } from './tracer-receipts.js';

export const RECEIPT_RECORDER = Symbol('RECEIPT_RECORDER');

/**
 * The receipts of this session: the standard OpenTelemetry tracer, the signing
 * span processor and the append-only store, wired by SUP-1244's
 * `createReceiptRecorder` (ADR-006).
 *
 * The receipt key is generated inside this process by that recorder and is the
 * key `identity.json` publishes, which is what makes a span and the document
 * naming its key stand or fall together.
 */
@Global()
@Module({
  providers: [
    {
      provide: RECEIPT_RECORDER,
      inject: [NODE_CONFIG],
      useFactory: (config: NodeConfig): Promise<ReceiptRecorder> =>
        createReceiptRecorder({
          root: config.receiptsDirectory,
          node: config.organization,
          facts: {
            sessionId: config.sessionId,
            spiffeId: `spiffe://${config.hostname}/cohort-agent/node/${config.boundary.evidenceDigest.slice(0, 12)}`,
            evidenceDigest: config.boundary.evidenceDigest,
            cloudBuild: config.boundary.cloudBuild,
            evidenceHost: config.hostname,
          },
        }),
    },
    {
      provide: RECEIPTS,
      inject: [RECEIPT_RECORDER],
      useFactory: (recorder: ReceiptRecorder): NodeReceipts => new TracerReceipts(recorder),
    },
  ],
  exports: [RECEIPTS, RECEIPT_RECORDER],
})
export class ReceiptsModule {}
