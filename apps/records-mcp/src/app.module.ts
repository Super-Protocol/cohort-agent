import { Module } from '@nestjs/common';

import { loadRecordsConfig, RECORDS_CONFIG, type RecordsConfig } from './config.js';
import { HealthController } from './health.controller.js';
import { McpController } from './mcp/mcp.controller.js';
import { DatasetProvider } from './records/dataset.provider.js';

/**
 * `records-mcp`: an MCP server over the organization's synthetic notes, reachable
 * from `node` on the Pod network only (architecture 1.1, ADR-004 item 5).
 *
 * It is not registered with the gate, it is not behind the Ingress, and it has no
 * write path: the raw notes it serves are the inside of the perimeter, and the
 * only thing that leaves is a typed message through the egress gateway.
 *
 * It also answers `/healthz` on localhost, because a container that exits is a Pod
 * that restarts forever: the server is inert where the pack carries no dataset
 * pointer, and inert means up and saying so (SUP-1269).
 */
@Module({
  controllers: [HealthController, McpController],
  providers: [{ provide: RECORDS_CONFIG, useFactory: (): RecordsConfig => loadRecordsConfig() }, DatasetProvider],
})
export class AppModule {}
