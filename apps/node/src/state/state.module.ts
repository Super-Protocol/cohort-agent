import { Global, Module } from '@nestjs/common';

import { AppliedTrustService } from './applied-trust.service.js';
import { LedgerService } from './ledger.service.js';
import { OrganizationStateService } from './organization-state.service.js';
import { ProcessKeyHistory } from './process-key-history.service.js';
import { SigningKeyService } from './signing-key.service.js';

/**
 * The applied state of this organization (ADR-010 §2 and §3).
 *
 * Five providers in the order their start-up depends on each other, which Nest
 * resolves from the constructor injection rather than from this list: the signing
 * key is read out of the sealed state first, the ledger is opened with it, and
 * the two chains — the boundary's generations and the applied trust's — are then
 * loaded and published into that ledger. The fifth is the per-process key
 * history, which reads the same claim through the signing key's own answer about
 * whether this deployment has one (SUP-1430). `BoundaryService` injects the state
 * service and is therefore initialised after all of them, which is what makes
 * "the engine is built on the generation in force" true by construction and not
 * by ordering luck.
 *
 * The applied trust belongs here, and not beside the verifier it bounds, for the
 * same reason: it has to be in force before anything verifies a peer, and this
 * module is initialised before `TrustModule` builds the `PeerVerifier` and long
 * before `AgentModule` starts a handshake (ADR-010 §4.4).
 *
 * Global for the same reason {@link ReceiptsModule} is: the apply path, the
 * identity document, the console and the egress gateway all read from it, and a
 * second instance of any of these would be a second answer about which boundary
 * is in force.
 */
@Global()
@Module({
  providers: [SigningKeyService, ProcessKeyHistory, LedgerService, OrganizationStateService, AppliedTrustService],
  exports: [SigningKeyService, ProcessKeyHistory, LedgerService, OrganizationStateService, AppliedTrustService],
})
export class StateModule {}
