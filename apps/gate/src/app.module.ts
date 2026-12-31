import { Module } from '@nestjs/common';

import { A2aController } from './a2a/a2a.controller.js';
import { HandshakeController } from './handshake/handshake.controller.js';
import { HandshakeService } from './handshake/handshake.service.js';
import { HealthController } from './health.controller.js';
import { IdentityController } from './identity/identity.controller.js';
import { IdentityDocumentService } from './identity/identity-document.service.js';
import { NodeClient } from './node/node-client.service.js';
import { LedgerBundleController } from './receipts/ledger.controller.js';
import { ReceiptBundleController } from './receipts/receipt-bundle.controller.js';
import { PublicStatusController } from './session/public-status.controller.js';
import { TrustModule } from './trust/trust.module.js';

/**
 * The gate's root module. The gate is deliberately small: it serves the unauthenticated
 * discovery documents, verifies a caller before anything reaches the node, and forwards
 * admitted requests to `node` on localhost (ADR-001, architecture 1.1).
 */
@Module({
  imports: [TrustModule],
  controllers: [
    HealthController,
    IdentityController,
    HandshakeController,
    A2aController,
    PublicStatusController,
    ReceiptBundleController,
    LedgerBundleController,
  ],
  providers: [IdentityDocumentService, HandshakeService, NodeClient],
})
export class AppModule {}
