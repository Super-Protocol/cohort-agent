import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module.js';
import { loadNodeConfig } from './config/node-config.js';

const bootstrap = async (): Promise<void> => {
  const config = await loadNodeConfig();
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  // Localhost only: every request from a peer arrives through the gate.
  await app.listen(config.port, '127.0.0.1');
  Logger.log(`node for ${config.organization} listening on 127.0.0.1:${config.port}`, 'Bootstrap');
};

await bootstrap();
