import { Module } from '@nestjs/common';

import { AgentModule } from './agent/agent.module.js';
import { BoundaryService } from './boundary/boundary.service.js';
import { ConfigModule } from './config/config.module.js';
import { EgressService } from './egress/egress.service.js';
import { InboundHandshakeService } from './handshake/inbound-handshake.service.js';
import { OutboundHandshakeService } from './handshake/outbound-handshake.service.js';
import { HealthController } from './health.controller.js';
import { NodeIdentityService } from './identity/node-identity.service.js';
import { InternalController } from './internal/internal.controller.js';
import { ReceiptsModule } from './receipts/receipts.module.js';
import { TrustModule } from './trust/trust.module.js';

/**
 * The node's root module: handshake orchestration, the boundary engine, the
 * egress gateway, the passport issuer, the PSI party and the local agent. It
 * listens on localhost only and is reachable from the gate alone
 * (architecture 1.1).
 *
 * The order of the modules is the order of the start-up it depends on: the signed
 * pack, then the receipts whose key the identity document publishes, then the
 * outbound trust built from that pack, and then the local agent, which needs the
 * pinned channel that trust builds before it can reach the model (SUP-1248).
 */
@Module({
  imports: [ConfigModule, ReceiptsModule, TrustModule, AgentModule],
  controllers: [HealthController, InternalController],
  providers: [BoundaryService, NodeIdentityService, InboundHandshakeService, OutboundHandshakeService, EgressService],
  exports: [BoundaryService, NodeIdentityService, OutboundHandshakeService, EgressService],
})
export class AppModule {}
