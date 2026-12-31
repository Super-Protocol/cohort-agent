import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app.module.js';
import { JSON_BODY_LIMIT } from './config/body-limit.js';
import { loadNodeConfig } from './config/node-config.js';

const bootstrap = async (): Promise<void> => {
  const config = await loadNodeConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  // Localhost only: every request from a peer arrives through the gate.
  await app.listen(config.port, '127.0.0.1');
  Logger.log(`node for ${config.organization} listening on 127.0.0.1:${config.port}`, 'Bootstrap');
};

await bootstrap();
