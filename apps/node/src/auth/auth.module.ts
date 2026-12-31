import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { ConsoleAuthGuard } from './console-auth.guard.js';
import { consoleTokenValidatorProvider } from './token-validator.provider.js';

/**
 * Who may reach the console and the session the dashboard reads (ADR-010 §1).
 *
 * The guard is registered as `APP_GUARD` and not on the two controllers, because
 * what the design wants is a default: every route under `/internal/console` and
 * `/internal/session` is refused unless it declares the role it needs. Binding it
 * per controller would make the default "open", and the next route somebody adds
 * would inherit it.
 */
@Global()
@Module({
  providers: [consoleTokenValidatorProvider, { provide: APP_GUARD, useClass: ConsoleAuthGuard }],
  exports: [consoleTokenValidatorProvider],
})
export class AuthModule {}
