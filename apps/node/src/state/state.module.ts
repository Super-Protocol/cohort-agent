import { Global, Module } from '@nestjs/common';

import { LedgerService } from './ledger.service.js';
import { OrganizationStateService } from './organization-state.service.js';
import { SigningKeyService } from './signing-key.service.js';

/**
 * The applied state of this organization (ADR-010 §2 and §3).
 *
 * Three providers in the order their start-up depends on each other, which Nest
 * resolves from the constructor injection rather than from this list: the signing
 * key is read out of the sealed state first, the ledger is opened with it, and
 * the generations are then loaded and published into that ledger. `BoundaryService`
 * injects the state service and is therefore initialised after all three, which
 * is what makes "the engine is built on the generation in force" true by
 * construction and not by ordering luck.
 *
 * Global for the same reason {@link ReceiptsModule} is: the apply path, the
 * identity document, the console and the egress gateway all read from it, and a
 * second instance of any of these would be a second answer about which boundary
 * is in force.
 */
@Global()
@Module({
  providers: [SigningKeyService, LedgerService, OrganizationStateService],
  exports: [SigningKeyService, LedgerService, OrganizationStateService],
})
export class StateModule {}
