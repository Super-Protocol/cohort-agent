import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { loadGateConfig } from './config/gate-config.js';

async function bootstrap(): Promise<void> {
  // Read once here so a misconfigured deployment fails at startup with the name of the value
  // it is missing, rather than on the first handshake.
  const config = loadGateConfig();
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  await app.listen(config.port, '0.0.0.0');
  Logger.log(`gate for ${config.hostname} listening on :${config.port}`, 'Bootstrap');
}

await bootstrap();
