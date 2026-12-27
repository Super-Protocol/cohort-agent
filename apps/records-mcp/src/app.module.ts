import { Module } from '@nestjs/common';

import { HealthController } from './health.controller.js';

/**
 * The MCP server's root module.
 *
 * Present in every deployment and inert where the organization pack carries no
 * dataset pointer (architecture 1.1); the tools over the organization's
 * synthetic notes are SUP-1248's. What it does serve today is `/healthz`, on
 * localhost, so a deployed Pod has a container that stays up and says so rather
 * than one that exits and restarts forever (SUP-1269).
 */
@Module({
  controllers: [HealthController],
})
export class AppModule {}
