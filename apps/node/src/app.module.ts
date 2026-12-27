import { Module } from '@nestjs/common';

import { HealthController } from './health.controller.js';

/**
 * The node's root module: handshake orchestration, the boundary engine, the
 * egress gateway, the passport issuer, the PSI party and the local agent. It
 * listens on localhost only and is reachable from the gate alone
 * (architecture 1.1).
 */
@Module({
  controllers: [HealthController],
})
export class AppModule {}
