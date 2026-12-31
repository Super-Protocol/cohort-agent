import { createReceiptRecorder, type ReceiptRecorder } from '@cohort-agent/receipts';
import { Global, Module } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { type NodeReceipts, RECEIPT_RECORDER, RECEIPT_SINK, RECEIPTS } from './receipts.port.js';
import { SessionBundleService } from './session-bundle.service.js';
import { SessionRecorders } from './session-recorders.service.js';
import { TappedReceipts } from './tapped-receipts.js';
import { TracerReceipts } from './tracer-receipts.js';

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
 *
 * Since ADR-010 §5.1 these four providers are the **bootstrap** session's —
 * `COHORT_SESSION_ID`, the id of the opening act and of anything not bound to an
 * exchange. {@link SessionRecorders} registers them as that session and opens a
 * store of its own for every other one, under the same root and with the same
 * receipt key. A deployment whose console nobody uses therefore has exactly the
 * providers it had before, which is what keeps the recording stand valid.
 */
@Global()
@Module({
  providers: [
    SessionProjection,
    SessionBundleService,
    SessionRecorders,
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
  exports: [RECEIPTS, RECEIPT_SINK, RECEIPT_RECORDER, SessionProjection, SessionBundleService, SessionRecorders],
})
export class ReceiptsModule {}
