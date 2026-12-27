import { Module } from '@nestjs/common';

import { HealthController } from './health.controller.js';

/**
 * The gate's root module. The gate is deliberately small: it serves the
 * unauthenticated discovery documents, verifies a caller before anything
 * reaches the node, and forwards admitted requests to `node` on localhost
 * (ADR-001, architecture 1.1).
 */
@Module({
  controllers: [HealthController],
})
export class AppModule {}
