import { Global, Module } from '@nestjs/common';

import { SettingsService } from './settings.service.js';

/**
 * The settings this organization runs under (ADR-010 §5.2–5.4).
 *
 * `@Global`, like the receipts, the applied state and the boundary, and for the
 * same reason: the model client, the console, the token validator and the session
 * bundle all read **which settings are in force** — the endpoint, the sampling
 * numbers, the bound dataset, the identity provider — and a second instance of
 * this would be a second answer, one of them stale from the moment an operator
 * changed the sampling.
 *
 * {@link SettingsApplyService} is deliberately **not** here, exactly as
 * {@link BoundaryApplyService} is not in {@link BoundaryModule}: it is the one
 * thing that moves the settings and the console controller is its only caller, so
 * it stays a provider of `AppModule`. A global provider that can re-sign this
 * organization's settings would be reachable from every module in the node.
 *
 * It starts after {@link OrganizationStateService}, which Nest orders from the
 * constructor injection: the chain is loaded first, and the pack's generation 0 is
 * handed over only where the chain carried none.
 */
@Global()
@Module({
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
