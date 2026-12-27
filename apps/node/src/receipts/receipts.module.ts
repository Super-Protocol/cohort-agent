import { createReceiptRecorder, type ReceiptRecorder } from '@cohort-agent/receipts';
import { Global, Module } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { type NodeReceipts, RECEIPTS } from './receipts.port.js';
import { TappedReceipts } from './tapped-receipts.js';
import { TracerReceipts } from './tracer-receipts.js';

export const RECEIPT_RECORDER = Symbol('RECEIPT_RECORDER');

/**
 * The transport the receipts are written to.
 *
 * Separate from {@link RECEIPTS} so that a suite can replace the transport — the
 * signing recorder writes files and holds a key — without replacing the tap that
 * feeds the session projection. Overriding `RECEIPTS` itself would leave the
 * dashboard's state empty in exactly the tests that drive the protocol.
 */
export const RECEIPT_SINK = Symbol('RECEIPT_SINK');

/**
 * The receipts of this session: the standard OpenTelemetry tracer, the signing
 * span processor and the append-only store, wired by SUP-1244's
 * `createReceiptRecorder` (ADR-006).
 *
 * The receipt key is generated inside this process by that recorder and is the
 * key `identity.json` publishes, which is what makes a span and the document
 * naming its key stand or fall together.
 *
 * `RECEIPTS` is that transport wrapped in {@link TappedReceipts}, so the session
 * projection the dashboard reads is built from the spans themselves (SUP-1249).
 */
@Global()
@Module({
  providers: [
    SessionProjection,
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
      provide: RECEIPT_SINK,
      inject: [RECEIPT_RECORDER],
      useFactory: (recorder: ReceiptRecorder): NodeReceipts => new TracerReceipts(recorder),
    },
    {
      provide: RECEIPTS,
      inject: [RECEIPT_SINK, SessionProjection],
      useFactory: (sink: NodeReceipts, projection: SessionProjection): NodeReceipts =>
        new TappedReceipts(sink, projection),
    },
  ],
  exports: [RECEIPTS, RECEIPT_SINK, RECEIPT_RECORDER, SessionProjection],
})
export class ReceiptsModule {}
