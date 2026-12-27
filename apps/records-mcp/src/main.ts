import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module.js';

/**
 * MCP server over the organization's synthetic notes. Present in every
 * deployment and inert where the organization pack carries no dataset pointer
 * (architecture 1.1). The tools themselves are implemented in SUP-1248.
 *
 * Localhost only, like `node`: an MCP server is reached by the agent in the same
 * Pod and never from outside it.
 */
async function bootstrap(): Promise<void> {
  const port = Number(process.env.RECORDS_MCP_PORT ?? 8082);
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  await app.listen(port, '127.0.0.1');
  Logger.log(`records-mcp listening on 127.0.0.1:${port}; its tools are SUP-1248`, 'Bootstrap');
}

await bootstrap();
