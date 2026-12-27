import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module.js';

const DEFAULT_PORT = 8081;

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const port = Number(process.env.NODE_PORT ?? DEFAULT_PORT);
  // Localhost only: every request from a peer arrives through the gate.
  await app.listen(port, '127.0.0.1');
  Logger.log(`node listening on 127.0.0.1:${port}`, 'Bootstrap');
}

await bootstrap();
