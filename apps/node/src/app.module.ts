import { Module } from '@nestjs/common';

import { BoundaryService } from './boundary/boundary.service.js';
import { ConfigModule } from './config/config.module.js';
import { EgressService } from './egress/egress.service.js';
import { InboundHandshakeService } from './handshake/inbound-handshake.service.js';
import { OutboundHandshakeService } from './handshake/outbound-handshake.service.js';
import { HealthController } from './health.controller.js';
import { NodeIdentityService } from './identity/node-identity.service.js';
import { InternalController } from './internal/internal.controller.js';
import { PassportService } from './passport/passport.service.js';
import { PassportStore } from './passport/passport.store.js';
import { PsiSessionService } from './psi/psi-session.service.js';
import { ReceiptsModule } from './receipts/receipts.module.js';
import { SessionViewService } from './session/session-view.service.js';
import { TrustModule } from './trust/trust.module.js';

/**
 * The node's root module: handshake orchestration, the boundary engine, the
 * egress gateway, the passport issuer, the PSI party and the local agent. It
 * listens on localhost only and is reachable from the gate alone
 * (architecture 1.1).
 *
 * The order of the modules is the order of the start-up it depends on: the signed
 * pack, then the receipts whose key the identity document publishes, then the
 * outbound trust built from that pack.
 */
@Module({
  imports: [ConfigModule, ReceiptsModule, TrustModule],
  controllers: [HealthController, InternalController],
  providers: [
    BoundaryService,
    NodeIdentityService,
    PassportStore,
    PassportService,
    InboundHandshakeService,
    OutboundHandshakeService,
    EgressService,
    PsiSessionService,
    SessionViewService,
  ],
  exports: [
    BoundaryService,
    NodeIdentityService,
    PassportService,
    PassportStore,
    OutboundHandshakeService,
    EgressService,
    PsiSessionService,
    SessionViewService,
  ],
})
export class AppModule {}
