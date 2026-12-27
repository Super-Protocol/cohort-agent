import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app.module.js';
import { loadRecordsConfig } from './config.js';

/**
 * MCP server over the organization's synthetic notes. Present in every
 * deployment and inert where the organization pack carries no dataset pointer
 * (architecture 1.1).
 *
 * Localhost only, like `node`: an MCP server is reached by the agent in the same
 * Pod and never from outside it.
 */
async function bootstrap(): Promise<void> {
  const config = loadRecordsConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  // The MCP transport reads the parsed body; the limit is generous for a JSON-RPC
  // call and small enough that this endpoint is not a place to push bytes into.
  app.useBodyParser('json', { limit: '1mb' });
  await app.listen(config.port, config.host);
  Logger.log(`records-mcp listening on ${config.host}:${config.port}/mcp`, 'Bootstrap');
}

await bootstrap();
