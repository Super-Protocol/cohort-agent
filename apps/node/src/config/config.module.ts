import { Global, Module } from '@nestjs/common';

import { loadNodeConfig, NODE_CONFIG, type NodeConfig } from './node-config.js';

/**
 * The signed organization pack, read once at start-up, so that every other
 * module depends on the configuration rather than on where it came from. A
 * deployment reads it from the mounted Secret; a test provides it directly.
 */
@Global()
@Module({
  providers: [{ provide: NODE_CONFIG, useFactory: (): Promise<NodeConfig> => loadNodeConfig() }],
  exports: [NODE_CONFIG],
})
export class ConfigModule {}
